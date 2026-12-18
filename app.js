'use strict';
/* Stash — downloader, file manager, player and small media tools. Runs entirely on the device. */

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const sleep = ms => new Promise(r => setTimeout(r, ms));

const bd = s => '<bdi>' + s + '</bdi>';
function fmtBytes(n) {
  if (n == null) return '—';
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0, v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return (v >= 10 || i === 0 ? Math.round(v) : v.toFixed(1)) + ' ' + u[i];
}
function fmtTime(s) {
  if (!isFinite(s) || s < 0) s = 0;
  const m = Math.floor(s / 60), sec = Math.floor(s % 60);
  return m + ':' + String(sec).padStart(2, '0');
}
function fmtDate(ts) {
  const d = new Date(ts);
  return d.toLocaleDateString(undefined, { day: '2-digit', month: 'short' }) + ' ' +
         d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}
function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { t.hidden = true; }, ms);
}
function safeName(s) {
  return (s || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').slice(0, 120).trim();
}
function nameFromUrl(u) {
  try {
    const p = new URL(u).pathname.split('/').filter(Boolean).pop() || 'download';
    return safeName(decodeURIComponent(p));
  } catch { return 'download'; }
}
function guessExt(name, type) {
  const m = /\.([a-z0-9]{1,5})$/i.exec(name || '');
  if (m) return m[1].toLowerCase();
  const t = (type || '').split('/')[1];
  return (t || '').split(';')[0].toLowerCase();
}

/* ---------------- IndexedDB ---------------- */
const DB = (() => {
  let p;
  function open() {
    if (p) return p;
    p = new Promise((res, rej) => {
      const rq = indexedDB.open('stash', 2);
      rq.onupgradeneeded = () => {
        const db = rq.result;
        if (!db.objectStoreNames.contains('files')) db.createObjectStore('files', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('chunks')) db.createObjectStore('chunks', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('jobs')) db.createObjectStore('jobs', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv', { keyPath: 'k' });
      };
      rq.onsuccess = () => res(rq.result);
      rq.onerror = () => rej(rq.error);
    });
    return p;
  }
  async function tx(store, mode, fn) {
    const db = await open();
    return new Promise((res, rej) => {
      const t = db.transaction(store, mode);
      const s = t.objectStore(store);
      let out;
      try { out = fn(s); } catch (e) { rej(e); return; }
      t.oncomplete = () => res(out && out.result !== undefined ? out.result : out);
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error);
    });
  }
  return {
    get: (store, k) => tx(store, 'readonly', s => s.get(k)),
    put: (store, v) => tx(store, 'readwrite', s => s.put(v)),
    del: (store, k) => tx(store, 'readwrite', s => s.delete(k)),
    all: store => tx(store, 'readonly', s => s.getAll()),
    clear: store => tx(store, 'readwrite', s => s.clear()),
    kvGet: async k => { const r = await tx('kv', 'readonly', s => s.get(k)); return r ? r.v : undefined; },
    kvSet: (k, v) => tx('kv', 'readwrite', s => s.put({ k, v })),
  };
})();

/* ---------------- settings + i18n ---------------- */
const DEFAULTS = { lang: 'ar', theme: 'black', pinHash: null, pinSalt: null, bio: null, bioOn: true };
let S = Object.assign({}, DEFAULTS);
async function loadSettings() {
  const saved = await DB.kvGet('settings');
  if (saved) S = Object.assign({}, DEFAULTS, saved);
}
async function saveSettings() { await DB.kvSet('settings', S); }

const STR = {
  app_name: { ar: 'Stash', en: 'Stash' },
  lock_title: { ar: 'مقفول', en: 'Locked' },
  lock_enter_pin: { ar: 'اكتب الرقم السري', en: 'Enter your PIN' },
  lock_set_pin: { ar: 'اختار رقم سري (4 أرقام أو أكتر)', en: 'Choose a PIN (4+ digits)' },
  lock_repeat_pin: { ar: 'اكتب الرقم تاني', en: 'Repeat the PIN' },
  lock_wrong: { ar: 'الرقم غلط', en: 'Wrong PIN' },
  lock_mismatch: { ar: 'الرقمين مش زي بعض', en: 'PINs do not match' },
  lock_use_finger: { ar: 'افتح بالبصمة', en: 'Unlock with fingerprint' },
  lock_finger_hint: { ar: 'البصمة متاحة على الجهاز ده', en: 'Fingerprint is available on this device' },
  lock_no_finger: { ar: 'البصمة مش متاحة هنا — الرقم السري شغال', en: 'Fingerprint is not available here — the PIN works' },
  lock_bio_fail: { ar: 'البصمة مانجحتش، جرّب الرقم', en: 'Fingerprint failed, use the PIN' },
  install: { ar: 'تثبيت', en: 'Install' },
  dl_url: { ar: 'الرابط', en: 'Link' },
  dl_name: { ar: 'اسم الملف (اختياري)', en: 'File name (optional)' },
  dl_folder: { ar: 'مجلد', en: 'Folder' },
  dl_parallel: { ar: 'تحميل على أجزاء بالتوازي (لو السيرفر بيسمح)', en: 'Parallel range download (when the server allows)' },
  dl_start: { ar: 'نزّل', en: 'Download' },
  dl_cors_hint: { ar: 'لو السيرفر مش بيسمح للمتصفح يقرأ الملف، هنعرضلك تحميل عادي من المتصفح نفسه.', en: 'If the server does not allow the browser to read the file, we offer a plain browser download instead.' },
  dl_active: { ar: 'جاري التحميل', en: 'Downloads' },
  dl_empty: { ar: 'مفيش تحميلات لسه.', en: 'No downloads yet.' },
  dl_queued: { ar: 'في الانتظار', en: 'Queued' },
  dl_probing: { ar: 'بيسأل السيرفر…', en: 'Checking the server…' },
  dl_running: { ar: 'بينزّل', en: 'Downloading' },
  dl_done: { ar: 'خلص', en: 'Done' },
  dl_failed: { ar: 'فشل', en: 'Failed' },
  dl_cancel: { ar: 'إلغاء', en: 'Cancel' },
  dl_resume: { ar: 'كمّل', en: 'Resume' },
  dl_retry: { ar: 'جرّب تاني', en: 'Retry' },
  dl_browser: { ar: 'تحميل من المتصفح', en: 'Browser download' },
  dl_parts: { ar: 'أجزاء', en: 'parts' },
  dl_joined: { ar: 'جاهزة', en: 'done' },
  files_word: { ar: 'ملف', en: 'files' },
  dl_no_range: { ar: 'السيرفر مش بيدعم الأجزاء — تحميل عادي', en: 'Server does not support ranges — single stream' },
  dl_blocked: { ar: 'السيرفر مش سامح للمتصفح يقرأ الملف (CORS). التحميل العادي من المتصفح هو الحل.', en: 'This server blocks in-app reading (CORS). Use the plain browser download.' },
  dl_saved: { ar: 'اتحفظ في الملفات', en: 'Saved to Files' },
  open: { ar: 'افتح', en: 'Open' },
  delete: { ar: 'امسح', en: 'Delete' },
  files_search: { ar: 'دوّر على ملف…', en: 'Search files…' },
  sort_date: { ar: 'الأحدث', en: 'Newest' },
  sort_size: { ar: 'الأكبر', en: 'Largest' },
  sort_name: { ar: 'الاسم', en: 'Name' },
  files_empty: { ar: 'مفيش ملفات.', en: 'No files.' },
  files_all: { ar: 'الكل', en: 'All' },
  files_video: { ar: 'فيديو', en: 'Video' },
  files_audio: { ar: 'صوت', en: 'Audio' },
  files_image: { ar: 'صور', en: 'Images' },
  files_doc: { ar: 'مستندات', en: 'Docs' },
  files_other: { ar: 'تاني', en: 'Other' },
  deleted: { ar: 'اتمسح', en: 'Deleted' },
  tool_audio: { ar: 'فيديو ← صوت', en: 'Video → audio' },
  tool_audio_hint: { ar: 'ياخد الصوت من الفيديو ويحفظه WAV (من غير ضغط) جوه التطبيق.', en: 'Takes the audio track out of a video and saves it as uncompressed WAV inside the app.' },
  run: { ar: 'شغّل', en: 'Run' },
  tool_ring: { ar: 'قص نغمة رنين', en: 'Ringtone trimmer' },
  tool_ring_hint: { ar: 'اسحب بداية ونهاية المقطع من الموجة، واسمع قبل ما تحفظ.', en: 'Drag the start and end on the waveform, listen, then save.' },
  ring_start: { ar: 'البداية', en: 'Start' },
  ring_end: { ar: 'النهاية', en: 'End' },
  ring_len: { ar: 'المدة', en: 'Length' },
  play: { ar: 'اسمع', en: 'Preview' },
  ring_save: { ar: 'احفظ النغمة', en: 'Save ringtone' },
  tool_mp4: { ar: 'فيديو ← MP4', en: 'Video → MP4' },
  tool_mp4_hint: { ar: 'بيسجّل الفيديو تاني بصيغة MP4 جوه التطبيق. بياخد وقت الفيديو نفسه، ومحتاج متصفح بيدعم التسجيل MP4.', en: 'Re-records the video as MP4 inside the app. It takes as long as the video, and needs a browser that can record MP4.' },
  mp4_unsupported: { ar: 'المتصفح ده مش بيعرف يكتب MP4 من غير سيرفر', en: 'This browser cannot write MP4 without a server' },
  mp4_toolong: { ar: 'الفيديو أطول من 10 دقايق — التسجيل هياخد وقت طويل', en: 'The video is longer than 10 minutes; recording would take too long' },
  tool_mp4_heavy: { ar: 'التسجيل بيتم في الوقت الحقيقي: فيديو 5 دقايق ياخد 5 دقايق، وخلّي الشاشة مفتوحة.', en: 'Recording runs in real time: a 5-minute video takes 5 minutes. Keep the screen on.' },
  tool_limits: { ar: 'حدود واضحة', en: 'Clear limits' },
  limits_body: { ar: 'مفيش تحميل من يوتيوب أو تيك توك أو إنستجرام أو فيسبوك. دي محتاجة سيرفر، والتطبيق ده بيشتغل على تليفونك بس.', en: 'No downloading from YouTube, TikTok, Instagram or Facebook. That needs a server, and this app runs only on your phone.' },
  go: { ar: 'افتح', en: 'Open' },
  br_outside: { ar: 'افتح برّه التطبيق', en: 'Open outside the app' },
  br_close: { ar: 'اقفل', en: 'Close' },
  br_hint: { ar: 'مواقع كتير (زي يوتيوب وجوجل وفيسبوك) بترفض تفتح جوه تطبيق تاني. لو الشاشة فضلت فاضية، استخدم «افتح برّه».', en: 'Many sites (YouTube, Google, Facebook) refuse to load inside another app. If the pane stays blank, use Open outside.' },
  set_lang: { ar: 'اللغة', en: 'Language' },
  set_theme: { ar: 'الثيم', en: 'Theme' },
  set_security: { ar: 'القفل', en: 'Lock' },
  set_change_pin: { ar: 'تغيير الرقم السري', en: 'Change PIN' },
  set_finger: { ar: 'البصمة', en: 'Fingerprint' },
  set_data: { ar: 'البيانات', en: 'Data' },
  set_clear: { ar: 'امسح كل الملفات', en: 'Delete all files' },
  set_about: { ar: 'عن التطبيق', en: 'About' },
  about_body: { ar: 'Stash شغال كله على تليفونك. مفيش تحليلات ولا تتبّع ولا سيرفر بيشوف روابطك. التحميل من المواقع اللي بتمنع القراءة من تطبيق تاني بيتم من المتصفح نفسه.', en: 'Stash runs entirely on your phone. No analytics, no trackers, no server that sees your links. Sites that block in-app reading fall back to the phone browser’s own download.' },
  tab_dl: { ar: 'تحميل', en: 'Download' },
  tab_files: { ar: 'ملفات', en: 'Files' },
  tab_tools: { ar: 'أدوات', en: 'Tools' },
  tab_browser: { ar: 'متصفح', en: 'Browser' },
  tab_set: { ar: 'إعدادات', en: 'Settings' },
  theme_black: { ar: 'أسود', en: 'Black' },
  theme_slate: { ar: 'أزرق', en: 'Slate' },
  theme_violet: { ar: 'بنفسجي', en: 'Violet' },
  theme_sand: { ar: 'ذهبي', en: 'Sand' },
  working: { ar: 'بيشتغل…', en: 'Working…' },
  pick_file: { ar: 'اختار ملف الأول', en: 'Pick a file first' },
  need_audio: { ar: 'الملف ده مالوش صوت', en: 'That file has no audio' },
  saved_as: { ar: 'اتحفظ', en: 'Saved' },
  cancel: { ar: 'إلغاء', en: 'Cancel' },
  ok: { ar: 'تم', en: 'OK' },
};
const t = k => (STR[k] && (STR[k][S.lang] || STR[k].en)) || k;

function applyLang() {
  const rtl = S.lang === 'ar';
  document.documentElement.lang = rtl ? 'ar' : 'en';
  document.documentElement.dir = rtl ? 'rtl' : 'ltr';
  $$('[data-i18n]').forEach(n => { const k = n.dataset.i18n; if (STR[k]) n.textContent = t(k); });
  $$('[data-i18n-ph]').forEach(n => { const k = n.dataset.i18nPh; if (STR[k]) n.placeholder = t(k); });
  $$('.seg[data-lang]').forEach(b => b.classList.toggle('on', b.dataset.lang === S.lang));
  const cur = $('.tab[aria-current="page"]');
  if (cur) $('#viewTitle').textContent = t('tab_' + ({ downloads: 'dl', files: 'files', tools: 'tools', browser: 'browser', settings: 'set' }[cur.dataset.view]));
  renderThemes();
}
function applyTheme() { document.documentElement.dataset.theme = S.theme === 'black' ? '' : S.theme; }

/* ---------------- lock: PIN + fingerprint ---------------- */
const b64 = {
  enc: buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''),
  dec: s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0)),
};
async function sha256Hex(str) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}
async function hashPin(pin, salt) { return sha256Hex(salt + ':' + pin); }

