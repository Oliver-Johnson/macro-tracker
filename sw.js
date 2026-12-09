const CACHE_NAME = 'macro-tracker-2026-12-04.4';
const APP_VERSION = '2026-12-04.4';
// Web fonts live in their own cache so an app update (new CACHE_NAME) does not throw them away
const FONT_CACHE = 'macro-tracker-fonts-1';
// Paths are relative to this file, so the app also works from a sub-folder (BASE is "/" on
// macroslog.co.uk and the beta site, "/<folder>/" elsewhere).
const BASE = new URL('./', self.location.href).pathname;
const APP_KEY = self.location.origin + BASE;
// "./" and "./index.html" are the same page: it is downloaded and stored once, under "./"
const STATIC_ASSETS = [
  './',
  './manifest.json'
];
// Home-screen icons are stored too, but one that fails to download never stops the install
const ICONS = ['./icon-192.png', './icon-512.png', './icon-maskable-512.png', './apple-touch-icon.png'];

// The libraries in vendor/ (barcode and label readers) are not downloaded at install. Each is
// kept, once fetched, in its own cache named after its folder (which carries its version), so an
// app update does not throw them away. List every current folder here.
const LIBRARIES = ['zxing-0.23.0', 'tesseract-5.1.1'];
const LIB_CACHE_PREFIX = 'macro-tracker-lib-';
const KEEP_CACHES = [CACHE_NAME, FONT_CACHE, ...LIBRARIES.map(l => LIB_CACHE_PREFIX + l)];

// How long opening the app waits for the network before using the stored copy
const APP_OPEN_WAIT_MS = 2500;

// Versions before December 2026 reload their pages when a new worker installs, and again when
// it takes over. Taking over at once from one of them makes those two reloads cut each other off,
// which can freeze the open app. So this worker waits while one of them is in charge, and takes
// over when the app's page asks (the page that reload brings up is this version's, which never
// reloads by itself). A version from December 2026 on leaves this entry in its app cache.
const MARKER = new URL('./__update-on-request', self.location.href).href;

// True when no page of a version from before December 2026 can be open. Every other app cache
// must have the entry: a worker of this version can be left waiting behind an older one, and its
// cache alone does not make it safe. Library caches (kept across versions) never have it and are
// not counted, nor is the font cache.
function safeToTakeOverNow() {
  if (!self.registration.active) return Promise.resolve(true); // first install: nothing to replace
  return caches.keys().then(keys => Promise.all(keys
    .filter(k => k !== CACHE_NAME && k !== FONT_CACHE && k.startsWith('macro-tracker-') && !k.startsWith(LIB_CACHE_PREFIX))
    .map(k => caches.open(k).then(c => c.match(MARKER)))))
    .then(hits => hits.length > 0 && hits.every(Boolean));
}

self.addEventListener('install', e => {
  e.waitUntil(
    // "reload": never store a stale copy from the browser's own cache as the new version
    caches.open(CACHE_NAME).then(cache => cache.addAll(STATIC_ASSETS.map(u => new Request(u, { cache: 'reload' })))
      .then(() => cache.put(MARKER, new Response(APP_VERSION)))
      .then(() => Promise.all(ICONS.map(u => cache.add(new Request(u, { cache: 'reload' })).catch(() => {})))))
      // activate immediately; open pages offer "Tap to update" instead of reloading
      .then(() => safeToTakeOverNow().catch(() => true))
      .then(now => { if (now) return self.skipWaiting(); })
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys =>
      // Old app caches and old library caches only (the font cache is kept)
      Promise.all(keys.filter(k => k.startsWith('macro-tracker-') && !KEEP_CACHES.includes(k)).map(k => caches.delete(k)))
    ).then(() => self.clients.claim()) // take control of all open pages
  );
});

