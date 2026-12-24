//! ReelGrab: a small Tauri front for yt-dlp. See ARCHITECTURE.md for the command/event contract.

mod engine;
mod progress;

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::io::{AsyncBufReadExt, BufReader};

use progress::Line;

/// Files and folders downloads produced; the only paths `open_file` will open.
#[derive(Default)]
struct DoneFiles(Mutex<std::collections::HashSet<String>>);

#[derive(Default)]
struct Jobs(Mutex<HashMap<String, (u32, Arc<AtomicBool>)>>);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Info {
    title: String,
    uploader: Option<String>,
    duration: Option<u64>,
    thumbnail: Option<String>,
    webpage_url: String,
    extractor: String,
    is_playlist: bool,
    entry_count: Option<u64>,
    heights: Vec<u64>,
}

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Job {
    id: String,
    url: String,
    kind: String,
    quality: String,
    audio_format: String,
    playlist: bool,
    dir: String,
    cookies_browser: Option<String>,
}

#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct Progress {
    id: String,
    status: &'static str,
    percent: Option<f64>,
    speed: Option<String>,
    eta: Option<String>,
    title: Option<String>,
    file: Option<String>,
    message: Option<String>,
}

const MEDIA: [&str; 12] = [
    "mp4", "mkv", "webm", "mov", "m4v", "avi", "mp3", "m4a", "opus", "ogg", "wav", "flac",
];

const BROWSERS: [&str; 5] = ["chrome", "safari", "firefox", "edge", "brave"];

/// Options every yt-dlp run gets: our ffmpeg and Deno, and optional browser sign-in.
fn base_args(app: &AppHandle, cookies: &Option<String>) -> Result<Vec<String>, String> {
    let bin = engine::bin_dir(app)?;
    let mut a = vec![
        "--no-colors".into(),
        "--encoding".into(),
        "utf-8".into(),
        "--ffmpeg-location".into(),
        bin.to_string_lossy().into_owned(),
        "--js-runtimes".into(),
        format!("deno:{}", engine::deno(app)?.to_string_lossy()),
    ];
    if let Some(b) = cookies.as_deref().filter(|b| BROWSERS.contains(b)) {
        a.push("--cookies-from-browser".into());
        a.push(b.into());
    }
    Ok(a)
}

/// Turns yt-dlp's stderr into one sentence a person can act on.
fn friendly_error(stderr: &str, cookies_on: bool) -> String {
    let line = stderr
        .lines()
        .rev()
        .find(|l| l.contains("ERROR:"))
        .or_else(|| stderr.lines().rev().find(|l| !l.trim().is_empty()))
        .unwrap_or("Something went wrong.")
        .trim();
    let mut msg = line
        .split_once("ERROR: ")
        .map(|(_, m)| m)
        .unwrap_or(line)
        .to_string();
    // Drop the "[site] id: " prefix yt-dlp puts in front of most errors.
    if msg.starts_with('[') {
        if let Some((_, rest)) = msg.split_once("]: ").or_else(|| msg.split_once("] ")) {
            msg = rest.to_string();
        }
        if let Some((head, rest)) = msg.split_once(": ") {
            if !head.contains(' ') {
                msg = rest.to_string();
            }
        }
    }
    let lower = msg.to_lowercase();
    if lower.contains("cookie") && (lower.contains("could not copy") || lower.contains("decrypt")) {
        return "ReelGrab couldn't read your browser's sign-in. Close that browser completely and try again, or pick Firefox in Settings.".into();
    }
    if lower.contains("operation not permitted") && lower.contains("cookies") {
        return "To use Safari sign-in, allow ReelGrab \"Full Disk Access\" in System Settings › Privacy & Security, then try again.".into();
    }
    if lower.contains("unsupported url") {
        return "That link isn't from a site ReelGrab can read. Check the link and try again."
            .into();
    }
    if !cookies_on
        && (lower.contains("login")
            || lower.contains("logged-in")
            || lower.contains("log in")
            || lower.contains("sign in")
            || lower.contains("cookies")
            || lower.contains("private"))
    {
        msg.push_str(" — If you can see it in your browser, turn on \"Use sign-in from browser\" in Settings.");
    }
    msg
}