const Lock = {
  mode: 'unlock', buf: '', first: '',
  async init() {
    this.pad = $('#pinPad');
    this.dots = $('#pinDots');
    this.msg = $('#lockMsg');
    this.pad.innerHTML = '';
    const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'del', '0', 'ok'];
    for (const k of keys) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'pin-key' + (k === 'del' || k === 'ok' ? ' wide' : '');
      b.textContent = k === 'del' ? '⌫' : k === 'ok' ? '✓' : k;
      b.dataset.k = k;
      b.onclick = () => this.press(k);
      this.pad.appendChild(b);
    }
    const bioOk = await bioAvailable();
    const btn = $('#bioBtn');
    btn.hidden = !(bioOk && S.bio && S.bioOn);
    btn.onclick = () => this.unlockBio();
    $('#lockHint').textContent = bioOk ? t('lock_finger_hint') : t('lock_no_finger');
    if (!S.pinHash) this.start('set');
  },
  start(mode) {
    this.mode = mode; this.buf = ''; this.first = '';
    this.msg.textContent = mode === 'set' ? t('lock_set_pin') : t('lock_enter_pin');
    $('#lock').hidden = false;
    $('#app').hidden = true;
    this.render();
  },
  press(k) {
    if (k === 'del') { this.buf = this.buf.slice(0, -1); this.render(); return; }
    if (k === 'ok') { this.submit(); return; }
    if (this.buf.length >= 12) return;
    this.buf += k; this.render();
  },
  render() {
    this.dots.innerHTML = '';
    const n = Math.max(4, this.buf.length);
    for (let i = 0; i < n; i++) {
      const d = document.createElement('i');
      d.className = 'pin-dot' + (i < this.buf.length ? ' on' : '');
      this.dots.appendChild(d);
    }
  },
  async submit() {
    const pin = this.buf;
    if (pin.length < 4) { this.msg.textContent = t('lock_enter_pin'); return; }
    if (this.mode === 'set') {
      if (!this.first) {
        this.first = pin; this.buf = '';
        this.msg.textContent = t('lock_repeat_pin');
        this.render(); return;
      }
      if (this.first !== pin) {
        this.first = ''; this.buf = '';
        this.msg.textContent = t('lock_mismatch');
        this.render(); return;
      }
      const salt = b64.enc(crypto.getRandomValues(new Uint8Array(16)));
      S.pinSalt = salt; S.pinHash = await hashPin(pin, salt);
      await saveSettings();
      this.buf = '';
      await this.offerBio();
      this.unlockDone();
      return;
    }
    if (this.mode === 'change') {
      const salt = S.pinSalt || b64.enc(crypto.getRandomValues(new Uint8Array(16)));
      S.pinSalt = salt; S.pinHash = await hashPin(pin, salt);
      await saveSettings();
      toast(t('ok'));
      this.buf = ''; this.unlockDone();
      return;
    }
    const h = await hashPin(pin, S.pinSalt || '');
    if (h === S.pinHash) { this.buf = ''; this.unlockDone(); }
    else { this.buf = ''; this.msg.textContent = t('lock_wrong'); this.render(); navigator.vibrate && navigator.vibrate(60); }
  },
  async offerBio() {
    if (!(await bioAvailable())) return;
    const ok = confirm(t('lock_finger_hint') + ' — ' + t('set_finger') + '?');
    if (!ok) return;
    try { await enrollBio(); toast(t('ok')); } catch (e) { toast('WebAuthn: ' + (e.message || e)); }
  },
  async unlockBio() {
    try {
      const ok = await bioUnlock();
      if (ok) this.unlockDone();
      else this.msg.textContent = t('lock_bio_fail');
    } catch (e) { this.msg.textContent = t('lock_bio_fail'); }
  },
  unlockDone() {
    $('#lock').hidden = true;
    $('#app').hidden = false;
    if (window.__afterUnlock) window.__afterUnlock();
  },
  lockNow() { this.start('unlock'); },
};