// The cache for a same-origin vendor/<library>/... path, or null
function libCacheFor(url) {
  if (url.origin !== self.location.origin || !url.pathname.startsWith(BASE)) return null;
  const m = url.pathname.slice(BASE.length).match(/^vendor\/([^/]+)\//);
  return m && LIBRARIES.includes(m[1]) ? LIB_CACHE_PREFIX + m[1] : null;
}

// Fetches the request and stores a copy only if it is a success. The write is tied to the event,
// so the worker is not stopped before it is finished.
function fetchAndStore(e, cacheName, key) {
  const net = fetch(e.request);
  e.waitUntil(net.then(res => {
    if (!res.ok) return;
    const copy = res.clone();
    return caches.open(cacheName).then(cache => cache.put(key || e.request, copy));
  }).catch(() => {}));
  return net;
}

// The app's page: the network gets APP_OPEN_WAIT_MS, then the stored copy is used (a weak signal
// must not leave a blank screen). A late answer is still stored for next time. An error page is
// never stored, and the stored copy is used instead of it.
function appPage(e, url) {
  const key = APP_KEY; // the same page for "./" and "./index.html", whatever is after the "?"
  const stored = () => caches.match(key);
  const net = fetchAndStore(e, CACHE_NAME, key);
  const fresh = net.then(res => res.ok ? res : stored().then(r => r || res), () => stored().then(r => r || Response.error()));
  const timer = new Promise(r => setTimeout(r, APP_OPEN_WAIT_MS)).then(stored).then(r => r || fresh);
  return Promise.race([fresh, timer]);
}

self.addEventListener('message', e => {
  const d = e.data || {};
  // A page of this version or later asks a waiting worker to take over (see MARKER)
  if (d.type === 'take-over') self.skipWaiting();
  // A page asks which version is in charge, to offer "Tap to update" when it is older
  if (d.type === 'version' && e.source) e.source.postMessage({ type: 'version', version: APP_VERSION });
  // A page asks for a library to be kept for offline use (only files in vendor/)
  if (d.type === 'cache-library' && typeof d.url === 'string') {
    const url = new URL(d.url, self.location.href);
    const lib = libCacheFor(url);
    if (!lib) return;
    e.waitUntil(caches.open(lib).then(cache => cache.match(url.href).then(hit => hit || fetch(url.href).then(res => {
      if (res.ok) return cache.put(url.href, res);
    }))).catch(() => {}));
  }
});

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return; // nothing else is ever stored
  const url = new URL(e.request.url);

  // Never intercept docs pages — let them load fresh from the network
  if (url.pathname.startsWith(BASE + 'docs/')) {
    return;
  }

  // Network-first for Open Food Facts API and USDA
  if (url.hostname.includes('api.nal.usda.gov') || url.hostname.includes('openfoodfacts.org')) { // OFF: en., uk., world., etc.
    e.respondWith(fetchAndStore(e, CACHE_NAME).catch(() => caches.match(e.request)));
    return;
  }

  // Libraries in vendor/: cache-first, stored on first use in their own cache
  const lib = libCacheFor(url);
  if (lib) {
    e.respondWith(
      caches.open(lib).then(cache => cache.match(e.request)).then(hit => hit || fetchAndStore(e, lib))
    );
    return;
  }

  const sameOrigin = url.origin === self.location.origin;

  // Network-first (with a time limit) for the main HTML so updates are always picked up
  if (sameOrigin && (url.pathname === BASE || url.pathname === BASE + 'index.html')) {
    // "Check for update" in Settings asks for a fresh copy with no-store: that goes straight out
    if (e.request.cache === 'no-store') return;
    e.respondWith(appPage(e, url));
    return;
  }

  // Self-hosted fonts: cache-first, stored only when the response is good, so a style
  // that was used online still looks the same offline. Nothing is stored at install.
  if (url.origin === self.location.origin && url.pathname.startsWith(BASE + 'fonts/') && url.pathname.endsWith('.woff2')) {
    e.respondWith(
      caches.open(FONT_CACHE).then(cache =>
        cache.match(e.request).then(cached => {
          if (cached) return cached;
          return fetch(e.request).then(res => {
            if (res.status === 200) cache.put(e.request, res.clone());
            return res;
          });
        })
      )
    );
    return;
  }

  // Any other page of the app that cannot be reached (offline) opens the stored app
  if (sameOrigin && e.request.mode === 'navigate') {
    e.respondWith(fetch(e.request).catch(() => caches.match(APP_KEY).then(r => r || Response.error())));
    return;
  }

  // Cache-first for everything else (icons, manifest)
  e.respondWith(
    caches.match(e.request).then(cached => cached || fetch(e.request))
  );
});