#[tauri::command]
async fn engine_status(app: AppHandle) -> Result<engine::EngineStatus, String> {
    engine::status(&app).await
}

#[tauri::command]
async fn install_engine(app: AppHandle) -> Result<(), String> {
    engine::install_all(&app).await
}

#[tauri::command]
async fn update_engine(app: AppHandle) -> Result<String, String> {
    engine::update(&app).await
}

#[tauri::command]
fn default_dir(app: AppHandle) -> Result<String, String> {
    let base = app
        .path()
        .download_dir()
        .or_else(|_| app.path().home_dir())
        .map_err(|e| e.to_string())?;
    Ok(base.join("ReelGrab").to_string_lossy().into_owned())
}

#[tauri::command]
async fn fetch_info(
    app: AppHandle,
    url: String,
    cookies_browser: Option<String>,
) -> Result<Info, String> {
    let url = url.trim().to_string();
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err("Paste a full link that starts with https://".into());
    }
    let mut c = engine::command(&engine::ytdlp(&app)?);
    c.args(base_args(&app, &cookies_browser)?)
        .args(["-J", "--flat-playlist", "--no-warnings"])
        .args(single_in_list(&url).then_some("--no-playlist"))
        .arg("--")
        .arg(&url)
        .stdin(Stdio::null());
    let out = tokio::time::timeout(Duration::from_secs(120), c.output())
        .await
        .map_err(|_| "The site took too long to answer. Try again.".to_string())?
        .map_err(|e| format!("Could not start the engine: {e}"))?;
    if !out.status.success() {
        return Err(friendly_error(
            &String::from_utf8_lossy(&out.stderr),
            cookies_browser.is_some(),
        ));
    }
    let v: serde_json::Value = serde_json::from_slice(&out.stdout)
        .map_err(|_| "The site sent back something unexpected.".to_string())?;
    Ok(info_from_json(&v, &url))
}

/// `watch?v=X&list=Y`: the person copied one video while watching a playlist.
fn single_in_list(url: &str) -> bool {
    (url.contains("?v=") || url.contains("&v=")) && url.contains("list=")
}

fn info_from_json(v: &serde_json::Value, url: &str) -> Info {
    let s = |k: &str| v.get(k).and_then(|x| x.as_str()).map(str::to_string);
    let is_playlist = v.get("_type").and_then(|t| t.as_str()) == Some("playlist");
    let entries = v.get("entries").and_then(|e| e.as_array());
    let thumbnail = s("thumbnail")
        .or_else(|| {
            v.get("thumbnails")
                .and_then(|t| t.as_array())
                .and_then(|t| {
                    t.iter()
                        .rev()
                        .find_map(|x| x.get("url")?.as_str().map(str::to_string))
                })
        })
        .or_else(|| {
            entries?.iter().find_map(|e| {
                e.get("thumbnails")?
                    .as_array()?
                    .iter()
                    .rev()
                    .find_map(|x| x.get("url")?.as_str().map(str::to_string))
            })
        });
    let mut heights: Vec<u64> = v
        .get("formats")
        .and_then(|f| f.as_array())
        .map(|f| {
            f.iter()
                .filter(|x| x.get("vcodec").and_then(|c| c.as_str()) != Some("none"))
                .filter_map(|x| x.get("height")?.as_u64())
                .collect()
        })
        .unwrap_or_default();
    heights.sort_unstable_by(|a, b| b.cmp(a));
    heights.dedup();
    if is_playlist && heights.is_empty() {
        heights = vec![2160, 1440, 1080, 720, 480, 360];
    }
    Info {
        title: s("title").unwrap_or_else(|| "Untitled".into()),
        uploader: s("uploader")
            .or_else(|| s("channel"))
            .or_else(|| s("uploader_id")),
        duration: v
            .get("duration")
            .and_then(|d| d.as_f64())
            .map(|d| d.round() as u64),
        thumbnail,
        webpage_url: s("webpage_url").unwrap_or_else(|| url.to_string()),
        extractor: s("extractor_key")
            .or_else(|| s("extractor"))
            .unwrap_or_else(|| "Web".into()),
        is_playlist,
        entry_count: v
            .get("playlist_count")
            .and_then(|c| c.as_u64())
            .or_else(|| entries.map(|e| e.len() as u64)),
        heights,
    }
}

