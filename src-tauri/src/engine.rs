//! The download engine: yt-dlp, ffmpeg/ffprobe and Deno (yt-dlp needs a JavaScript runtime for
//! YouTube). Nothing is bundled with the app: the official builds are downloaded once into the
//! app's data folder, so installers stay small and yt-dlp can update itself.

use futures_util::StreamExt;
use serde::Serialize;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tokio::process::Command;

const YTDLP: &str = "https://github.com/yt-dlp/yt-dlp/releases/latest/download";
const DENO: &str = "https://github.com/denoland/deno/releases/latest/download";

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct EngineProgress<'a> {
    stage: &'a str,
    downloaded: u64,
    total: Option<u64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineStatus {
    pub ready: bool,
    pub ytdlp_version: Option<String>,
    pub ffmpeg: bool,
}

pub fn exe(name: &str) -> String {
    if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.to_string()
    }
}

pub fn bin_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|d| d.join("bin"))
        .map_err(|e| format!("Could not find the app data folder: {e}"))
}

pub fn ytdlp(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(bin_dir(app)?.join(exe("yt-dlp")))
}

pub fn deno(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(bin_dir(app)?.join(exe("deno")))
}

/// A command that never flashes a console window on Windows.
pub fn command(program: &Path) -> Command {
    #[allow(unused_mut)]
    let mut c = Command::new(program);
    // Never leave yt-dlp running when a caller gives up (time limits drop the future).
    c.kill_on_drop(true)
        .env("PYTHONIOENCODING", "utf-8")
        .env("PYTHONUTF8", "1");
    #[cfg(windows)]
    {
        c.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    c
}

pub async fn status(app: &AppHandle) -> Result<EngineStatus, String> {
    let dir = bin_dir(app)?;
    let y = dir.join(exe("yt-dlp"));
    let ffmpeg = dir.join(exe("ffmpeg")).exists() && dir.join(exe("ffprobe")).exists();
    let deno_ok = dir.join(exe("deno")).exists();
    let mut version = None;
    if y.exists() {
        let run = command(&y).arg("--version").output();
        if let Ok(Ok(out)) = tokio::time::timeout(Duration::from_secs(40), run).await {
            if out.status.success() {
                version = Some(String::from_utf8_lossy(&out.stdout).trim().to_string());
            }
        }
    }
    Ok(EngineStatus {
        ready: version.is_some() && ffmpeg && deno_ok,
        ytdlp_version: version,
        ffmpeg,
    })
}

fn emit(app: &AppHandle, stage: &str, downloaded: u64, total: Option<u64>) {
    let _ = app.emit(
        "engine-progress",
        EngineProgress {
            stage,
            downloaded,
            total,
        },
    );
}

async fn fetch(app: &AppHandle, stage: &str, url: &str) -> Result<Vec<u8>, String> {
    let client = reqwest::Client::builder()
        .user_agent(concat!("ReelGrab/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(20))
        .read_timeout(Duration::from_secs(60))
        .build()
        .map_err(|e| e.to_string())?;
    let resp = client
        .get(url)
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| format!("Could not download {stage}: {e}"))?;
    let total = resp.content_length();
    let mut buf = Vec::with_capacity(total.unwrap_or(0) as usize);
    let mut stream = resp.bytes_stream();
    let mut last = Instant::now();
    emit(app, stage, 0, total);
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| format!("Download of {stage} was interrupted: {e}"))?;
        buf.extend_from_slice(&chunk);
        if last.elapsed() > Duration::from_millis(150) {
            emit(app, stage, buf.len() as u64, total);
            last = Instant::now();
        }
    }
    emit(app, stage, buf.len() as u64, total);
    Ok(buf)
}

/// Writes through a temporary file, so a half-written binary is never left in place.
fn install(dir: &Path, name: &str, bytes: &[u8]) -> Result<(), String> {
    let target = dir.join(exe(name));
    let tmp = dir.join(format!("{}.download", exe(name)));
    std::fs::write(&tmp, bytes).map_err(|e| format!("Could not save {name}: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o755))
            .map_err(|e| e.to_string())?;
    }
    let _ = std::fs::remove_file(&target);
    std::fs::rename(&tmp, &target).map_err(|e| format!("Could not install {name}: {e}"))
}

/// The bytes of the first file in a zip archive whose name (without folders) is `want`.
pub fn unzip_one(data: &[u8], want: &str) -> Result<Vec<u8>, String> {
    let mut zip = zip::ZipArchive::new(std::io::Cursor::new(data)).map_err(|e| e.to_string())?;
    for i in 0..zip.len() {
        let mut f = zip.by_index(i).map_err(|e| e.to_string())?;
        if !f.is_dir() && f.name().rsplit('/').next() == Some(want) {
            let mut out = Vec::new();
            f.read_to_end(&mut out).map_err(|e| e.to_string())?;
            return Ok(out);
        }
    }
    Err(format!("{want} was not found in the downloaded archive"))
}

#[cfg(target_os = "linux")]
fn untar_xz_one(data: &[u8], want: &str) -> Result<Vec<u8>, String> {
    let mut ar = tar::Archive::new(xz2::read::XzDecoder::new(data));
    for entry in ar.entries().map_err(|e| e.to_string())? {
        let mut e = entry.map_err(|e| e.to_string())?;
        let path = e.path().map_err(|e| e.to_string())?.into_owned();
        if path.file_name().and_then(|n| n.to_str()) == Some(want)
            && e.header().entry_type().is_file()
        {
            let mut out = Vec::new();
            e.read_to_end(&mut out).map_err(|e| e.to_string())?;
            return Ok(out);
        }
    }
    Err(format!("{want} was not found in the downloaded archive"))
}

fn arm() -> bool {
    std::env::consts::ARCH == "aarch64"
}

fn ytdlp_asset() -> &'static str {
    if cfg!(target_os = "macos") {
        "yt-dlp_macos"
    } else if cfg!(windows) {
        "yt-dlp.exe"
    } else if arm() {
        "yt-dlp_linux_aarch64"
    } else {
        "yt-dlp_linux"
    }
}

