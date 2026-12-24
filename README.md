<p align="center">
  <img src="assets/logo.svg" width="128" alt="ReelGrab logo">
</p>

<h1 align="center">ReelGrab</h1>

<p align="center">
  <strong>Grab any video. Keep it forever.</strong><br>
  Paste a link from YouTube, Instagram, TikTok and 1,800+ sites. ReelGrab saves it in seconds.
</p>

<p align="center">
  <a href="https://github.com/ShishirShastry/reelgrab/releases/latest"><img alt="Download for Mac" src="https://img.shields.io/badge/Download-Mac-0E0B1F?style=for-the-badge&logo=apple&logoColor=white"></a>
  <a href="https://github.com/ShishirShastry/reelgrab/releases/latest"><img alt="Download for Windows" src="https://img.shields.io/badge/Download-Windows-0E0B1F?style=for-the-badge&logo=windows&logoColor=white"></a>
  <a href="https://github.com/ShishirShastry/reelgrab/releases/latest"><img alt="Download for Linux" src="https://img.shields.io/badge/Download-Linux-0E0B1F?style=for-the-badge&logo=linux&logoColor=white"></a>
</p>

<p align="center">
  <a href="https://github.com/ShishirShastry/reelgrab/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/ShishirShastry/reelgrab?color=FF3D6E"></a>
  <a href="LICENSE"><img alt="MIT licence" src="https://img.shields.io/badge/licence-MIT-7C5CFF"></a>
  <a href="https://shishirshastry.github.io/reelgrab/"><img alt="Website" src="https://img.shields.io/badge/website-reelgrab-FF8A3D"></a>
</p>

<p align="center">
  <a href="https://shishirshastry.github.io/reelgrab/">Website</a> ·
  <a href="https://github.com/ShishirShastry/reelgrab/releases/latest">Download</a> ·
  <a href="https://github.com/ShishirShastry/reelgrab/issues">Report a problem</a>
</p>

---

ReelGrab is a free, open-source desktop app for Mac, Windows and Linux that saves videos and audio
from the web. Paste a link, see the title and thumbnail, pick **Video** (choose a quality) or
**Audio** (MP3 or M4A), and click **Download**.

## Features

- **Paste and go.** One box, one button. Title, thumbnail and length appear before you download.
- **Video up to 4K.** Best available, or pick 2160p, 1440p, 1080p, 720p, 480p or 360p.
- **Audio only.** Save as MP3 or M4A.
- **Playlists.** Download a whole playlist or just the one video.
- **Live progress.** Speed, time left and a cancel button for every download.
- **Your folder.** Saves to `Downloads/ReelGrab` by default; change it any time. Open or reveal the file when it is done.
- **Sign-in from your browser (optional).** For sites that need you to be logged in (often Instagram), ReelGrab can use your browser's sign-in. The cookies are read locally by yt-dlp and are never sent anywhere else.
- **Keeps working.** One click on **Update engine** pulls the latest yt-dlp when a site changes.
- **Small and native.** Built with Rust and Tauri, not Electron. Uses your system's web view.
- **Free and open source.** MIT licence. No accounts, no ads, no tracking.

## Supported sites