fn download_args(job: &Job) -> Vec<String> {
    let mut a: Vec<String> = vec![
        "--newline".into(),
        "--progress".into(),
        "--no-simulate".into(),
        "--no-mtime".into(),
        "--embed-metadata".into(),
        "--progress-template".into(),
        format!("download:{}", progress::TEMPLATE),
        "--print".into(),
        "before_dl:RGTITLE|%(title)s".into(),
        "--print".into(),
        "post_process:RGPOST|%(title)s".into(),
        "--print".into(),
        "after_move:RGFILE|%(filepath)s".into(),
        "-P".into(),
        job.dir.clone(),
    ];
    if job.playlist {
        a.extend([
            "--yes-playlist".into(),
            "-o".into(),
            "%(playlist_title|Playlist).100B/%(playlist_index|0)03d - %(title).150B [%(id)s].%(ext)s".into(),
        ]);
    } else {
        a.extend([
            "--no-playlist".into(),
            "-o".into(),
            "%(title).180B [%(id)s].%(ext)s".into(),
        ]);
    }
    if job.kind == "audio" {
        let fmt = if job.audio_format == "m4a" {
            "m4a"
        } else {
            "mp3"
        };
        a.extend([
            "-f".into(),
            "ba/b".into(),
            "-x".into(),
            "--audio-format".into(),
            fmt.into(),
            "--audio-quality".into(),
            "0".into(),
        ]);
    } else {
        let f = match job.quality.parse::<u32>() {
            Ok(h) => format!("bv*[height<={h}]+ba/b[height<={h}]/bv*+ba/b"),
            Err(_) => "bv*+ba/b".into(),
        };
        // Highest resolution first; at equal resolution prefer H.264 + AAC, which every player opens.
        a.extend([
            "-f".into(),
            f,
            "-S".into(),
            "res,fps,vcodec:h264,acodec:m4a".into(),
            "--merge-output-format".into(),
            "mp4".into(),
        ]);
    }
    a
}

