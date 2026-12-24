# ReelGrab — architecture and app contract

ReelGrab is a free, open-source desktop app (Mac, Windows, Linux) that saves videos and audio from
YouTube, Instagram, TikTok, X/Twitter, Facebook, Vimeo, Reddit and 1,800+ other sites.
Paste a link → see the title and thumbnail → pick Video (quality) or Audio (MP3/M4A) → Download.

- Built with **Rust + Tauri 2** (NOT Electron). Small installers, system web view.
- Downloads are done by **yt-dlp** with **ffmpeg** for merging/converting and **Deno** (a small JavaScript runtime YouTube now requires). These are NOT bundled:
  on first launch the app downloads the official builds into its own data folder ("Setting up
  ReelGrab — one time, about 150 MB"), and an "Update engine" button keeps yt-dlp current
  (sites change often, so this matters).
- GitHub repo (public): https://github.com/ShishirShastry/reelgrab
- Website: GitHub Pages at https://shishirshastry.github.io/reelgrab/
- Licence: MIT for ReelGrab's own code. yt-dlp is Unlicense; ffmpeg builds are GPL and are
  downloaded by the user at runtime, not shipped by us.
- Responsible use: users must only download content they own or have permission to save, and
  respect each site's terms. Say this plainly (once) on the website and in the README. No wording
  about bypassing DRM, paywalls or private content: ReelGrab does not and will not do that.

## Brand

- Name: **ReelGrab** (one word, capital R and G).
- Tagline: "Grab any video. Keep it forever." Sub: "Paste a link from YouTube, Instagram, TikTok
  and 1,800+ sites. ReelGrab saves it in seconds."
- Palette (CSS custom properties, use these names):
  - `--ink: #0E0B1F` (near-black violet, main dark background)
  - `--ink-2: #17132E` (raised surfaces on dark)
  - `--line: #2A2550` (borders on dark)
  - `--text: #F4F2FF`, `--muted: #A39FC2`
  - `--grab-1: #FF3D6E` (hot coral-pink) → `--grab-2: #FF8A3D` (ember orange): the brand gradient,
    135deg, used for the logo, primary buttons and progress bars.
  - `--violet: #7C5CFF` (secondary accent, links, focus rings)
  - `--ok: #2BD9A0`, `--err: #FF5468`
- Type: system UI stack (`-apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, sans-serif`),
  headings heavy (800) with slight negative letter-spacing. No web-font downloads in the app.
- Logo files live in `assets/`: `logo.svg` (app icon, rounded square), `mark.svg` (the symbol alone,
  transparent), `wordmark.svg` (symbol + "ReelGrab"), `icon-1024.png`. UI and website copy them
  (`ui/logo.svg`, `website/assets/…`). Until they exist, reference those paths anyway.

## Repo layout

```
ui/                 app front end: index.html, styles.css, app.js (plain HTML/CSS/JS, no bundler)
src-tauri/          Rust backend (Tauri 2)
assets/             logo sources
website/            static site for GitHub Pages (plain HTML/CSS/JS)
.github/workflows/  release.yml (build installers), pages.yml (deploy website)
```

## App interface (front end ↔ Rust) — the contract

Front end uses the globals Tauri injects (`withGlobalTauri: true`):
`const { invoke } = window.__TAURI__.core; const { listen } = window.__TAURI__.event;`
Plugins available as globals: `window.__TAURI__.dialog.open({ directory: true })`,
`window.__TAURI__.opener.revealItemInDir(path)` (to open a file use the `open_file` command, not openPath),
`window.__TAURI__.opener.openUrl(url)`.

Commands (`invoke(name, args)`; args are camelCase on the JS side):

| command | args | returns |
|---|---|---|
| `engine_status` | – | `{ ready: bool, ytdlpVersion: string\|null, ffmpeg: bool }` |
| `install_engine` | – | resolves when done; emits `engine-progress` events while running |
| `update_engine` | – | `string` (yt-dlp's message, e.g. "Updated yt-dlp to 2026.12.20") |
| `fetch_info` | `{ url, cookiesBrowser }` | `Info` (below); rejects with a readable string |
| `start_download` | `{ job }` (below) | resolves immediately; progress arrives as events |
| `cancel_download` | `{ id }` | – |
| `default_dir` | – | `string` (…/Downloads/ReelGrab) |
| `open_file` | `{ path }` | opens a downloaded file/folder (only those, plus media files and folders) |

`Info`: `{ title, uploader, duration (seconds|null), thumbnail (url|null), webpageUrl, extractor
(e.g. "Youtube", "Instagram"), isPlaylist: bool, entryCount: number|null, heights: number[]
(available video heights, high→low, e.g. [2160,1440,1080,720,480,360]) }`

`job`: `{ id (string, made by the UI), url, kind: "video"|"audio", quality: "best"|"2160"|"1440"|
"1080"|"720"|"480"|"360", audioFormat: "mp3"|"m4a", playlist: bool, dir: string,
cookiesBrowser: null|"chrome"|"safari"|"firefox"|"edge"|"brave" }`

Events (`listen(name, e => e.payload)`):
- `engine-progress`: `{ stage: "yt-dlp"|"ffmpeg"|"ffprobe"|"deno"|"done", downloaded: number, total: number|null }` (bytes)
- `download-progress`: `{ id, status: "starting"|"downloading"|"processing"|"done"|"error"|"cancelled",
  percent: number|null (0–100), speed: string|null ("4.2MiB/s"), eta: string|null ("00:12"),
  title: string|null, file: string|null (final file path when done), message: string|null (error text) }`

"Use sign-in from browser" (cookiesBrowser) is an optional setting for sites that need you to be
logged in (often Instagram). yt-dlp reads the browser's cookies locally; nothing is sent anywhere else.