async function bioAvailable() {
  try {
    if (!window.PublicKeyCredential) return false;
    return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
  } catch { return false; }
}
async function enrollBio() {
  const cred = await navigator.credentials.create({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      rp: { name: 'Stash', id: location.hostname },
      user: { id: crypto.getRandomValues(new Uint8Array(16)), name: 'stash-user', displayName: 'Stash' },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'preferred' },
      timeout: 60000, attestation: 'none',
    },
  });
  if (!cred) throw new Error('no credential');
  S.bio = b64.enc(cred.rawId); S.bioOn = true;
  await saveSettings();
  return true;
}
async function bioUnlock() {
  if (!S.bio) return false;
  const a = await navigator.credentials.get({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      allowCredentials: [{ id: b64.dec(S.bio), type: 'public-key' }],
      userVerification: 'required', timeout: 60000, rpId: location.hostname,
    },
  });
  return !!a;
}

/* ---------------- downloader ---------------- */
window.__stash = { ranges: [], events: [] };
function dbg(type, data) { window.__stash.events.push({ t: Date.now(), type, data }); }

function serialJob(job) {
  const o = {};
  for (const k of Object.keys(job)) { if (k.startsWith('_')) continue; o[k] = job[k]; }
  return o;
}

const DL = {
  live: new Map(),
  async probe(url) {
    const out = { size: null, ranges: false, type: '', name: '' };
    const readName = r => {
      const cd = r.headers.get('content-disposition') || '';
      const m = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(cd);
      return m ? safeName(decodeURIComponent(m[1])) : '';
    };
    try {
      const h = await fetch(url, { method: 'HEAD', mode: 'cors', cache: 'no-store' });
      if (h.ok) {
        const len = h.headers.get('content-length');
        out.size = len ? +len : null;
        out.ranges = /bytes/i.test(h.headers.get('accept-ranges') || '');
        out.type = h.headers.get('content-type') || '';
        out.name = readName(h);
      }
    } catch (e) { dbg('head-fail', String(e)); }
    if (out.size == null || !out.ranges) {
      try {
        const r = await fetch(url, { headers: { Range: 'bytes=0-0' }, mode: 'cors', cache: 'no-store' });
        if (r.status === 206) {
          out.ranges = true;
          const cr = r.headers.get('content-range') || '';
          const m = /bytes\s+\d+-\d+\/(\d+)/i.exec(cr);
          if (m) out.size = +m[1];
          out.type = out.type || r.headers.get('content-type') || '';
          out.name = out.name || readName(r);
        }
        try { await r.body?.cancel(); } catch {}
      } catch (e) { dbg('range-probe-fail', String(e)); }
    }
    return out;
  },

  async add(rawUrl, wantedName, folder, parallel) {
    let url;
    try { url = new URL(rawUrl.trim(), location.href).href; } catch { toast(t('dl_failed')); return; }
    const id = (crypto.randomUUID ? crypto.randomUUID() : 'j' + Date.now() + Math.random());
    const job = {
      id, url, name: wantedName || nameFromUrl(url), folder: safeName(folder || ''),
      total: null, received: 0, status: 'probe', parts: [], parallel: !!parallel,
      type: '', note: '', error: '', startedAt: Date.now(),
    };
    this.live.set(id, job);
    await DB.put('jobs', serialJob(job));
    this.render();
    this.run(job).catch(e => { job.status = 'error'; job.error = String(e && e.message || e); this.render(); });
  },

  async run(job) {
    const p = await this.probe(job.url);
    job.total = p.size; job.type = p.type;
    if (p.name && !job.name) job.name = p.name;
    if (p.name && job.name === nameFromUrl(job.url)) job.name = p.name;
    job.status = 'running';
    job.note = p.ranges ? (job.parallel ? '' : t('dl_no_range')) : t('dl_no_range');
    dbg('probe', { size: p.size, ranges: p.ranges, type: p.type });

    try {
      if (p.ranges && p.size && job.parallel && p.size > 300 * 1024) {
        try { await this.parallel(job, p.size); }
        catch (e) {
          if (String(e.message) === 'RANGE_IGNORED') { job.note = t('dl_no_range'); job.parts = []; await this.single(job); }
          else throw e;
        }
      }
      else await this.single(job);
      await this.finish(job);
    } catch (e) {
      const msg = String(e && e.message || e);
      if (job.canceled) { job.status = 'canceled'; }
      else if (/cors|failed to fetch|networkerror|load failed/i.test(msg)) {
        job.status = 'cors'; job.error = msg;
      } else { job.status = 'error'; job.error = msg; }
      dbg('run-error', msg);
      await DB.put('jobs', serialJob(job));
      this.render();
    }
  },

  async single(job) {
    const ctl = new AbortController();
    job._ctl = ctl;
    const r = await fetch(job.url, { signal: ctl.signal, mode: 'cors', cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    if (!job.total) job.total = +(r.headers.get('content-length') || 0) || null;
    if (!job.type) job.type = r.headers.get('content-type') || '';
    job.parts = [{ i: 0, start: 0, end: job.total || 0, received: 0, done: false }];
    const reader = r.body.getReader();
    const chunks = [];
    let got = 0, last = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value); got += value.length; job.received = got;
      job.parts[0].received = got;
      if (Date.now() - last > 200) { last = Date.now(); this.render(); }
    }
    job.parts[0].done = true;
    const blob = new Blob(chunks, { type: job.type || 'application/octet-stream' });
    job._blob = blob;
    job.total = job.total || blob.size;
    job.received = blob.size;
  },

  async parallel(job, size) {
    const N = size > 8 * 1024 * 1024 ? 4 : 2;
    const chunk = Math.ceil(size / N);
    if (!job.parts.length) {
      job.parts = Array.from({ length: N }, (_, i) => ({ i, start: i * chunk, end: Math.min(size, (i + 1) * chunk) - 1, received: 0, done: false }));
    }
    // pick up already-downloaded chunks from a previous run
    const existing = await DB.all('chunks');
    const have = new Map(existing.filter(c => c.jobId === job.id).map(c => [c.idx, c.blob]));
    for (const part of job.parts) {
      if (have.has(part.i)) { part.done = true; part.received = part.end - part.start + 1; }
      else { part.done = false; part.received = 0; }
    }
    job.received = job.parts.reduce((a, p) => a + (p.done ? p.end - p.start + 1 : 0), 0);
    job._ctl = new AbortController();
    dbg('parallel-start', { parts: N, chunk, have: have.size });

    await Promise.all(job.parts.map(async part => {
      if (part.done) return;
      const header = `bytes=${part.start + part.received}-${part.end}`;
      window.__stash.ranges.push(header);
      dbg('range', header);
      const r = await fetch(job.url, { headers: { Range: header }, signal: job._ctl.signal, mode: 'cors', cache: 'no-store' });
      if (r.status === 200) throw new Error('RANGE_IGNORED');
      if (r.status !== 206) throw new Error('HTTP ' + r.status);
      const reader = r.body.getReader();
      const buf = [];
      let last = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf.push(value);
        part.received += value.length;
        job.received = job.parts.reduce((a, p) => a + p.received, 0);
        if (Date.now() - last > 200) { last = Date.now(); this.render(); }
      }
      await DB.put('chunks', { id: job.id + ':' + part.i, jobId: job.id, idx: part.i, blob: new Blob(buf, { type: job.type }) });
      part.done = true;
      await DB.put('jobs', serialJob(job));
      this.render();
    }));

    const blobs = [];
    for (const part of job.parts) {
      const rec = await DB.get('chunks', job.id + ':' + part.i);
      if (!rec) throw new Error('missing chunk ' + part.i);
      blobs.push(rec.blob);
    }
    job._blob = new Blob(blobs, { type: job.type || 'application/octet-stream' });
    if (job.total && job._blob.size !== job.total) throw new Error('size mismatch: ' + job._blob.size + '/' + job.total);
    job.received = job._blob.size;
    dbg('joined', { size: job._blob.size, parts: job.parts.length });
    for (const part of job.parts) await DB.del('chunks', job.id + ':' + part.i);
  },

  async finish(job) {
    const blob = job._blob;
    if (!blob) throw new Error('no data');
    const name = safeName(job.name) || 'download';
    const rec = {
      id: job.id, name, size: blob.size, type: job.type || blob.type || '',
      folder: job.folder || '', date: Date.now(), blob, lastPos: 0,
    };
    await DB.put('files', rec);
    job.status = 'done'; job.received = blob.size; job.total = blob.size;
    await DB.del('jobs', job.id);
    this.render(); await Files.load();
    toast(t('dl_saved') + ': ' + name);
  },

  cancel(job) {
    job.canceled = true;
    if (job._ctl) job._ctl.abort();
    job.status = 'canceled';
    DB.put('jobs', serialJob(job)); this.render();
  },
  async resume(job) {
    job.canceled = false; job.status = 'running';
    this.render();
    this.run(job).catch(e => { job.status = 'error'; job.error = String(e.message || e); this.render(); });
  },
  browserDownload(job) {
    const a = document.createElement('a');
    a.href = job.url; a.download = job.name || '';
    a.rel = 'noopener'; document.body.appendChild(a); a.click(); a.remove();
    toast(t('dl_browser'));
  },

  render() {
    const list = $('#dlList');
    const jobs = [...this.live.values()].sort((a, b) => b.startedAt - a.startedAt);
    $('#dlEmpty').hidden = jobs.length > 0;
    list.innerHTML = '';
    for (const job of jobs) {
      const pct = job.total ? Math.min(100, (job.received / job.total) * 100) : (job.status === 'done' ? 100 : 0);
      const div = document.createElement('div');
      div.className = 'item';
      const statusTxt = { probe: t('dl_probing'), running: t('dl_running'), done: t('dl_done'), error: t('dl_failed'), canceled: t('dl_cancel'), cors: t('dl_failed') }[job.status] || job.status;
      const partsTxt = job.parts.length > 1 ? `${bd(job.parts.length)} ${t('dl_parts')} · ${bd(job.parts.filter(p => p.done).length)} ${t('dl_joined')}` : '';
      div.innerHTML = `
        <div class="item-head">
          <div>
            <div class="item-name"></div>
            <div class="item-meta">${bd(fmtBytes(job.received))}${job.total ? ' / ' + bd(fmtBytes(job.total)) : ''} · ${statusTxt}${partsTxt ? ' · ' + partsTxt : ''}</div>
          </div>
          <span class="pill ${job.status === 'done' ? 'ok' : job.status === 'error' || job.status === 'cors' ? 'err' : ''}">${Math.round(pct)}%</span>
        </div>
        <div class="bar"><i style="width:${pct}%"></i></div>
        ${job.note && job.status === 'running' ? `<div class="item-meta">${job.note}</div>` : ''}
        ${job.status === 'cors' ? `<div class="item-meta">${t('dl_blocked')}</div>` : ''}
        ${job.error && job.status !== 'cors' ? `<div class="item-meta">${job.error.slice(0, 160)}</div>` : ''}
        <div class="item-actions"></div>`;
      div.querySelector('.item-name').textContent = job.name;
      const acts = div.querySelector('.item-actions');
      const mk = (label, cls, fn) => { const b = document.createElement('button'); b.className = 'btn btn-small ' + (cls || ''); b.textContent = label; b.onclick = fn; acts.appendChild(b); };
      if (job.status === 'running' || job.status === 'probe') mk(t('dl_cancel'), '', () => this.cancel(job));
      if (job.status === 'canceled') mk(t('dl_resume'), 'btn-primary', () => this.resume(job));
      if (job.status === 'error') mk(t('dl_retry'), 'btn-primary', () => this.resume(job));
      if (job.status === 'cors') mk(t('dl_browser'), 'btn-primary', () => this.browserDownload(job));
      if (job.status === 'done') mk(t('open'), 'btn-primary', () => openPlayer(job.id));
      list.appendChild(div);
    }
  },

  async restore() {
    const jobs = await DB.all('jobs');
    for (const j of jobs) {
      if (j.status === 'running' || j.status === 'probe') j.status = 'canceled';
      this.live.set(j.id, j);
    }
    this.render();
  },
};