#[tauri::command]
async fn start_download(app: AppHandle, jobs: State<'_, Jobs>, job: Job) -> Result<(), String> {
    if jobs.0.lock().unwrap().contains_key(&job.id) {
        return Err("That download is already running.".into());
    }
    let ytdlp = engine::ytdlp(&app)?;
    std::fs::create_dir_all(&job.dir).map_err(|e| format!("Could not use the save folder: {e}"))?;
    let mut c = engine::command(&ytdlp);
    c.args(base_args(&app, &job.cookies_browser)?)
        .args(download_args(&job))
        .arg("--")
        .arg(&job.url)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(unix)]
    c.process_group(0); // so Cancel also stops the ffmpeg it starts
    let mut child = c
        .spawn()
        .map_err(|e| format!("Could not start the engine: {e}"))?;
    let cancelled = Arc::new(AtomicBool::new(false));
    jobs.0
        .lock()
        .unwrap()
        .insert(job.id.clone(), (child.id().unwrap_or(0), cancelled.clone()));

    let emit = {
        let app = app.clone();
        move |p: &Progress| {
            let _ = app.emit("download-progress", p.clone());
        }
    };
    let mut state = Progress {
        id: job.id.clone(),
        status: "starting",
        ..Default::default()
    };
    emit(&state);

    let stdout = child.stdout.take().unwrap();
    let stderr = child.stderr.take().unwrap();
    tauri::async_runtime::spawn(async move {
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<(bool, String)>();
        for (is_err, stream) in [
            (
                false,
                Box::new(stdout) as Box<dyn tokio::io::AsyncRead + Unpin + Send>,
            ),
            (true, Box::new(stderr)),
        ] {
            let tx = tx.clone();
            tauri::async_runtime::spawn(async move {
                // Read bytes, not str: a stray non-UTF-8 byte must not end the stream.
                let mut r = BufReader::new(stream);
                let mut buf = Vec::new();
                loop {
                    buf.clear();
                    match r.read_until(b'\n', &mut buf).await {
                        Ok(0) | Err(_) => break,
                        Ok(_) => {
                            let l = String::from_utf8_lossy(&buf)
                                .trim_end_matches(['\r', '\n'])
                                .to_string();
                            if tx.send((is_err, l)).is_err() {
                                break;
                            }
                        }
                    }
                }
            });
        }
        drop(tx);

        let mut errors = String::new();
        let mut saved = 0u32;
        let mut last_emit = Instant::now() - Duration::from_secs(1);
        while let Some((is_err, line)) = rx.recv().await {
            match progress::parse(&line) {
                Some(Line::Progress {
                    percent,
                    speed,
                    eta,
                }) => {
                    state.status = "downloading";
                    state.percent = percent.or(state.percent);
                    state.speed = speed;
                    state.eta = eta;
                    if last_emit.elapsed() > Duration::from_millis(200) {
                        emit(&state);
                        last_emit = Instant::now();
                    }
                }
                Some(Line::Title(t)) => {
                    state.title = Some(t);
                    state.status = "downloading";
                    state.percent = Some(0.0);
                    emit(&state);
                }
                Some(Line::Processing) => {
                    state.status = "processing";
                    state.percent = Some(100.0);
                    state.speed = None;
                    state.eta = None;
                    emit(&state);
                }
                Some(Line::File(f)) => {
                    saved += 1;
                    app.state::<DoneFiles>().0.lock().unwrap().insert(f.clone());
                    state.file = Some(f);
                }
                None if is_err => {
                    errors.push_str(&line);
                    errors.push('\n');
                }
                None => {}
            }
        }
        let ok = child.wait().await.map(|s| s.success()).unwrap_or(false);
        let jobs = app.state::<Jobs>();
        jobs.0.lock().unwrap().remove(&state.id);
        state.speed = None;
        state.eta = None;
        let cookies_on = job.cookies_browser.is_some();
        if !ok && cancelled.load(Ordering::SeqCst) {
            state.status = "cancelled";
        } else if ok || (job.playlist && saved > 0) {
            state.status = "done";
            state.percent = Some(100.0);
            if !ok {
                // yt-dlp skips videos it can't get and exits 1 at the end.
                state.message = Some(format!(
                    "Saved {saved}. Some videos couldn't be downloaded: {}",
                    friendly_error(&errors, cookies_on)
                ));
            }
            if job.playlist {
                // Show the playlist folder, not just its last video.
                if let Some(dir) = state
                    .file
                    .as_deref()
                    .and_then(|f| std::path::Path::new(f).parent())
                {
                    let dir = dir.to_string_lossy().into_owned();
                    app.state::<DoneFiles>()
                        .0
                        .lock()
                        .unwrap()
                        .insert(dir.clone());
                    state.file = Some(dir);
                }
            }
            if state.file.is_none() {
                state.file = Some(job.dir.clone());
            }
        } else {
            state.status = "error";
            state.message = Some(friendly_error(&errors, cookies_on));
        }
        emit(&state);
    });
    Ok(())
}

#[tauri::command]
async fn cancel_download(jobs: State<'_, Jobs>, id: String) -> Result<(), String> {
    let found = jobs.0.lock().unwrap().get(&id).cloned();
    let Some((pid, flag)) = found else {
        return Ok(());
    };
    flag.store(true, Ordering::SeqCst);
    kill_tree(pid);
    Ok(())
}

