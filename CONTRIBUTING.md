# Contributing to ReelGrab

Thanks for helping. Bug reports, fixes and small improvements are all welcome.

## Reporting a problem

- First try **Settings → Engine → Update engine**. Many site problems are fixed by a newer yt-dlp.
- If a site's downloads are broken in yt-dlp itself, report it to
  [yt-dlp](https://github.com/yt-dlp/yt-dlp/issues) instead; ReelGrab will pick up the fix through the
  update button.
- Otherwise [open an issue](https://github.com/ShishirShastry/reelgrab/issues/new/choose) using the bug
  report template.

## Making a change

1. Fork the repo and create a branch from `main`.
2. Set up as described in [README.md → Build from source](README.md#build-from-source)
   (`npm ci`, then `npm run dev`).
3. Before opening a pull request, run in `src-tauri/`:

   ```sh
   cargo fmt
   cargo clippy -- -D warnings
   cargo test
   ```

   CI runs the same checks.
4. Keep pull requests focused: one fix or feature each, with a short note on what and why.

## Ground rules

- The front end in `ui/` is plain HTML/CSS/JS with no bundler or framework. Please keep it that way.
- Keep to the front end ↔ Rust contract (commands and events) unless the change updates both sides.
- No features for bypassing DRM, paywalls or private content. Such pull requests will be closed.
- By contributing you agree your work is released under the [MIT licence](LICENSE).