fn deno_asset() -> &'static str {
    match (std::env::consts::OS, arm()) {
        ("macos", true) => "deno-aarch64-apple-darwin.zip",
        ("macos", false) => "deno-x86_64-apple-darwin.zip",
        ("windows", _) => "deno-x86_64-pc-windows-msvc.zip",
        (_, true) => "deno-aarch64-unknown-linux-gnu.zip",
        _ => "deno-x86_64-unknown-linux-gnu.zip",
    }
}

async fn install_ffmpeg(app: &AppHandle, dir: &Path) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let arch = if arm() { "arm64" } else { "amd64" };
        for name in ["ffmpeg", "ffprobe"] {
            let url = format!(
                "https://ffmpeg.martin-riedl.de/redirect/latest/macos/{arch}/release/{name}.zip"
            );
            let zip = fetch(app, name, &url).await?;
            install(dir, name, &unzip_one(&zip, name)?)?;
        }
    }
    #[cfg(windows)]
    {
        let url = "https://github.com/yt-dlp/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip";
        let zip = fetch(app, "ffmpeg", url).await?;
        install(dir, "ffmpeg", &unzip_one(&zip, "ffmpeg.exe")?)?;
        install(dir, "ffprobe", &unzip_one(&zip, "ffprobe.exe")?)?;
        emit(app, "ffprobe", 1, Some(1));
    }
    #[cfg(target_os = "linux")]
    {
        let flavour = if arm() { "linuxarm64" } else { "linux64" };
        let url = format!(
            "https://github.com/yt-dlp/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-{flavour}-gpl.tar.xz"
        );
        let tarball = fetch(app, "ffmpeg", &url).await?;
        install(dir, "ffmpeg", &untar_xz_one(&tarball, "ffmpeg")?)?;
        install(dir, "ffprobe", &untar_xz_one(&tarball, "ffprobe")?)?;
        emit(app, "ffprobe", 1, Some(1));
    }
    Ok(())
}

pub async fn install_all(app: &AppHandle) -> Result<(), String> {
    let dir = bin_dir(app)?;
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("Could not create {}: {e}", dir.display()))?;

    let y = fetch(app, "yt-dlp", &format!("{YTDLP}/{}", ytdlp_asset())).await?;
    install(&dir, "yt-dlp", &y)?;

    if !(dir.join(exe("ffmpeg")).exists() && dir.join(exe("ffprobe")).exists()) {
        install_ffmpeg(app, &dir).await?;
    }
    if !dir.join(exe("deno")).exists() {
        let zip = fetch(app, "deno", &format!("{DENO}/{}", deno_asset())).await?;
        install(&dir, "deno", &unzip_one(&zip, &exe("deno"))?)?;
    }
    emit(app, "done", 1, Some(1));
    Ok(())
}

pub async fn update(app: &AppHandle) -> Result<String, String> {
    let y = ytdlp(app)?;
    if !y.exists() {
        return Err("The engine is not set up yet.".into());
    }
    let run = command(&y).arg("-U").output();
    let out = tokio::time::timeout(Duration::from_secs(180), run)
        .await
        .map_err(|_| "The update took too long. Check your connection and try again.".to_string())?
        .map_err(|e| e.to_string())?;
    let text = format!(
        "{}\n{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    let last = text
        .lines()
        .map(str::trim)
        .rfind(|l| !l.is_empty())
        .unwrap_or("Done")
        .trim_start_matches("ERROR: ")
        .to_string();
    if out.status.success() {
        Ok(last)
    } else {
        Err(last)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_a_file_inside_a_zip_by_its_name() {
        let mut buf = std::io::Cursor::new(Vec::new());
        {
            let mut w = zip::ZipWriter::new(&mut buf);
            let opts: zip::write::SimpleFileOptions = Default::default();
            w.start_file("ffmpeg-x/bin/ffmpeg.exe", opts).unwrap();
            std::io::Write::write_all(&mut w, b"binary").unwrap();
            w.finish().unwrap();
        }
        let data = buf.into_inner();
        assert_eq!(unzip_one(&data, "ffmpeg.exe").unwrap(), b"binary");
        assert!(unzip_one(&data, "ffprobe.exe").is_err());
    }
}