/// Opens a file or folder, but only one this app saved: the page cannot open arbitrary programs.
#[tauri::command]
fn open_file(app: AppHandle, done: State<'_, DoneFiles>, path: String) -> Result<(), String> {
    let p = std::path::Path::new(&path);
    let media = p
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| MEDIA.contains(&e.to_ascii_lowercase().as_str()))
        .unwrap_or(false);
    // Rows from earlier sessions are not in `done`, so folders and media files are allowed too.
    if !(done.0.lock().unwrap().contains(&path) || p.is_dir() || media) {
        return Err("ReelGrab can only open files it downloaded.".into());
    }
    use tauri_plugin_opener::OpenerExt;
    app.opener()
        .open_path(path, None::<&str>)
        .map_err(|e| format!("Could not open it: {e}"))
}

fn kill_tree(pid: u32) {
    if pid == 0 {
        return;
    }
    #[cfg(unix)]
    unsafe {
        libc::kill(-(pid as i32), libc::SIGTERM);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let taskkill = std::env::var("SystemRoot")
            .map(|r| format!("{r}\\System32\\taskkill.exe"))
            .unwrap_or_else(|_| "taskkill".into());
        let _ = std::process::Command::new(taskkill)
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .creation_flags(0x0800_0000)
            .status();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(Jobs::default())
        .manage(DoneFiles::default())
        .invoke_handler(tauri::generate_handler![
            engine_status,
            install_engine,
            update_engine,
            fetch_info,
            start_download,
            cancel_download,
            default_dir,
            open_file
        ])
        .build(tauri::generate_context!())
        .expect("error while starting ReelGrab")
        .run(|app, event| {
            // Stop running downloads when the app quits.
            if let tauri::RunEvent::Exit = event {
                for (pid, _) in app.state::<Jobs>().0.lock().unwrap().values() {
                    kill_tree(*pid);
                }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn friendly_errors() {
        assert!(friendly_error("ERROR: Unsupported URL: https://x.y", false)
            .contains("isn't from a site"));
        let m = friendly_error("ERROR: [Instagram] abc: Requested content is not available, rate-limit reached or login required", false);
        assert!(m.starts_with("Requested content"), "{m}");
        assert!(m.contains("Use sign-in from browser"));
    }

    #[test]
    fn sign_in_hint_only_when_sign_in_is_off() {
        let e = "ERROR: [vimeo] 1: The web client only works when logged-in.";
        assert!(friendly_error(e, false).contains("Use sign-in"));
        assert!(!friendly_error(e, true).contains("Use sign-in"));
        assert!(
            friendly_error("ERROR: Could not copy Chrome cookie database", true)
                .contains("couldn't read your browser")
        );
        assert!(single_in_list("https://www.youtube.com/watch?v=a&list=PL1"));
        assert!(!single_in_list("https://www.youtube.com/playlist?list=PL1"));
    }

    #[test]
    fn reads_video_info() {
        let v = serde_json::json!({
            "title": "Clip", "uploader": "Ann", "duration": 61.4, "extractor_key": "Youtube",
            "webpage_url": "https://y/1", "thumbnail": "https://i/1.jpg",
            "formats": [{"height": 720, "vcodec": "avc1"}, {"height": 1080, "vcodec": "vp9"},
                        {"height": 1080, "vcodec": "avc1"}, {"vcodec": "none"}]
        });
        let i = info_from_json(&v, "https://y/1");
        assert_eq!(i.heights, vec![1080, 720]);
        assert_eq!(i.duration, Some(61));
        assert!(!i.is_playlist);
    }

    #[test]
    fn audio_jobs_extract_audio() {
        let job = Job {
            id: "1".into(),
            url: "u".into(),
            kind: "audio".into(),
            quality: "best".into(),
            audio_format: "m4a".into(),
            playlist: false,
            dir: "/tmp".into(),
            cookies_browser: None,
        };
        let a = download_args(&job);
        assert!(a
            .windows(2)
            .any(|w| w[0] == "--audio-format" && w[1] == "m4a"));
        assert!(a.contains(&"--no-playlist".to_string()));
    }
}