/* ---------------- file manager ---------------- */
const TYPE_SETS = {
  video: ['mp4', 'webm', 'mkv', 'mov', 'm4v', 'avi', '3gp'],
  audio: ['mp3', 'm4a', 'wav', 'ogg', 'aac', 'flac', 'opus'],
  image: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'bmp', 'svg'],
  doc: ['pdf', 'zip', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'csv', 'json'],
};
function catOf(file) {
  const ext = guessExt(file.name, file.type);
  for (const k of Object.keys(TYPE_SETS)) if (TYPE_SETS[k].includes(ext)) return k;
  return 'other';
}
const Files = {
  all: [], filter: 'all', folder: '', q: '', sort: 'date',
  async load() {
    this.all = await DB.all('files');
    this.all.sort((a, b) => b.date - a.date);
    this.render(); this.renderChips(); updateStorage(); fillToolSelects();
  },
  visible() {
    let out = this.all.filter(f => {
      if (this.filter !== 'all' && catOf(f) !== this.filter) return false;
      if (this.folder && (f.folder || '') !== this.folder) return false;
      if (this.q && !f.name.toLowerCase().includes(this.q.toLowerCase())) return false;
      return true;
    });
    if (this.sort === 'size') out.sort((a, b) => b.size - a.size);
    else if (this.sort === 'name') out.sort((a, b) => a.name.localeCompare(b.name));
    else out.sort((a, b) => b.date - a.date);
    return out;
  },
  renderChips() {
    const chips = $('#typeChips');
    const cats = ['all', 'video', 'audio', 'image', 'doc', 'other'];
    chips.innerHTML = '';
    for (const c of cats) {
      const b = document.createElement('button');
      b.className = 'chip' + (this.filter === c ? ' on' : '');
      b.textContent = t(c === 'all' ? 'files_all' : 'files_' + c);
      b.onclick = () => { this.filter = c; this.renderChips(); this.render(); };
      chips.appendChild(b);
    }
    const folders = [...new Set(this.all.map(f => f.folder).filter(Boolean))];
    const fc = $('#folderChips');
    fc.innerHTML = '';
    if (folders.length) {
      const mk = (label, val) => {
        const b = document.createElement('button');
        b.className = 'chip' + (this.folder === val ? ' on' : '');
        b.textContent = label;
        b.onclick = () => { this.folder = val; this.renderChips(); this.render(); };
        fc.appendChild(b);
      };
      mk(t('files_all'), '');
      folders.forEach(f => mk('📁 ' + f, f));
    }
    const dl = $('#folderList');
    if (dl) dl.innerHTML = folders.map(f => `<option value="${f.replace(/"/g, '')}">`).join('');
  },
  render() {
    const list = $('#fileList');
    const items = this.visible();
    $('#fileEmpty').hidden = items.length > 0;
    list.innerHTML = '';
    for (const f of items) {
      const div = document.createElement('div');
      div.className = 'item';
      div.innerHTML = `<div class="item-head"><div><div class="item-name"></div>
        <div class="item-meta">${bd(fmtBytes(f.size))} · ${bd(fmtDate(f.date))} · ${t('files_' + catOf(f))}${f.folder ? ' · 📁 ' + f.folder : ''}</div></div></div>
        <div class="item-actions"></div>`;
      div.querySelector('.item-name').textContent = f.name;
      const acts = div.querySelector('.item-actions');
      const mk = (label, cls, fn) => { const b = document.createElement('button'); b.className = 'btn btn-small ' + (cls || ''); b.textContent = label; b.onclick = fn; acts.appendChild(b); };
      mk(t('open'), 'btn-primary', () => openPlayer(f.id));
      mk(t('delete'), 'btn-danger', async () => {
        if (!confirm(f.name + ' — ' + t('delete') + '?')) return;
        await DB.del('files', f.id); toast(t('deleted')); this.load();
      });
      list.appendChild(div);
    }
  },
};

