// ReelGrab website: detects the visitor's OS and points the download buttons at the right
// installer from the latest GitHub release. Falls back to the releases page if anything fails.
(() => {
  'use strict';

  const REPO = 'ShishirShastry/reelgrab';
  const RELEASES_URL = `https://github.com/${REPO}/releases/latest`;
  const API_LATEST = `https://api.github.com/repos/${REPO}/releases/latest`;
  const API_REPO = `https://api.github.com/repos/${REPO}`;
  const CACHE_KEY = 'reelgrab-release-v1';
  const CACHE_MS = 10 * 60 * 1000;

  // Asset key -> filename suffix, label for the big button, and platform card it belongs to.
  const ASSETS = {
    'mac-arm':        { suffix: '_aarch64.dmg',    label: 'Download for Mac',     detail: 'Apple Silicon', platform: 'mac' },
    'mac-intel':      { suffix: '_x64.dmg',        label: 'Download for Mac',     detail: 'Intel',         platform: 'mac' },
    'win-exe':        { suffix: '_x64-setup.exe',  label: 'Download for Windows', detail: '64-bit installer', platform: 'win' },
    'win-msi':        { suffix: '.msi',            label: 'Download for Windows', detail: 'MSI package',   platform: 'win' },
    'linux-appimage': { suffix: '_amd64.AppImage', label: 'Download for Linux',   detail: 'AppImage',      platform: 'linux' },
    'linux-deb':      { suffix: '_amd64.deb',      label: 'Download for Linux',   detail: '.deb package',  platform: 'linux' },
    'linux-rpm':      { suffix: '.x86_64.rpm',     label: 'Download for Linux',   detail: '.rpm package',  platform: 'linux' },
  };

  const ICONS = {
    mac: '<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><path d="M16.4 12.6c0-2.4 2-3.5 2-3.6-1.1-1.6-2.8-1.8-3.4-1.8-1.4-.1-2.8.9-3.5.9-.7 0-1.8-.8-3-.8-1.6 0-3 .9-3.8 2.3-1.6 2.8-.4 7 1.2 9.3.8 1.1 1.7 2.4 2.9 2.3 1.2 0 1.6-.7 3-.7s1.8.7 3 .7c1.3 0 2.1-1.1 2.8-2.3.9-1.3 1.3-2.6 1.3-2.6s-2.5-1-2.5-3.7zM14.2 5.6c.6-.8 1.1-1.8 1-2.9-.9 0-2.1.6-2.7 1.4-.6.7-1.1 1.8-1 2.8 1 .1 2.1-.5 2.7-1.3z"/></svg>',
    win: '<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><path d="M3 5.4 10.4 4.4v7H3zM11.4 4.2 21 3v8.4h-9.6zM3 12.5h7.4v7.1L3 18.6zM11.4 12.5H21V21l-9.6-1.3z"/></svg>',
    linux: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11m0 0-4.5-4.5M12 15l4.5-4.5M5 20h14"/></svg>',
  };

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

  // ---------- OS detection ----------
  async function detect() {
    const ua = navigator.userAgent || '';
    const uaData = navigator.userAgentData;
    const platform = (uaData && uaData.platform) || navigator.platform || '';

    const isMobile = /Android|iPhone|iPad|iPod/i.test(ua) ||
      (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1); // iPadOS reports as Mac
    if (isMobile) return { os: 'mobile' };

    if (/Win/i.test(platform) || /Windows/.test(ua)) return { os: 'win', key: 'win-exe' };
    if (/Mac/i.test(platform) || /Mac OS X/.test(ua)) return { os: 'mac', key: await macKey(uaData) };
    if (/Linux|X11|CrOS/i.test(platform + ua)) return { os: 'linux', key: 'linux-appimage' };
    return { os: 'unknown' };
  }

  async function macKey(uaData) {
    // Chromium browsers can tell us the CPU architecture directly.
    try {
      if (uaData && uaData.getHighEntropyValues) {
        const v = await uaData.getHighEntropyValues(['architecture']);
        if (v.architecture === 'arm') return 'mac-arm';
        if (v.architecture === 'x86') return 'mac-intel';
      }
    } catch (_) { /* ignore */ }
    // Safari/Firefox: an Intel Mac usually exposes an Intel/AMD GPU through WebGL.
    try {
      const gl = document.createElement('canvas').getContext('webgl');
      const ext = gl && gl.getExtension('WEBGL_debug_renderer_info');
      const r = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : '';
      if (/Intel|AMD|Radeon|NVIDIA/i.test(r)) return 'mac-intel';
    } catch (_) { /* ignore */ }
    return 'mac-arm'; // nearly every Mac sold since 2021
  }

  // ---------- Release lookup ----------
  async function getRelease() {
    try {
      const c = JSON.parse(sessionStorage.getItem(CACHE_KEY) || 'null');
      if (c && Date.now() - c.t < CACHE_MS) return c.data;
    } catch (_) { /* ignore */ }

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 6000);
    try {
      const res = await fetch(API_LATEST, { headers: { Accept: 'application/vnd.github+json' }, signal: ctrl.signal });
      if (!res.ok) return null;
      const json = await res.json();
      const data = {
        tag: json.tag_name || '',
        date: json.published_at || json.created_at || '',
        url: json.html_url || RELEASES_URL,
        assets: (json.assets || []).map((a) => ({ name: a.name, url: a.browser_download_url, size: a.size })),
      };
      try { sessionStorage.setItem(CACHE_KEY, JSON.stringify({ t: Date.now(), data })); } catch (_) { /* ignore */ }
      return data;
    } catch (_) {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  function findAsset(release, key) {
    if (!release) return null;
    const suffix = ASSETS[key].suffix.toLowerCase();
    return release.assets.find((a) => a.name.toLowerCase().endsWith(suffix)) || null;
  }

  const fmtSize = (b) => (b ? `${(b / 1048576).toFixed(b > 104857600 ? 0 : 1)} MB` : '');
  const fmtDate = (iso) => {
    const d = new Date(iso);
    return isNaN(d) ? '' : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  };
  const fmtVersion = (tag) => (tag ? (/^v/i.test(tag) ? tag : `v${tag}`) : '');

  // ---------- Apply ----------
  async function init() {
    const [env, release] = await Promise.all([detect(), getRelease()]);

    // Platform cards: point each link at its real file.
    $$('[data-asset]').forEach((a) => {
      const asset = findAsset(release, a.dataset.asset);
      if (asset) {
        a.href = asset.url;
        a.setAttribute('download', '');
        const size = fmtSize(asset.size);
        const ext = $('.ext', a);
        if (size && ext) {
          const s = document.createElement('span');
          s.className = 'size';
          s.textContent = size;
          ext.before(s);
          const wrap = document.createElement('span');
          wrap.className = 'ext-wrap';
          s.before(wrap);
          wrap.append(s, ext);
        }
      } else if (release) {
        a.href = release.url;
      }
    });

    // Highlight the visitor's platform card.
    if (env.key) {
      const card = $(`[data-platform="${ASSETS[env.key].platform}"]`);
      if (card) card.classList.add('is-current');
    }

    // Big buttons.
    const primaries = $$('[data-primary]');
    const detail = $('[data-primary-detail]');
    const iconSlot = $('[data-os-icon]');
    const alt = $('[data-alt-link]');

    if (env.os === 'mobile' || env.os === 'unknown') {
      primaries.forEach((p) => {
        p.href = '#download';
        $('[data-primary-label]', p).textContent = env.os === 'mobile' ? 'Get it for your computer' : 'Download ReelGrab';
      });
      if (detail) detail.textContent = 'Available for Mac, Windows and Linux';
      if (alt) alt.textContent = 'See all downloads';
    } else {
      const info = ASSETS[env.key];
      const asset = findAsset(release, env.key);
      primaries.forEach((p) => {
        $('[data-primary-label]', p).textContent = info.label;
        p.href = asset ? asset.url : (release ? release.url : RELEASES_URL);
        if (asset) p.setAttribute('download', '');
      });
      if (iconSlot) iconSlot.innerHTML = ICONS[env.os];
      if (detail) {
        const size = asset ? fmtSize(asset.size) : '';
        detail.textContent = ['Free', info.detail, size].filter(Boolean).join(' · ');
      }
      if (alt && env.os === 'mac') {
        // Let Mac visitors switch chip type without scrolling.
        const other = env.key === 'mac-arm' ? 'mac-intel' : 'mac-arm';
        const otherAsset = findAsset(release, other);
        const link = document.createElement('a');
        link.href = otherAsset ? otherAsset.url : '#download';
        link.textContent = other === 'mac-intel' ? 'Intel Mac?' : 'Apple Silicon?';
        const sep = document.createElement('span');
        sep.className = 'cta__sep'; sep.setAttribute('aria-hidden', 'true'); sep.textContent = '·';
        alt.before(link, sep);
      }
    }

    // Version + date.
    if (release && release.tag) {
      const v = fmtVersion(release.tag);
      const d = fmtDate(release.date);
      const text = `Latest: ${v}${d ? ` · released ${d}` : ''}`;
      const rel = $('[data-release]');
      if (rel) {
        rel.innerHTML = '';
        const a = document.createElement('a');
        a.href = release.url; a.textContent = 'release notes';
        rel.append(`${text} · `, a);
        rel.hidden = false;
      }
      const lede = $('[data-release-lede]');
      if (lede) lede.textContent = `Free forever. ${v}${d ? `, released ${d}` : ''}.`;
    }
  }

  async function stars() {
    const el = $('[data-stars]');
    if (!el) return;
    try {
      const res = await fetch(API_REPO, { headers: { Accept: 'application/vnd.github+json' } });
      if (!res.ok) return;
      const n = (await res.json()).stargazers_count;
      if (typeof n === 'number' && n > 0) {
        el.textContent = n >= 1000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k` : String(n);
        el.setAttribute('aria-label', `${n} stars`);
        el.hidden = false;
      }
    } catch (_) { /* ignore */ }
  }

  // Hide logo images that fail to load (keeps the text wordmark clean).
  $$('img').forEach((img) => {
    const miss = () => img.classList.add('is-missing');
    if (img.complete && img.naturalWidth === 0) miss();
    else img.addEventListener('error', miss);
  });

  init();
  stars();
})();