YouTube, Instagram, TikTok, X/Twitter, Facebook, Vimeo, Reddit and 1,800+ other sites. ReelGrab
supports whatever [yt-dlp supports](https://github.com/yt-dlp/yt-dlp/blob/master/supportedsites.md).
If a site stops working, try **Settings → Engine → Update engine** first; sites change often and
yt-dlp usually catches up within days.

## Install

Download the file for your system from the
[latest release](https://github.com/ShishirShastry/reelgrab/releases/latest).

| System | File |
|---|---|
| Mac (Apple Silicon: M1, M2, M3, M4) | `ReelGrab_x.y.z_aarch64.dmg` |
| Mac (Intel) | `ReelGrab_x.y.z_x64.dmg` |
| Windows 10/11 | `ReelGrab_x.y.z_x64-setup.exe` (or `ReelGrab_x.y.z_x64_en-US.msi`) |
| Linux (any distro) | `ReelGrab_x.y.z_amd64.AppImage` |
| Linux (Debian/Ubuntu) | `ReelGrab_x.y.z_amd64.deb` |
| Linux (Fedora/openSUSE) | `ReelGrab-x.y.z-1.x86_64.rpm` |

(The `ReelGrab_aarch64.app.tar.gz` and `ReelGrab_x64.app.tar.gz` files are the bare Mac app for
scripted installs; most people want the `.dmg`.)

### Mac

ReelGrab is not notarized by Apple yet, so macOS will warn you the first time.

1. Open the `.dmg` and drag **ReelGrab** into **Applications**.
2. In Applications, **right-click ReelGrab → Open**, then click **Open** again.

If macOS says the app "is damaged and can't be opened", run this once in Terminal:

```sh
xattr -dr com.apple.quarantine /Applications/ReelGrab.app
```

### Windows

Run the installer. If SmartScreen shows "Windows protected your PC", click
**More info → Run anyway**. (The app is not code-signed yet.)

### Linux

AppImage:

```sh
chmod +x ReelGrab_*.AppImage
./ReelGrab_*.AppImage
```

Or install the package: `sudo apt install ./ReelGrab_*.deb` (Debian/Ubuntu) or
`sudo dnf install ./ReelGrab-*.rpm` (Fedora).

## How it works

- The app is a [Tauri 2](https://tauri.app) program: a Rust backend with a plain HTML/CSS/JS front end
  shown in the system web view (WebKit on Mac and Linux, WebView2 on Windows).
- Downloads are done by [yt-dlp](https://github.com/yt-dlp/yt-dlp), with
  [ffmpeg](https://ffmpeg.org) to merge video and audio and convert to MP3/M4A, and
  [Deno](https://deno.com), the small JavaScript runtime yt-dlp now needs for YouTube.
- yt-dlp, ffmpeg and Deno are **not bundled** in the installer. On first launch ReelGrab downloads
  the official builds into its own data folder ("Setting up ReelGrab — one time, about 150 MB").
  Nothing is installed system-wide.
- **Update engine** (Settings → Engine) runs yt-dlp's own updater so new site changes are picked up
  without a new ReelGrab release.

## Build from source

Requirements: [Rust](https://rustup.rs) (stable), [Node.js](https://nodejs.org) 20+, and the
[Tauri prerequisites](https://tauri.app/start/prerequisites/) for your system.

```sh
git clone https://github.com/ShishirShastry/reelgrab.git
cd reelgrab
npm ci          # installs the Tauri CLI
npm run dev     # run the app with live reload
npm run build   # build installers into src-tauri/target/release/bundle/
```

On Linux (Debian/Ubuntu) install these first:

```sh
sudo apt-get update
sudo apt-get install -y libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev \
  patchelf build-essential libssl-dev libgtk-3-dev
```

There is no front-end build step: the files in `ui/` are served as they are.

## Project layout

```
ui/                 app front end: index.html, styles.css, app.js (plain HTML/CSS/JS, no bundler)
src-tauri/          Rust backend (Tauri 2): commands, engine setup, download jobs
assets/             logo sources (logo.svg, mark.svg, wordmark.svg, icon-1024.png)
website/            static site, deployed to GitHub Pages
.github/workflows/  ci.yml (checks), release.yml (build installers), pages.yml (deploy website)
```

## Responsible use

Only download content you own or have permission to save, and respect each site's terms of
service and copyright. ReelGrab does not bypass DRM, paywalls or private content, and will not.

## Contributing

Bug reports and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Credits

- [yt-dlp](https://github.com/yt-dlp/yt-dlp) does the downloading ([Unlicense](https://github.com/yt-dlp/yt-dlp/blob/master/LICENSE)).
- [ffmpeg](https://ffmpeg.org) merges and converts media. ReelGrab downloads GPL builds at runtime from
  [yt-dlp/FFmpeg-Builds](https://github.com/yt-dlp/FFmpeg-Builds) and
  [Martin Riedl's FFmpeg builds](https://ffmpeg.martin-riedl.de); they are not shipped with ReelGrab.
- [Deno](https://deno.com) runs the JavaScript yt-dlp needs for YouTube ([MIT](https://github.com/denoland/deno/blob/main/LICENSE.md)); downloaded at runtime from [Deno's releases](https://github.com/denoland/deno/releases).
- [Tauri](https://tauri.app) powers the app (MIT / Apache-2.0).

## Licence

ReelGrab's own code is released under the [MIT licence](LICENSE). Copyright © 2026 Shishir Shastry.