async function updateStorage() {
  const files = await DB.all('files');
  const used = files.reduce((a, f) => a + (f.size || 0), 0);
  let quota = '';
  try {
    const est = await navigator.storage.estimate();
    quota = String(est.quota || 0);
  } catch {}
  const txt = `${bd(files.length)} ${t('files_word')} · ${bd(fmtBytes(used))}${quota ? ' / ' + bd(fmtBytes(quota)) : ''}`;
  const a = $('#storageInfo'); if (a) a.innerHTML = txt;
  const b = $('#setStorage'); if (b) b.innerHTML = txt;
}

/* ---------------- player ---------------- */
const ICON_PLAY = '<svg viewBox="0 0 24 24" class="picon"><path d="M8 5l11 7-11 7z"/></svg>';
const ICON_PAUSE = '<svg viewBox="0 0 24 24" class="picon"><path d="M9 5v14M15 5v14"/></svg>';
const Player = { cur: null, url: null, repeat: 0, saveT: 0 };
async function openPlayer(id) {
  const f = await DB.get('files', id);
  if (!f) return;
  Player.cur = f;
  const isVid = catOf(f) === 'video';
  const v = $('#pVideo'), a = $('#pAudio');
  if (Player.url) URL.revokeObjectURL(Player.url);
  Player.url = URL.createObjectURL(f.blob);
  v.hidden = !isVid; a.hidden = isVid;
  const media = isVid ? v : a;
  media.src = Player.url;
  if (!isVid) { v.removeAttribute('src'); }
  $('#pTitle').textContent = f.name;
  $('#player').hidden = false;
  media.playbackRate = 1;
  $('#pSpeed').value = '1';
  const start = f.lastPos || 0;
  media.onloadedmetadata = () => {
    if (start > 0 && start < media.duration - 3) media.currentTime = start;
    $('#pTime').textContent = `${fmtTime(media.currentTime)} / ${fmtTime(media.duration)}`;
  };
  media.ontimeupdate = () => {
    const d = media.duration || 0;
    $('#pSeek').value = d ? Math.round((media.currentTime / d) * 1000) : 0;
    $('#pTime').textContent = `${fmtTime(media.currentTime)} / ${fmtTime(d)}`;
    if (Date.now() - Player.saveT > 1500) { Player.saveT = Date.now(); savePos(media.currentTime); }
  };
  media.onended = () => {
    if (Player.repeat === 1) { media.currentTime = 0; media.play(); }
    else { $('#pPlay').innerHTML = ICON_PLAY; }
  };
  $('#pPlay').innerHTML = ICON_PLAY;
  media.play().catch(() => {});
}
async function savePos(pos) {
  if (!Player.cur) return;
  Player.cur.lastPos = pos;
  await DB.put('files', Player.cur);
}
function closePlayer() {
  const v = $('#pVideo'), a = $('#pAudio');
  const media = v.hidden ? a : v;
  savePos(media.currentTime || 0);
  media.pause();
  $('#player').hidden = true;
}
function wirePlayer() {
  const v = $('#pVideo'), a = $('#pAudio');
  const media = () => (v.hidden ? a : v);
  $('#pBack').onclick = closePlayer;
  $('#pPlay').onclick = () => {
    const m = media();
    if (m.paused) { m.play(); $('#pPlay').innerHTML = ICON_PAUSE; } else { m.pause(); $('#pPlay').innerHTML = ICON_PLAY; }
  };
  $('#pBack10').onclick = () => { const m = media(); m.currentTime = Math.max(0, m.currentTime - 10); };
  $('#pFwd10').onclick = () => { const m = media(); m.currentTime = Math.min(m.duration || 0, m.currentTime + 10); };
  $('#pRepeat').onclick = () => {
    Player.repeat = (Player.repeat + 1) % 2;
    media().loop = Player.repeat === 1;
    $('#pRepeat').style.color = Player.repeat ? 'var(--accent)' : '';
    $('#pRepeat').style.borderColor = Player.repeat ? 'var(--accent)' : '';
  };
  $('#pSpeed').onchange = e => { media().playbackRate = +e.target.value; };
  $('#pSeek').oninput = e => {
    const m = media(); const d = m.duration || 0;
    if (d) m.currentTime = (e.target.value / 1000) * d;
  };
}

