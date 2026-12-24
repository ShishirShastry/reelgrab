/* ReelGrab — app front end (plain JS, no build step).
 * Talks to the Rust backend through the Tauri globals described in ARCHITECTURE.md.
 * When opened in a normal browser (no window.__TAURI__), a mock backend at the
 * bottom of this file is installed so the UI can be clicked through.
 */
(() => {
  'use strict';

  // ---------------------------------------------------------------------------
  // Constants & helpers
  // ---------------------------------------------------------------------------
  const LS_SETTINGS = 'reelgrab.settings.v1';
  const LS_HISTORY = 'reelgrab.history.v1';
  const HISTORY_MAX = 50;
  const STAGES = ['yt-dlp', 'ffmpeg', 'ffprobe', 'deno'];
  const QUALITIES = [
    ['best', 'Best'], ['2160', '4K'], ['1440', '1440p'], ['1080', '1080p'],
    ['720', '720p'], ['480', '480p'], ['360', '360p'],
  ];
  const QUALITY_LABEL = Object.fromEntries(QUALITIES);
  const BROWSERS = [
    ['', 'None'], ['chrome', 'Chrome'], ['safari', 'Safari'], ['firefox', 'Firefox'],
    ['edge', 'Edge'], ['brave', 'Brave'],
  ];
  const SITES = {
    youtube: ['YouTube', '#FF3D3D'], instagram: ['Instagram', '#E1306C'], tiktok: ['TikTok', '#25F4EE'],
    twitter: ['X', '#E7E9EA'], x: ['X', '#E7E9EA'], facebook: ['Facebook', '#1877F2'], vimeo: ['Vimeo', '#1AB7EA'],
    reddit: ['Reddit', '#FF4500'], twitch: ['Twitch', '#9146FF'], soundcloud: ['SoundCloud', '#FF7700'],
    dailymotion: ['Dailymotion', '#0A84FF'], bilibili: ['Bilibili', '#00A1D6'], pinterest: ['Pinterest', '#E60023'],
    bandcamp: ['Bandcamp', '#1DA0C3'], threads: ['Threads', '#F4F2FF'],
  };
  const RUNNING = new Set(['starting', 'downloading', 'processing']);
  const FINISHED = new Set(['done', 'error', 'cancelled']);

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  /** Tiny element builder: h('div', {class:'x', onclick}, child, 'text') */
  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v == null || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k === 'text') el.textContent = v;
        else if (k === 'html') el.innerHTML = v; // only ever used with static icon markup
        else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
        else if (v === true) el.setAttribute(k, '');
        else el.setAttribute(k, String(v));
      }
    }
    for (const c of children.flat()) {
      if (c == null || c === false) continue;
      el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return el;
  }

  const ICONS = {
    film: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="3"/><path d="M10 9.5v5l4.5-2.5z"/></svg>',
    music: '<svg viewBox="0 0 24 24"><path d="M9 18V6l11-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="17.5" cy="16" r="2.5"/></svg>',
    x: '<svg viewBox="0 0 24 24"><path d="M7 7l10 10M17 7L7 17"/></svg>',
    folder: '<svg viewBox="0 0 24 24"><path d="M3.5 7.5A2 2 0 0 1 5.5 5.5h4l2 2h7a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/></svg>',
    play: '<svg viewBox="0 0 24 24"><path d="M8 5.5v13l10.5-6.5z"/></svg>',
    retry: '<svg viewBox="0 0 24 24"><path d="M4 12a8 8 0 0 1 13.7-5.6L20 8.5"/><path d="M20 4v4.5h-4.5"/><path d="M20 12a8 8 0 0 1-13.7 5.6L4 15.5"/><path d="M4 20v-4.5h4.5"/></svg>',
    stop: '<svg viewBox="0 0 24 24"><rect x="7" y="7" width="10" height="10" rx="2"/></svg>',
    download: '<svg viewBox="0 0 24 24"><path d="M12 4v11m0 0l-4.5-4.5M12 15l4.5-4.5"/><path d="M5 19.5h14"/></svg>',
    alert: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5M12 16.5v.01"/></svg>',
    image: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="3"/><path d="M10 9.5v5l4.5-2.5z"/></svg>',
  };

  const errText = (e) => {
    if (e == null) return 'Something went wrong.';
    if (typeof e === 'string') return e;
    if (e.message) return e.message;
    try { return JSON.stringify(e); } catch { return String(e); }
  };

  function fmtBytes(n) {
    if (n == null || !isFinite(n)) return '';
    const mb = n / (1024 * 1024);
    return mb >= 100 ? `${Math.round(mb)} MB` : `${mb.toFixed(1)} MB`;
  }

  function fmtDuration(sec) {
    if (sec == null || !isFinite(sec) || sec <= 0) return '';
    const s = Math.round(sec);
    const hh = Math.floor(s / 3600), mm = Math.floor((s % 3600) / 60), ss = s % 60;
    const p = (x) => String(x).padStart(2, '0');
    return hh ? `${hh}:${p(mm)}:${p(ss)}` : `${mm}:${p(ss)}`;
  }

  function siteOf(extractor) {
    const raw = String(extractor || '').split(':')[0].trim();
    const key = raw.toLowerCase().replace(/[^a-z]/g, '');
    if (SITES[key]) return { name: SITES[key][0], color: SITES[key][1] };
    if (!raw || key === 'generic') return { name: 'Web', color: 'var(--violet)' };
    return { name: raw.charAt(0).toUpperCase() + raw.slice(1), color: 'var(--violet)' };
  }

  function fileName(path) {
    if (!path) return '';
    return String(path).split(/[\\/]/).pop();
  }

  /** Pull the first usable URL out of arbitrary pasted/dropped text. */
  function extractUrl(text) {
    const t = String(text || '').trim();
    if (!t) return null;
    const m = t.match(/https?:\/\/[^\s<>"'`]+/i);
    if (m) return m[0].replace(/[),.;!?]+$/, '');
    const bare = t.match(/^(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/\S*)?$/i);
    if (bare) return 'https://' + bare[0];
    return null;
  }

  /** Turn yt-dlp's raw errors into something a person can act on. */
  function friendlyError(e) {
    const raw = errText(e).trim();
    const clean = raw.replace(/^(?:ERROR:\s*)+/i, '').replace(/^\[[^\]]+\]\s*/, '').replace(/^[\w-]{6,}:\s+/, '').trim();
    const lc = raw.toLowerCase();
    let title = "Couldn't read that link";
    let body = clean || 'Something went wrong.';
    let suggestSignIn = false;
    let suggestUpdate = false;
    let short = null;
    if (/unsupported url/.test(lc)) {
      body = "This site isn't supported, or the link doesn't point to a video. Try copying the link straight from the video's page.";
      short = "This site isn't supported.";
    } else if (/(login|log in|sign in|logged-in|cookies|rate.?limit|private|not available.*account|age.?restricted|confirm your age|members.?only)/.test(lc)) {
      title = 'This video needs you to be signed in';
      body = 'Turn on "Use sign-in from browser" in Settings and pick a browser where you are logged in to this site. If the video is private, only its owner can share it.';
      suggestSignIn = true;
      short = 'Needs sign-in. Turn on "Use sign-in from browser" in Settings.';
    } else if (/(getaddrinfo|name or service|timed out|timeout|connection|network is unreachable|failed to resolve|temporary failure)/.test(lc)) {
      title = "Couldn't reach the site";
      body = 'Check your internet connection and try again.';
      short = "Couldn't reach the site. Check your connection.";
    } else if (/(http error 404|not found|does not exist|video unavailable|has been removed)/.test(lc)) {
      title = 'Video not found';
      body = 'It may have been removed, or the link is incomplete.';
      short = 'Video not found. It may have been removed.';
    } else if (/(http error 403|forbidden|signature|nsig|player response|unable to extract)/.test(lc)) {
      title = 'The site changed something';
      body = 'Updating the engine usually fixes this. Open Settings and choose "Update engine", then try again.';
      suggestUpdate = true;
      short = 'The site changed something. Try Update engine in Settings.';
    } else if (body.length > 220) {
      body = body.slice(0, 217) + '…';
    }
    return { title, body, raw, short: short || body, suggestSignIn, suggestUpdate };
  }

  function uid() {
    if (crypto.randomUUID) return crypto.randomUUID();
    return 'dl-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  // ---------------------------------------------------------------------------
  // State
  // ---------------------------------------------------------------------------
  let api = null;                 // { invoke, listen, dialog, opener }
  let engine = { ready: false, ytdlpVersion: null, ffmpeg: false };
  let current = null;             // { url, info } of the preview card
  let fetchSeq = 0;
  const downloads = new Map();    // id -> download record (insertion order = oldest first)

  const DEFAULT_SETTINGS = { dir: null, kind: 'video', quality: 'best', audioFormat: 'mp3', cookiesBrowser: null };
  let settings = loadSettings();

  function loadSettings() {
    try {
      const s = JSON.parse(localStorage.getItem(LS_SETTINGS) || '{}');
      return { ...DEFAULT_SETTINGS, ...(s && typeof s === 'object' ? s : {}) };
    } catch { return { ...DEFAULT_SETTINGS }; }
  }
  function saveSettings() {
    try { localStorage.setItem(LS_SETTINGS, JSON.stringify(settings)); } catch { /* storage full/blocked */ }
  }

  function loadHistory() {
    try {
      const arr = JSON.parse(localStorage.getItem(LS_HISTORY) || '[]');
      if (!Array.isArray(arr)) return;
      // stored newest-first; Map keeps oldest-first
      for (const d of arr.slice(0, HISTORY_MAX).reverse()) {
        if (!d || !d.id || !FINISHED.has(d.status)) continue;
        downloads.set(d.id, { ...d, speed: null, eta: null });
      }
    } catch { /* ignore corrupt history */ }
  }
  function saveHistory() {
    const finished = Array.from(downloads.values()).filter((d) => FINISHED.has(d.status)).reverse().slice(0, HISTORY_MAX)
      .map(({ id, url, title, thumbnail, extractor, kind, quality, audioFormat, playlist, entryCount, status, percent, file, message, createdAt, job }) =>
        ({ id, url, title, thumbnail, extractor, kind, quality, audioFormat, playlist, entryCount, status, percent, file, message, createdAt, job }));
    try { localStorage.setItem(LS_HISTORY, JSON.stringify(finished)); } catch { /* ignore */ }
  }

  // ---------------------------------------------------------------------------
  // Views
  // ---------------------------------------------------------------------------
  function showView(name) {
    $('#app').dataset.view = name;
    for (const v of ['loading', 'setup', 'main']) $(`#view-${v}`).hidden = v !== name;
    $('#open-settings').hidden = name !== 'main';
    if (name === 'main') requestAnimationFrame(() => $('#url').focus());
  }

  // ---------------------------------------------------------------------------
  // First-run setup
  // ---------------------------------------------------------------------------
  let installing = false;

  function resetStages() {
    for (const row of $$('.stage-row')) {
      row.classList.remove('is-active', 'is-done');
      $('[data-role="status"]', row).textContent = 'Waiting';
      const bar = $('.bar', row);
      bar.classList.remove('is-indeterminate');
      $('.bar-fill', bar).style.width = '0%';
    }
  }

  function onEngineProgress(p) {
    if (!p) return;
    const idx = p.stage === 'done' ? STAGES.length : STAGES.indexOf(p.stage);
    if (idx < 0) return;
    STAGES.forEach((stage, i) => {
      const row = $(`.stage-row[data-stage="${stage}"]`);
      if (!row) return;
      const status = $('[data-role="status"]', row);
      const bar = $('.bar', row);
      const fill = $('.bar-fill', bar);
      if (i < idx) {
        if (!row.classList.contains('is-done')) {
          row.classList.remove('is-active'); row.classList.add('is-done');
          status.textContent = 'Done';
          bar.classList.remove('is-indeterminate'); fill.style.width = '100%';
        }
      } else if (i === idx) {
        row.classList.add('is-active'); row.classList.remove('is-done');
        const total = p.total && p.total > 0 ? p.total : null;
        if (total) {
          const pct = Math.max(0, Math.min(100, (p.downloaded / total) * 100));
          bar.classList.remove('is-indeterminate');
          fill.style.width = pct.toFixed(1) + '%';
          status.textContent = `${fmtBytes(p.downloaded)} of ${fmtBytes(total)} · ${Math.floor(pct)}%`;
        } else {
          bar.classList.add('is-indeterminate');
          status.textContent = p.downloaded ? fmtBytes(p.downloaded) : 'Starting…';
        }
      }
    });
  }

  async function runInstall() {
    if (installing) return;
    installing = true;
    const btn = $('#setup-btn');
    $('#setup-error').hidden = true;
    btn.disabled = true;
    btn.classList.add('is-busy');
    resetStages();
    onEngineProgress({ stage: STAGES[0], downloaded: 0, total: null });
    try {
      await api.invoke('install_engine');
      onEngineProgress({ stage: 'done', downloaded: 0, total: null });
      engine = await api.invoke('engine_status');
      if (!engine.ready) throw new Error('The engine was downloaded but could not be started. Please try again.');
      renderEngine();
      await new Promise((r) => setTimeout(r, 450));
      showView('main');
    } catch (e) {
      $('#setup-error-msg').textContent = friendlySetupError(e);
      $('#setup-error').hidden = false;
      $('.btn-label', btn).textContent = 'Retry';
      for (const row of $$('.stage-row.is-active')) {
        row.classList.remove('is-active');
        $('[data-role="status"]', row).textContent = 'Stopped';
      }
    } finally {
      btn.disabled = false;
      btn.classList.remove('is-busy');
      installing = false;
    }
  }

  function friendlySetupError(e) {
    const raw = errText(e);
    if (/(getaddrinfo|resolve|timed out|timeout|network|connection|offline)/i.test(raw)) {
      return 'ReelGrab could not reach the download server. Check your internet connection and try again.';
    }
    if (/(permission|denied|read-only|EACCES)/i.test(raw)) {
      return "ReelGrab couldn't write to its data folder. Check disk space and permissions, then try again. (" + raw + ')';
    }
    return raw;
  }

  // ---------------------------------------------------------------------------
  // Paste / fetch info / preview
  // ---------------------------------------------------------------------------
  const HINT_DEFAULT = 'Press Enter to grab. You can also drop a link anywhere on this window.';

  function setHint(text, isError) {
    const hint = $('#paste-hint');
    hint.textContent = text || HINT_DEFAULT;
    hint.classList.toggle('is-error', !!isError);
    $('#grab-form').classList.toggle('is-invalid', !!isError);
  }

  function shakePaste() {
    const f = $('#grab-form');
    f.classList.remove('shake');
    void f.offsetWidth;
    f.classList.add('shake');
  }

  async function grab(rawText) {
    const url = extractUrl(rawText);
    if (!url) {
      setHint(rawText.trim() ? "That doesn't look like a link. Copy the address of the video's page and paste it here." : 'Paste a link first.', true);
      shakePaste();
      $('#url').focus();
      return;
    }
    setHint();
    $('#url').value = url;
    syncClear();
    const seq = ++fetchSeq;
    current = null;
    setFetching(true);
    renderSkeleton();
    try {
      const info = await api.invoke('fetch_info', { url, cookiesBrowser: settings.cookiesBrowser || null });
      if (seq !== fetchSeq) return;
      current = { url, info };
      renderPreview(info);
    } catch (e) {
      if (seq !== fetchSeq) return;
      renderFetchError(friendlyError(e), url);
    } finally {
      if (seq === fetchSeq) setFetching(false);
    }
  }

  function setFetching(on) {
    const btn = $('#grab-btn');
    btn.disabled = on;
    btn.classList.toggle('is-busy', on);
    btn.setAttribute('aria-busy', on ? 'true' : 'false');
  }

  function clearPreview() {
    fetchSeq++;
    setFetching(false);
    current = null;
    $('#preview-slot').replaceChildren();
  }

  function thumbEl(src, cls) {
    const wrap = h('div', { class: cls });
    const fallback = h('div', { class: 'thumb-fallback', html: ICONS.image });
    if (src) {
      const img = h('img', { alt: '', src, width: 320, height: 180, loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer', draggable: 'false' });
      img.addEventListener('error', () => { img.remove(); wrap.prepend(fallback); }, { once: true });
      wrap.append(img);
    } else {
      wrap.append(fallback);
    }
    return wrap;
  }

  function renderSkeleton() {
    const card = h('article', { class: 'card preview skeleton', 'aria-busy': 'true', 'aria-label': 'Loading video details' },
      h('div', { class: 'pv-media sk' }),
      h('div', { class: 'pv-info' },
        h('div', { class: 'pv-badges' }, h('span', { class: 'sk sk-badge' })),
        h('div', { class: 'sk sk-line w90' }),
        h('div', { class: 'sk sk-line w60' }),
        h('div', { class: 'skeleton-label' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), 'Reading link…'),
      ),
      h('div', { class: 'pv-options' },
        h('span', { class: 'sk sk-seg' }), h('span', { class: 'sk sk-sel' }), h('span', { class: 'sk sk-btn' })),
    );
    $('#preview-slot').replaceChildren(card);
  }

  function renderFetchError(err, url) {
    const actions = [h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => grab(url) }, 'Try again')];
    if (err.suggestSignIn || err.suggestUpdate) {
      actions.push(h('button', {
        class: 'btn btn-ghost btn-sm', type: 'button',
        onclick: () => openSettings(err.suggestSignIn ? '#set-cookies' : '#eng-update'),
      }, 'Open Settings'));
    }
    const showDetails = err.raw && err.raw !== err.body;
    const card = h('div', { class: 'notice', role: 'alert' },
      h('span', { html: ICONS.alert }).firstChild,
      h('div', null,
        h('p', { class: 'notice-title', text: err.title }),
        h('p', { class: 'notice-body', text: err.body }),
        showDetails && h('details', null, h('summary', null, 'Details'), h('pre', { text: err.raw })),
        h('div', { class: 'notice-actions' }, actions),
      ),
      h('button', { class: 'icon-btn icon-btn-sm', type: 'button', 'aria-label': 'Dismiss', html: ICONS.x, onclick: clearPreview }),
    );
    $('#preview-slot').replaceChildren(card);
  }

  function availableQualities(heights) {
    const hs = new Set((Array.isArray(heights) ? heights : []).map(Number));
    return QUALITIES.filter(([v]) => v === 'best' || hs.has(Number(v)));
  }

  function pickQuality(opts, wanted) {
    if (wanted === 'best' || opts.some(([v]) => v === wanted)) {
      return opts.some(([v]) => v === wanted) ? wanted : 'best';
    }
    // Highest available at or below the preferred height.
    const w = Number(wanted);
    const below = opts.filter(([v]) => v !== 'best' && Number(v) <= w);
    return below.length ? below[0][0] : 'best';
  }

  function renderPreview(info) {
    const site = siteOf(info.extractor);
    const dur = fmtDuration(info.duration);
    const qOpts = availableQualities(info.heights);
    const formId = 'pv-' + Date.now().toString(36);

    const media = thumbEl(info.thumbnail, 'pv-media');
    if (dur && !info.isPlaylist) media.append(h('span', { class: 'pv-dur', text: dur }));

    const siteBadge = h('span', { class: 'badge badge-site', text: site.name });
    siteBadge.style.setProperty('--site', site.color); // CSSOM, not an inline style attribute (CSP-safe)
    const badges = h('div', { class: 'pv-badges' }, siteBadge);
    if (info.isPlaylist) {
      badges.append(h('span', { class: 'badge', text: info.entryCount ? `Playlist · ${info.entryCount} items` : 'Playlist' }));
    }

    const subBits = [info.uploader, info.isPlaylist && dur ? dur : null].filter(Boolean);

    // Options
    const kindSeg = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'Format' },
      ['video', 'audio'].map((k) => h('label', null,
        h('input', { type: 'radio', name: formId + '-kind', value: k, checked: settings.kind === k }),
        h('span', { text: k === 'video' ? 'Video' : 'Audio' }))));

    const qSel = h('select', { 'aria-label': 'Video quality' },
      qOpts.map(([v, label]) => h('option', { value: v, text: v === 'best' ? 'Best quality' : label })));
    qSel.value = pickQuality(qOpts, settings.quality);
    const qWrap = h('span', { class: 'select' }, qSel);

    const aSel = h('select', { 'aria-label': 'Audio format' },
      h('option', { value: 'mp3', text: 'MP3' }), h('option', { value: 'm4a', text: 'M4A' }));
    aSel.value = settings.audioFormat === 'm4a' ? 'm4a' : 'mp3';
    const aWrap = h('span', { class: 'select' }, aSel);

    let plInput = null;
    let plSwitch = null;
    if (info.isPlaylist) {
      plInput = h('input', { type: 'checkbox', role: 'switch', checked: true });
      plSwitch = h('label', { class: 'switch' }, plInput, h('span', { class: 'track', 'aria-hidden': 'true' }),
        h('span', { class: 'switch-text', text: 'Whole playlist' }));
    }

    const dlBtn = h('button', { class: 'btn btn-primary', type: 'button', html: ICONS.download }, 'Download');

    const syncKind = () => {
      const kind = $(`input[name="${formId}-kind"]:checked`, kindSeg)?.value || 'video';
      qWrap.hidden = kind !== 'video';
      aWrap.hidden = kind !== 'audio';
    };
    kindSeg.addEventListener('change', syncKind);
    syncKind();

    dlBtn.addEventListener('click', () => {
      const kind = $(`input[name="${formId}-kind"]:checked`, kindSeg)?.value || 'video';
      startDownload({
        url: current?.url || info.webpageUrl,
        info,
        kind,
        quality: kind === 'video' ? qSel.value : 'best',
        audioFormat: aSel.value,
        playlist: !!(plInput && plInput.checked),
      });
    });

    const card = h('article', { class: 'card preview', 'aria-label': 'Video details' },
      media,
      h('div', { class: 'pv-info' },
        badges,
        h('h3', { class: 'pv-title', text: info.title || 'Untitled', title: info.title || '' }),
        subBits.length ? h('p', { class: 'pv-sub', text: subBits.join(' · ') }) : null,
      ),
      h('button', { class: 'icon-btn icon-btn-sm pv-close', type: 'button', 'aria-label': 'Dismiss', html: ICONS.x, onclick: () => { clearPreview(); $('#url').focus(); } }),
      h('div', { class: 'pv-options' }, kindSeg, qWrap, aWrap, plSwitch, h('span', { class: 'spacer' }), dlBtn),
    );
    $('#preview-slot').replaceChildren(card);
    dlBtn.focus({ preventScroll: true });
  }

  // ---------------------------------------------------------------------------
  // Downloads
  // ---------------------------------------------------------------------------
  async function ensureDir() {
    if (settings.dir) return settings.dir;
    try {
      settings.dir = await api.invoke('default_dir');
      saveSettings();
      renderSettings();
    } catch { /* backend will report a readable error */ }
    return settings.dir;
  }

  async function startDownload({ url, info, kind, quality, audioFormat, playlist }) {
    const dir = await ensureDir();
    const id = uid();
    const job = {
      id, url, kind,
      quality: kind === 'video' ? quality : 'best',
      audioFormat,
      playlist: !!playlist,
      dir: dir || '',
      cookiesBrowser: settings.cookiesBrowser || null,
    };
    const d = {
      id, url, job, kind, quality: job.quality, audioFormat, playlist: job.playlist,
      title: info?.title || url, thumbnail: info?.thumbnail || null, extractor: info?.extractor || null,
      entryCount: info?.entryCount || null,
      status: 'starting', percent: null, speed: null, eta: null, file: null, message: null,
      createdAt: Date.now(),
    };
    downloads.set(id, d);
    renderRow(d, true);
    renderListChrome();

    clearPreview();
    $('#url').value = '';
    syncClear();
    $('#url').focus();

    try {
      await api.invoke('start_download', { job });
    } catch (e) {
      applyProgress({ id, status: 'error', message: errText(e) });
    }
  }

  async function retryDownload(oldId) {
    const old = downloads.get(oldId);
    if (!old) return;
    const id = uid();
    const job = { ...(old.job || {}), id, dir: (old.job && old.job.dir) || settings.dir || '' };
    if (!job.url) job.url = old.url;
    const d = { ...old, id, job, status: 'starting', percent: null, speed: null, eta: null, file: null, message: null, createdAt: Date.now() };
    // Replace in place but move to top (newest).
    downloads.delete(oldId);
    rowEls.get(oldId)?.remove();
    rowEls.delete(oldId);
    downloads.set(id, d);
    renderRow(d, true);
    renderListChrome();
    saveHistory();
    try {
      await api.invoke('start_download', { job });
    } catch (e) {
      applyProgress({ id, status: 'error', message: errText(e) });
    }
  }

  async function cancelDownload(id) {
    const d = downloads.get(id);
    if (!d || !RUNNING.has(d.status)) return;
    d.cancelling = true;
    updateRow(d);
    try {
      await api.invoke('cancel_download', { id });
    } catch (e) {
      d.cancelling = false;
      updateRow(d);
      toast("Couldn't cancel: " + errText(e), 'error');
    }
  }

  function removeDownload(id) {
    downloads.delete(id);
    const el = rowEls.get(id);
    rowEls.delete(id);
    el?.remove();
    renderListChrome();
    saveHistory();
  }

  function applyProgress(p) {
    if (!p || !p.id) return;
    const d = downloads.get(p.id);
    if (!d) return;
    const wasFinished = FINISHED.has(d.status);
    if (wasFinished && !FINISHED.has(p.status)) return; // late event after finish
    if (p.title) d.title = p.title;
    if (p.status) d.status = p.status;
    if (p.percent != null && isFinite(p.percent)) d.percent = Math.max(0, Math.min(100, p.percent));
    d.speed = p.speed || null;
    d.eta = p.eta || null;
    if (p.file) d.file = p.file;
    if (p.message) d.message = p.message;
    if (d.status === 'done') { d.percent = 100; d.cancelling = false; }
    if (d.status === 'cancelled' || d.status === 'error') d.cancelling = false;
    updateRow(d);
    if (FINISHED.has(d.status)) {
      renderListChrome();
      saveHistory();
    }
  }


  const rowEls = new Map(); // id -> <li>

  function tagFor(d) {
    const parts = [];
    if (d.kind === 'audio') parts.push((d.audioFormat || 'mp3').toUpperCase());
    else parts.push(d.quality === 'best' || !d.quality ? 'Best' : QUALITY_LABEL[d.quality] || d.quality);
    if (d.playlist) parts.push(d.entryCount ? `Playlist · ${d.entryCount}` : 'Playlist');
    return parts.join(' · ');
  }

  function renderRow(d, prepend) {
    const li = h('li', { class: 'dl', 'data-id': d.id });
    const thumb = thumbEl(d.thumbnail, 'dl-thumb');
    thumb.append(h('span', { class: 'kind-icon', 'aria-hidden': 'true', html: d.kind === 'audio' ? ICONS.music : ICONS.film }));
    li.append(
      thumb,
      h('div', { class: 'dl-body' },
        h('div', { class: 'dl-top' }, h('p', { class: 'dl-title' }), h('span', { class: 'dl-tag' })),
        h('span', { class: 'bar', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100' }, h('span', { class: 'bar-fill' })),
        h('div', { class: 'dl-meta' }, h('span', { class: 'dl-status' }), h('span', { class: 'dl-stats' })),
      ),
      h('div', { class: 'dl-actions' }),
    );
    rowEls.set(d.id, li);
    const list = $('#dl-list');
    if (prepend) list.prepend(li); else list.append(li);
    updateRow(d);
    return li;
  }

  function updateRow(d) {
    const li = rowEls.get(d.id);
    if (!li) return;
    const prev = li.dataset.status;
    li.dataset.status = d.status;

    const titleEl = $('.dl-title', li);
    if (titleEl.textContent !== d.title) { titleEl.textContent = d.title || d.url; titleEl.title = d.title || d.url; }
    $('.dl-tag', li).textContent = tagFor(d);

    const bar = $('.bar', li);
    const fill = $('.bar-fill', bar);
    const indeterminate = d.status === 'starting' || d.status === 'processing' || (d.status === 'downloading' && d.percent == null);
    bar.classList.toggle('is-indeterminate', indeterminate && !d.cancelling);
    bar.classList.toggle('is-done', d.status === 'done');
    bar.classList.toggle('is-error', d.status === 'error');
    bar.classList.toggle('is-muted', d.status === 'cancelled' || !!d.cancelling);
    if (!indeterminate) fill.style.width = (d.percent || 0).toFixed(1) + '%';
    if (d.percent != null) bar.setAttribute('aria-valuenow', String(Math.round(d.percent))); else bar.removeAttribute('aria-valuenow');
    bar.setAttribute('aria-label', `Progress for ${d.title || 'download'}`);

    const statusEl = $('.dl-status', li);
    const statsEl = $('.dl-stats', li);
    statusEl.removeAttribute('title');
    statsEl.textContent = '';
    if (d.cancelling && RUNNING.has(d.status)) {
      statusEl.textContent = 'Cancelling…';
    } else if (d.status === 'starting') {
      statusEl.textContent = 'Starting…';
    } else if (d.status === 'downloading') {
      statusEl.textContent = d.percent != null ? `Downloading · ${Math.floor(d.percent)}%` : 'Downloading…';
      const bits = [d.speed, d.eta ? `${d.eta} left` : null].filter(Boolean);
      statsEl.textContent = bits.join(' · ');
    } else if (d.status === 'processing') {
      statusEl.textContent = d.kind === 'audio' ? 'Converting audio…' : 'Finishing up…';
    } else if (d.status === 'done') {
      statusEl.replaceChildren('Saved', d.file ? h('span', { class: 'file', text: ' · ' + fileName(d.file) }) : '');
      if (d.file) statusEl.title = d.file;
    } else if (d.status === 'error') {
      statusEl.textContent = friendlyError(d.message || 'Download failed.').short;
      statusEl.title = d.message || '';
    } else if (d.status === 'cancelled') {
      statusEl.textContent = 'Cancelled';
    }

    // Rebuild actions only when the state category changes.
    const cat = d.cancelling ? 'cancelling' : RUNNING.has(d.status) ? 'running' : d.status;
    if (li.dataset.cat === cat && prev) return;
    li.dataset.cat = cat;
    const actions = $('.dl-actions', li);
    const label = d.title || 'download';
    if (cat === 'running' || cat === 'cancelling') {
      actions.replaceChildren(
        h('button', { class: 'btn btn-ghost btn-sm', type: 'button', disabled: cat === 'cancelling', 'aria-label': `Cancel ${label}`, onclick: () => cancelDownload(d.id) }, 'Cancel'));
    } else if (cat === 'done') {
      actions.replaceChildren(
        h('button', { class: 'btn btn-ghost btn-sm', type: 'button', title: 'Show in folder', 'aria-label': `Show ${label} in folder`, onclick: () => reveal(d), html: ICONS.folder },
          h('span', { class: 'btn-label-long', text: 'Show in folder' })),
        h('button', { class: 'btn btn-ghost btn-sm', type: 'button', 'aria-label': `Open ${label}`, onclick: () => openFile(d), html: ICONS.play }, 'Open'),
        removeBtn(d, label));
    } else {
      actions.replaceChildren(
        h('button', { class: 'btn btn-ghost btn-sm', type: 'button', 'aria-label': `Retry ${label}`, onclick: () => retryDownload(d.id), html: ICONS.retry }, 'Retry'),
        removeBtn(d, label));
    }
  }

  function removeBtn(d, label) {
    return h('button', { class: 'icon-btn', type: 'button', title: 'Remove from list', 'aria-label': `Remove ${label} from list`, html: ICONS.x, onclick: () => removeDownload(d.id) });
  }

  function renderListChrome() {
    const n = downloads.size;
    $('#dl-empty').hidden = n > 0;
    $('#dl-list').hidden = n === 0;
    const running = Array.from(downloads.values()).filter((d) => RUNNING.has(d.status)).length;
    $('#dl-count').textContent = running ? `${running} active` : (n ? String(n) : '');
    $('#clear-finished').hidden = !Array.from(downloads.values()).some((d) => FINISHED.has(d.status));
  }

  function renderHistory() {
    $('#dl-list').replaceChildren();
    rowEls.clear();
    for (const d of downloads.values()) renderRow(d, true);
    renderListChrome();
  }

  async function reveal(d) {
    if (!d.file) return toast("ReelGrab doesn't know where this file was saved.", 'error');
    try { await api.opener.revealItemInDir(d.file); } catch (e) { toast(fileError(e), 'error'); }
  }
  async function openFile(d) {
    if (!d.file) return toast("ReelGrab doesn't know where this file was saved.", 'error');
    try { await api.invoke('open_file', { path: d.file }); } catch (e) { toast(fileError(e), 'error'); }
  }
  function fileError(e) {
    const t = errText(e);
    if (/(not found|no such file|does not exist|os error 2)/i.test(t)) return 'That file is gone. It may have been moved or deleted.';
    return "Couldn't open it: " + t;
  }

  // ---------------------------------------------------------------------------
  // Settings drawer
  // ---------------------------------------------------------------------------
  let lastFocus = null;

  function openSettings(focusSel) {
    lastFocus = document.activeElement;
    renderSettings();
    $('#scrim').hidden = false;
    $('#settings').hidden = false;
    $('#stage').inert = true;
    $('.topbar').inert = true;
    requestAnimationFrame(() => {
      const target = (focusSel && $(focusSel)) || $('#close-settings');
      target.focus();
    });
    refreshEngine();
  }

  function closeSettings() {
    if ($('#settings').hidden) return;
    $('#scrim').hidden = true;
    $('#settings').hidden = true;
    $('#stage').inert = false;
    $('.topbar').inert = false;
    (lastFocus && document.contains(lastFocus) ? lastFocus : $('#open-settings')).focus();
  }

  function renderSettings() {
    const dirEl = $('#set-dir');
    dirEl.textContent = settings.dir || 'Downloads › ReelGrab';
    dirEl.title = settings.dir || '';
    for (const r of $$('input[name="set-kind"]')) r.checked = r.value === settings.kind;
    $('#set-quality').value = settings.quality;
    $('#set-audio').value = settings.audioFormat;
    $('#set-cookies').value = settings.cookiesBrowser || '';
    renderEngine();
  }

  function renderEngine() {
    $('#eng-ytdlp').textContent = engine.ytdlpVersion || (engine.ready ? 'Installed' : 'Not installed');
    const ff = $('#eng-ffmpeg');
    ff.textContent = engine.ffmpeg ? 'Installed' : 'Missing';
    ff.className = engine.ffmpeg ? 'ok-text' : 'err-text';
  }

  async function refreshEngine() {
    try { engine = await api.invoke('engine_status'); renderEngine(); } catch { /* keep last known */ }
  }

  async function updateEngine() {
    const btn = $('#eng-update');
    const msg = $('#eng-msg');
    btn.disabled = true;
    btn.classList.add('is-busy');
    msg.hidden = true;
    try {
      const text = await api.invoke('update_engine');
      msg.textContent = (text && String(text).trim()) || 'The engine is up to date.';
      msg.classList.remove('is-error');
      await refreshEngine();
    } catch (e) {
      msg.textContent = "Couldn't update: " + errText(e);
      msg.classList.add('is-error');
    } finally {
      msg.hidden = false;
      btn.disabled = false;
      btn.classList.remove('is-busy');
    }
  }

  async function changeDir() {
    try {
      const picked = await api.dialog.open({ directory: true, multiple: false, defaultPath: settings.dir || undefined, title: 'Choose where ReelGrab saves files' });
      const path = Array.isArray(picked) ? picked[0] : picked;
      if (!path) return;
      settings.dir = String(path);
      saveSettings();
      renderSettings();
      toast('Files will be saved to ' + fileName(settings.dir), 'ok');
    } catch (e) {
      toast("Couldn't open the folder picker: " + errText(e), 'error');
    }
  }

  async function resetDir() {
    try {
      settings.dir = await api.invoke('default_dir');
      saveSettings();
      renderSettings();
    } catch (e) { toast(errText(e), 'error'); }
  }

  // ---------------------------------------------------------------------------
  // Toasts
  // ---------------------------------------------------------------------------
  function toast(text, kind) {
    const el = h('div', { class: 'toast' + (kind ? ' is-' + kind : ''), text });
    const box = $('#toasts');
    box.append(el);
    while (box.children.length > 3) box.firstElementChild.remove();
    setTimeout(() => {
      el.classList.add('is-leaving');
      setTimeout(() => el.remove(), 220);
    }, kind === 'error' ? 5200 : 3200);
  }

  // ---------------------------------------------------------------------------
  // Wiring
  // ---------------------------------------------------------------------------
  function syncClear() { $('#clear-url').hidden = !$('#url').value; }

  function bindUI() {
    // Logo fallback if ./logo.svg is missing.
    const logoImg = $('#logo-img');
    const noLogo = () => $('#logo').classList.add('no-img');
    logoImg.addEventListener('error', noLogo);
    if (logoImg.complete && logoImg.naturalWidth === 0) noLogo();

    $('#setup-btn').addEventListener('click', runInstall);

    const input = $('#url');
    $('#grab-form').addEventListener('submit', (e) => { e.preventDefault(); grab(input.value); });
    input.addEventListener('input', () => { syncClear(); if ($('#paste-hint').classList.contains('is-error')) setHint(); });
    input.addEventListener('paste', () => {
      // Auto-grab when a link is pasted into an empty box.
      if (input.value.trim()) return;
      setTimeout(() => { if (extractUrl(input.value)) grab(input.value); }, 0);
    });
    $('#clear-url').addEventListener('click', () => { input.value = ''; syncClear(); setHint(); clearPreview(); input.focus(); });

    $('#clear-finished').addEventListener('click', () => {
      for (const d of Array.from(downloads.values())) if (FINISHED.has(d.status)) removeDownload(d.id);
    });

    // Settings
    $('#set-quality').replaceChildren(...QUALITIES.map(([v, l]) => h('option', { value: v, text: v === 'best' ? 'Best available' : l })));
    $('#set-cookies').replaceChildren(...BROWSERS.map(([v, l]) => h('option', { value: v, text: l })));
    $('#open-settings').addEventListener('click', () => openSettings());
    $('#close-settings').addEventListener('click', closeSettings);
    $('#scrim').addEventListener('click', closeSettings);
    $('#set-dir-change').addEventListener('click', changeDir);
    $('#set-dir-reset').addEventListener('click', resetDir);
    for (const r of $$('input[name="set-kind"]')) r.addEventListener('change', () => { settings.kind = r.value; saveSettings(); });
    $('#set-quality').addEventListener('change', (e) => { settings.quality = e.target.value; saveSettings(); });
    $('#set-audio').addEventListener('change', (e) => { settings.audioFormat = e.target.value; saveSettings(); });
    $('#set-cookies').addEventListener('change', (e) => { settings.cookiesBrowser = e.target.value || null; saveSettings(); });
    $('#eng-update').addEventListener('click', updateEngine);

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !$('#settings').hidden) { e.preventDefault(); closeSettings(); return; }
      if (e.key === 'Tab' && !$('#settings').hidden) trapFocus(e);
      if ((e.metaKey || e.ctrlKey) && e.key === ',' && $('#app').dataset.view === 'main') { e.preventDefault(); openSettings(); }
    });

    bindDrop();
  }

  function trapFocus(e) {
    const f = $$('#settings button, #settings select, #settings input, #settings summary, #settings [tabindex]:not([tabindex="-1"])')
      .filter((el) => !el.disabled && el.offsetParent !== null);
    if (!f.length) return;
    const first = f[0], last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }

  // Drag & drop of a URL or text. (In Tauri, the window needs dragDropEnabled:false
  // for HTML5 drop events to reach the page.)
  function bindDrop() {
    const overlay = $('#drop');
    let depth = 0;
    const accepts = (e) => {
      if ($('#app').dataset.view !== 'main' || !$('#settings').hidden) return false;
      const types = Array.from(e.dataTransfer?.types || []);
      return types.includes('text/uri-list') || types.includes('text/plain');
    };
    window.addEventListener('dragenter', (e) => {
      if (!accepts(e)) return;
      e.preventDefault();
      depth++;
      overlay.hidden = false;
    });
    window.addEventListener('dragover', (e) => {
      if (!accepts(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    });
    window.addEventListener('dragleave', () => {
      depth = Math.max(0, depth - 1);
      if (!depth) overlay.hidden = true;
    });
    window.addEventListener('drop', (e) => {
      depth = 0;
      overlay.hidden = true;
      if (!accepts(e)) return;
      e.preventDefault();
      const dt = e.dataTransfer;
      const uriList = (dt.getData('text/uri-list') || '').split(/\r?\n/).find((l) => l && !l.startsWith('#'));
      const text = uriList || dt.getData('text/plain') || '';
      if (e.target === $('#url')) $('#url').value = '';
      $('#url').value = text.trim();
      syncClear();
      grab(text);
    });
  }

  async function subscribe() {
    await api.listen('engine-progress', (e) => onEngineProgress(e.payload));
    await api.listen('download-progress', (e) => applyProgress(e.payload));
  }

  async function boot() {
    const t = window.__TAURI__;
    api = {
      invoke: t.core.invoke,
      listen: t.event.listen,
      dialog: t.dialog,
      opener: t.opener,
    };
    bindUI();
    loadHistory();
    renderHistory();
    renderSettings();
    try { await subscribe(); } catch (e) { console.error('listen failed', e); }

    try {
      engine = await api.invoke('engine_status');
    } catch (e) {
      engine = { ready: false, ytdlpVersion: null, ffmpeg: false };
      $('#setup-error-msg').textContent = friendlySetupError(e);
      $('#setup-error').hidden = false;
    }
    renderEngine();
    showView(engine.ready ? 'main' : 'setup');
    if (!settings.dir) ensureDir();
  }

  // ===========================================================================
  // ===========================================================================
  //  BROWSER MOCK — only used when window.__TAURI__ is missing (opened as a file
  //  or in a normal browser). Fakes the backend so the UI can be clicked through.
  //  URL params: ?mock=ready skips setup, ?mock=setup forces it.
  //  Links containing "fail" fail to load, "error" fail mid-download,
  //  "login" need sign-in, "list" / "playlist" are playlists, "nothumb" has no thumbnail.
  // ===========================================================================
  // ===========================================================================
  function installMock() {
    const listeners = {};
    const emit = (event, payload) => (listeners[event] || []).forEach((cb) => cb({ event, payload }));
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const params = new URLSearchParams(location.search);
    const KEY = 'reelgrab.mock.engineReady';
    if (params.get('mock') === 'setup') localStorage.removeItem(KEY);
    if (params.get('mock') === 'ready') localStorage.setItem(KEY, '1');
    let ready = localStorage.getItem(KEY) === '1';
    let ytdlpVersion = ready ? '2026.12.20' : null;
    const timers = new Map();

    const thumb = (seed, a, b) => {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360">
        <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient>
        <radialGradient id="r" cx=".75" cy=".2" r=".8"><stop offset="0" stop-color="#fff" stop-opacity=".35"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient></defs>
        <rect width="640" height="360" fill="url(#g)"/><rect width="640" height="360" fill="url(#r)"/>
        <circle cx="${120 + (seed % 5) * 80}" cy="${250 - (seed % 3) * 40}" r="${90 + (seed % 4) * 20}" fill="#0E0B1F" opacity=".18"/>
        <path d="M0 300 Q160 ${220 + (seed % 7) * 10} 320 290 T640 270 V360 H0Z" fill="#0E0B1F" opacity=".35"/></svg>`;
      return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    };
    const hash = (s) => Array.from(s).reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);

    const commands = {
      async open_file({ path }) { console.info('[mock] open', path); },
      async engine_status() { await sleep(250); return { ready, ytdlpVersion, ffmpeg: ready }; },
      async install_engine() {
        const sizes = { 'yt-dlp': 18e6, ffmpeg: 62e6, ffprobe: 58e6, deno: 42e6 };
        for (const stage of ['yt-dlp', 'ffmpeg', 'ffprobe', 'deno']) {
          const total = sizes[stage];
          emit('engine-progress', { stage, downloaded: 0, total: stage === 'ffprobe' ? null : total });
          for (let got = 0; got < total;) {
            await sleep(110);
            got = Math.min(total, got + total / (8 + Math.random() * 6));
            emit('engine-progress', { stage, downloaded: got, total: stage === 'ffprobe' ? null : total });
          }
        }
        emit('engine-progress', { stage: 'done', downloaded: 0, total: null });
        ready = true; ytdlpVersion = '2026.12.20';
        localStorage.setItem(KEY, '1');
      },
      async update_engine() {
        await sleep(1400);
        const was = ytdlpVersion;
        ytdlpVersion = '2026.12.24';
        return was === ytdlpVersion ? 'yt-dlp is up to date (2026.12.24)' : `Updated yt-dlp to ${ytdlpVersion}`;
      },
      async default_dir() { return '/Users/you/Downloads/ReelGrab'; },
      async fetch_info({ url }) {
        await sleep(1100 + Math.random() * 500);
        const u = url.toLowerCase();
        if (u.includes('fail')) throw `ERROR: [generic] Unsupported URL: ${url}`;
        if (u.includes('login')) throw 'ERROR: [Instagram] C9xYz: Requested content is not available, rate-limit reached or login required. Use --cookies-from-browser or --cookies for the authentication.';
        const n = hash(u);
        const isPlaylist = /list|playlist/.test(u);
        let extractor = 'Youtube', heights = [2160, 1440, 1080, 720, 480, 360], uploader = 'Northern Lights Films';
        let title = 'Chasing the Aurora: 4K Timelapse Over the Lofoten Islands';
        if (u.includes('instagram')) { extractor = 'Instagram'; heights = [1080, 720, 480]; uploader = 'studio.marlow'; title = 'Golden hour on the coast — a 30 second reel'; }
        else if (u.includes('tiktok')) { extractor = 'TikTok'; heights = [1080, 720]; uploader = '@kitchen.lab'; title = 'The 3-ingredient pasta everyone is making this week'; }
        else if (u.includes('vimeo')) { extractor = 'Vimeo'; heights = [1440, 1080, 720, 360]; uploader = 'Field Notes'; title = 'Small Rooms, Big Light — short documentary'; }
        if (isPlaylist) title = 'Lo-fi Beats to Study To — Winter Collection';
        const palettes = [['#FF3D6E', '#7C5CFF'], ['#FF8A3D', '#FF3D6E'], ['#2BD9A0', '#7C5CFF'], ['#7C5CFF', '#17132E']];
        const [a, b] = palettes[n % palettes.length];
        return {
          title, uploader, duration: isPlaylist ? 9873 : 95 + (n % 900),
          thumbnail: u.includes('nothumb') ? null : thumb(n, a, b),
          webpageUrl: url, extractor, isPlaylist, entryCount: isPlaylist ? 24 : null, heights,
        };
      },
      async start_download({ job }) {
        const willFail = job.url.toLowerCase().includes('error');
        let pct = 0;
        const tick = () => {
          if (!timers.has(job.id)) return;
          if (pct >= 100) {
            emit('download-progress', { id: job.id, status: 'processing', percent: 100, speed: null, eta: null, title: null, file: null, message: null });
            timers.set(job.id, setTimeout(() => {
              timers.delete(job.id);
              const ext = job.kind === 'audio' ? job.audioFormat : 'mp4';
              emit('download-progress', { id: job.id, status: 'done', percent: 100, speed: null, eta: null, title: null, file: `${job.dir}/Video ${job.id.slice(0, 4)}.${ext}`, message: null });
            }, 1100));
            return;
          }
          if (willFail && pct > 38) {
            timers.delete(job.id);
            emit('download-progress', { id: job.id, status: 'error', percent: pct, speed: null, eta: null, title: null, file: null, message: 'ERROR: unable to download video data: HTTP Error 403: Forbidden' });
            return;
          }
          pct = Math.min(100, pct + 2 + Math.random() * 6);
          const speed = (2 + Math.random() * 9).toFixed(1) + 'MiB/s';
          const left = Math.round((100 - pct) / 4);
          emit('download-progress', { id: job.id, status: 'downloading', percent: pct, speed, eta: `00:${String(left).padStart(2, '0')}`, title: null, file: null, message: null });
          timers.set(job.id, setTimeout(tick, 260));
        };
        setTimeout(() => emit('download-progress', { id: job.id, status: 'starting', percent: null, speed: null, eta: null, title: null, file: null, message: null }), 30);
        timers.set(job.id, setTimeout(tick, 900));
      },
      async cancel_download({ id }) {
        clearTimeout(timers.get(id));
        timers.delete(id);
        await sleep(300);
        emit('download-progress', { id, status: 'cancelled', percent: null, speed: null, eta: null, title: null, file: null, message: null });
      },
    };

    window.__TAURI__ = {
      __mock: true,
      core: {
        invoke(cmd, args) {
          const fn = commands[cmd];
          if (!fn) return Promise.reject(`[mock] unknown command ${cmd}`);
          return Promise.resolve().then(() => fn(args || {}));
        },
      },
      event: {
        async listen(name, cb) {
          (listeners[name] = listeners[name] || []).push(cb);
          return () => { listeners[name] = listeners[name].filter((x) => x !== cb); };
        },
      },
      dialog: { async open() { await sleep(200); return '/Users/you/Movies/ReelGrab'; } },
      opener: {
        async revealItemInDir(p) { console.info('[mock] reveal', p); },
        async openPath(p) { console.info('[mock] open', p); },
        async openUrl(u) { window.open(u, '_blank'); },
      },
    };
    console.info('[ReelGrab] window.__TAURI__ not found: using the browser mock.');
  }

  // ---------------------------------------------------------------------------
  // Start
  // ---------------------------------------------------------------------------
  if (!window.__TAURI__) installMock();
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