/* ---------------- tools ---------------- */
function encodeWav(audioBuf, start, end) {
  const sr = audioBuf.sampleRate;
  const s0 = Math.max(0, Math.floor(start * sr));
  const s1 = Math.min(audioBuf.length, Math.floor(end * sr));
  const n = Math.max(0, s1 - s0);
  const ch = Math.min(2, audioBuf.numberOfChannels);
  const data = new DataView(new ArrayBuffer(44 + n * ch * 2));
  const w = (o, s) => { for (let i = 0; i < s.length; i++) data.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); data.setUint32(4, 36 + n * ch * 2, true); w(8, 'WAVE');
  w(12, 'fmt '); data.setUint32(16, 16, true); data.setUint16(20, 1, true);
  data.setUint16(22, ch, true); data.setUint32(24, sr, true);
  data.setUint32(28, sr * ch * 2, true); data.setUint16(32, ch * 2, true); data.setUint16(34, 16, true);
  w(36, 'data'); data.setUint32(40, n * ch * 2, true);
  const chans = [];
  for (let c = 0; c < ch; c++) chans.push(audioBuf.getChannelData(c));
  let o = 44;
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < ch; c++) {
      let v = chans[c][s0 + i] || 0;
      v = Math.max(-1, Math.min(1, v));
      data.setInt16(o, v < 0 ? v * 0x8000 : v * 0x7fff, true);
      o += 2;
    }
  }
  return new Blob([data], { type: 'audio/wav' });
}

const Tools = {
  audio: null, audioFile: null, ringStart: 0, ringEnd: 0, peaks: null, drag: null,
  async decode(file) {
    const ab = await file.blob.arrayBuffer();
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const buf = await ctx.decodeAudioData(ab.slice(0));
    return buf;
  },
  async runAudio() {
    const id = $('#taSource').value;
    if (!id) return toast(t('pick_file'));
    const f = await DB.get('files', id);
    toast(t('working'));
    try {
      const buf = await this.decode(f);
      const wav = encodeWav(buf, 0, buf.duration);
      const name = f.name.replace(/\.[^.]+$/, '') + '.wav';
      await DB.put('files', { id: 'f' + Date.now(), name, size: wav.size, type: 'audio/wav', folder: f.folder || '', date: Date.now(), blob: wav, lastPos: 0 });
      toast(t('saved_as') + ': ' + name);
      await Files.load();
    } catch (e) { toast(t('need_audio') + ' — ' + (e.message || e)); }
  },
  async loadWave() {
    const id = $('#ringSource').value;
    if (!id) return;
    const f = await DB.get('files', id);
    try {
      const buf = await this.decode(f);
      this.audio = buf; this.audioFile = f;
      this.ringStart = 0; this.ringEnd = Math.min(buf.duration, 30);
      this.drawWave();
      this.updateRingLabels();
      setTimeout(() => this.drawWave(), 120);
    } catch (e) { toast(t('need_audio')); }
  },
  drawWave() {
    const cv = $('#wave');
    const dpr = window.devicePixelRatio || 1;
    const w = cv.clientWidth || 320, h = 120;
    cv.width = w * dpr; cv.height = h * dpr;
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    if (!this.audio) return;
    const data = this.audio.getChannelData(0);
    const step = Math.max(1, Math.floor(data.length / w));
    const peaks = [];
    for (let x = 0; x < w; x++) {
      let max = 0;
      for (let i = 0; i < step; i += 4) {
        const v = Math.abs(data[x * step + i] || 0);
        if (v > max) max = v;
      }
      peaks.push(max);
    }
    const mx = Math.max(0.02, ...peaks);
    for (let i = 0; i < peaks.length; i++) peaks[i] = peaks[i] / mx;
    this.peaks = peaks;
    const dur = this.audio.duration;
    const xs = s => (s / dur) * w;
    g.fillStyle = getComputedStyle(document.body).getPropertyValue('--muted') || '#888';
    peaks.forEach((p, x) => {
      const inside = x >= xs(this.ringStart) && x <= xs(this.ringEnd);
      g.globalAlpha = inside ? 1 : 0.32;
      const hh = Math.max(1, p * h * 0.9);
      g.fillRect(x, (h - hh) / 2, 1, hh);
    });
    g.globalAlpha = 1;
    g.fillStyle = getComputedStyle(document.body).getPropertyValue('--accent') || '#3ddc97';
    for (const s of [this.ringStart, this.ringEnd]) {
      g.fillRect(xs(s) - 1, 0, 2, h);
    }
  },
  updateRingLabels() {
    $('#ringStartVal').textContent = this.ringStart.toFixed(1) + 's';
    $('#ringEndVal').textContent = this.ringEnd.toFixed(1) + 's';
    $('#ringLenVal').textContent = Math.max(0, this.ringEnd - this.ringStart).toFixed(1) + 's';
  },
  wireWave() {
    const cv = $('#wave');
    const posFromEvent = e => {
      const r = cv.getBoundingClientRect();
      const x = (e.touches ? e.touches[0].clientX : e.clientX) - r.left;
      const dur = this.audio ? this.audio.duration : 1;
      return Math.max(0, Math.min(dur, (x / r.width) * dur));
    };
    const pick = p => (Math.abs(p - this.ringStart) <= Math.abs(p - this.ringEnd) ? 'start' : 'end');
    const down = e => {
      if (!this.audio) return;
      e.preventDefault();
      const p = posFromEvent(e);
      this.drag = pick(p);
      if (this.drag === 'start') this.ringStart = Math.min(p, this.ringEnd - 0.2);
      else this.ringEnd = Math.max(p, this.ringStart + 0.2);
      this.drawWave(); this.updateRingLabels();
    };
    const move = e => {
      if (!this.drag) return;
      e.preventDefault();
      const p = posFromEvent(e);
      if (this.drag === 'start') this.ringStart = Math.max(0, Math.min(p, this.ringEnd - 0.2));
      else this.ringEnd = Math.min(this.audio.duration, Math.max(p, this.ringStart + 0.2));
      this.drawWave(); this.updateRingLabels();
    };
    const up = () => { this.drag = null; };
    cv.addEventListener('pointerdown', down);
    cv.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  },
  preview() {
    if (!this.audio) return;
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const src = ctx.createBufferSource();
    src.buffer = this.audio;
    src.connect(ctx.destination);
    src.start(0, this.ringStart, Math.max(0.1, this.ringEnd - this.ringStart));
  },
  async saveRing() {
    if (!this.audio) return toast(t('pick_file'));
    const wav = encodeWav(this.audio, this.ringStart, this.ringEnd);
    const base = (this.audioFile?.name || 'ringtone').replace(/\.[^.]+$/, '');
    const name = base + '-ringtone.wav';
    await DB.put('files', { id: 'f' + Date.now(), name, size: wav.size, type: 'audio/wav', folder: 'Ringtones', date: Date.now(), blob: wav, lastPos: 0 });
    toast(t('saved_as') + ': ' + name);
    await Files.load();
  },

  async runMp4() {
    const id = $('#mp4Source').value;
    if (!id) return toast(t('pick_file'));
    const f = await DB.get('files', id);
    const log = $('#mp4Log');
    log.hidden = false;
    const btn = $('#mp4Run');
    btn.disabled = true;
    const mimes = ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4'];
    const mime = window.MediaRecorder ? mimes.find(m => MediaRecorder.isTypeSupported(m)) : null;
    try {
      if (!mime) throw new Error(t('mp4_unsupported'));
      const url = URL.createObjectURL(f.blob);
      const v = document.createElement('video');
      v.src = url; v.playsInline = true; v.muted = false; v.volume = 0;
      await new Promise((res, rej) => { v.onloadedmetadata = res; v.onerror = () => rej(new Error('cannot decode this file')); });
      if (v.duration > 600) throw new Error(t('mp4_toolong'));
      const stream = v.captureStream ? v.captureStream() : null;
      if (!stream || !stream.getVideoTracks().length) throw new Error(t('mp4_unsupported'));
      const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 2500000 });
      const parts = [];
      rec.ondataavailable = e => { if (e.data && e.data.size) parts.push(e.data); };
      const done = new Promise(res => { rec.onstop = res; });
      rec.start(1000);
      await v.play();
      log.textContent = '0%';
      await new Promise(res => {
        const tick = () => {
          const pct = v.duration ? Math.min(100, Math.round((v.currentTime / v.duration) * 100)) : 0;
          log.textContent = pct + '%';
          if (v.ended || v.paused) return res();
          setTimeout(tick, 500);
        };
        tick();
      });
      rec.stop();
      await done;
      const blob = new Blob(parts, { type: 'video/mp4' });
      URL.revokeObjectURL(url);
      if (!blob.size) throw new Error('empty output');
      const name = f.name.replace(/\.[^.]+$/, '') + '.mp4';
      await DB.put('files', { id: 'f' + Date.now(), name, size: blob.size, type: 'video/mp4', folder: f.folder || '', date: Date.now(), blob, lastPos: 0 });
      log.textContent = 'done: ' + name + ' (' + fmtBytes(blob.size) + ')';
      toast(t('saved_as') + ': ' + name);
      await Files.load();
    } catch (e) {
      log.textContent = 'failed: ' + (e.message || e);
    } finally { btn.disabled = false; }
  },
};

function fillToolSelects() {
  const opts = Files.all.map(f => ({ id: f.id, name: f.name, cat: catOf(f) }));
  const fill = (sel, cats) => {
    if (!sel) return;
    const prev = sel.value;
    sel.innerHTML = '<option value="">—</option>' + opts.filter(o => cats.includes(o.cat))
      .map(o => `<option value="${o.id}">${o.name.replace(/</g, '')}</option>`).join('');
    if (prev) sel.value = prev;
  };
  fill($('#taSource'), ['video', 'audio']);
  fill($('#ringSource'), ['audio', 'video']);
  fill($('#mp4Source'), ['video', 'audio']);
}

/* ---------------- in-app browser ---------------- */
function wireBrowser() {
  $('#brForm').onsubmit = e => {
    e.preventDefault();
    let u = $('#brUrl').value.trim();
    if (!u) return;
    if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
    $('#brFrameWrap').hidden = false;
    $('#brFrame').src = u;
  };
  $('#brOutside').onclick = () => {
    let u = $('#brUrl').value.trim() || $('#brFrame').src;
    if (!u) return;
    if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
    window.open(u, '_blank', 'noopener');
  };
  $('#brClose').onclick = () => {
    $('#brFrame').src = 'about:blank';
    $('#brFrameWrap').hidden = true;
  };
}

/* ---------------- settings ---------------- */
const THEMES = ['black', 'slate', 'violet', 'sand'];
function renderThemes() {
  const row = $('#themeRow');
  if (!row) return;
  row.innerHTML = '';
  for (const th of THEMES) {
    const b = document.createElement('button');
    b.className = 'chip' + (S.theme === th ? ' on' : '');
    b.textContent = t('theme_' + th);
    b.onclick = async () => { S.theme = th; applyTheme(); renderThemes(); await saveSettings(); };
    row.appendChild(b);
  }
}
function wireSettings() {
  $$('.seg[data-lang]').forEach(b => {
    b.onclick = async () => { S.lang = b.dataset.lang; applyLang(); await saveSettings(); Files.renderChips(); Files.render(); DL.render(); refreshBioState(); };
  });
  $('#changePin').onclick = () => { Lock.start('change'); };
  $('#toggleBio').onclick = async () => {
    if (!(await bioAvailable())) return toast(t('lock_no_finger'));
    if (S.bio && S.bioOn) { S.bioOn = false; await saveSettings(); toast(t('ok')); refreshBioState(); return; }
    try { await enrollBio(); toast(t('ok')); } catch (e) { toast(String(e.message || e)); }
    refreshBioState();
  };
  $('#clearAll').onclick = async () => {
    if (!confirm(t('set_clear') + '?')) return;
    await DB.clear('files'); await DB.clear('chunks'); await DB.clear('jobs');
    DL.live.clear(); DL.render(); await Files.load(); toast(t('deleted'));
  };
  $('#lockNowBtn').onclick = () => Lock.lockNow();
}
async function refreshBioState() {
  const ok = await bioAvailable();
  const el2 = $('#bioState');
  if (!el2) return;
  el2.textContent = !ok ? t('lock_no_finger') : (S.bio && S.bioOn ? '✓ ' + t('lock_finger_hint') : t('lock_finger_hint') + ' (off)');
}

/* ---------------- nav + boot ---------------- */
function wireNav() {
  $$('.tab').forEach(b => {
    b.onclick = () => {
      $$('.tab').forEach(x => x.removeAttribute('aria-current'));
      b.setAttribute('aria-current', 'page');
      const v = b.dataset.view;
      $$('.view').forEach(s => { s.hidden = s.id !== 'view-' + v; });
      $('#viewTitle').textContent = t('tab_' + ({ downloads: 'dl', files: 'files', tools: 'tools', browser: 'browser', settings: 'set' }[v]));
      if (v === 'files') { Files.load(); }
      if (v === 'tools') fillToolSelects();
    };
  });
}
function wireDownloadForm() {
  $('#dlForm').onsubmit = e => {
    e.preventDefault();
    const url = $('#dlUrl').value.trim();
    if (!url) return;
    DL.add(url, $('#dlName').value.trim(), $('#dlFolder').value.trim(), $('#dlParallel').checked);
    $('#dlUrl').value = ''; $('#dlName').value = '';
  };
  $('#fileSearch').oninput = e => { Files.q = e.target.value; Files.render(); };
  $('#fileSort').onchange = e => { Files.sort = e.target.value; Files.render(); };
  $('#taRun').onclick = () => Tools.runAudio();
  $('#ringSource').onchange = () => Tools.loadWave();
  $('#ringPlay').onclick = () => Tools.preview();
  $('#ringSave').onclick = () => Tools.saveRing();
  $('#mp4Run').onclick = () => Tools.runMp4();
}

let installEvt = null;
function registerSW() {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register('sw.js').then(r => {
    const line = $('#verLine');
    if (line) line.textContent = 'v1.0.0 · ' + location.host + ' · service worker: ' + (r.active ? 'active' : 'installing');
  }).catch(e => {
    const line = $('#verLine');
    if (line) line.textContent = 'v1.0.0 · service worker failed: ' + e.message;
  });
}

async function boot() {
  await loadSettings();
  applyLang(); applyTheme();
  wireNav(); wirePlayer(); Tools.wireWave(); wireSettings(); wireDownloadForm(); wireBrowser();
  await Lock.init();
  await refreshBioState();
  const ver = $('#verLine'); if (ver) ver.textContent = 'v1.0.0 · ' + location.host;
  window.addEventListener('beforeinstallprompt', e => {
    e.preventDefault(); installEvt = e;
    $('#installBtn').hidden = false;
  });
  $('#installBtn').onclick = async () => {
    if (!installEvt) return toast('—');
    installEvt.prompt();
    await installEvt.userChoice;
    installEvt = null; $('#installBtn').hidden = true;
  };
  window.__afterUnlock = async () => {
    await DL.restore();
    await Files.load();
    await refreshBioState();
  };
  registerSW();
  if (!S.pinHash) Lock.start('set'); else Lock.start('unlock');
  if (S.pinHash && S.bio && S.bioOn) {
    const ok = await bioAvailable();
    if (ok) { try { if (await bioUnlock()) Lock.unlockDone(); } catch {} }
  }
}
window.addEventListener('DOMContentLoaded', boot);
window.addEventListener('resize', () => { if (Tools.audio) Tools.drawWave(); });
