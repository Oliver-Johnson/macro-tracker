const CACHE_NAME = 'macro-tracker-2026-12-01.0';
const APP_VERSION = '2026-12-01.0';
const STATIC_ASSETS = [
  '/',
  '/index.html',
  '/manifest.json',
  '/icon-192.svg',
  '/icon-512.svg'
];

// Versions before December 2026 reload their pages when a new worker installs, and again when
// it takes over. Taking over at once from one of them makes those two reloads cut each other off,
// which can freeze the open app. So this worker waits while one of them is in charge, and takes
// over when the app's page asks (the page that reload brings up is this version's). A version
// from December 2026 on leaves this entry in its cache.
const MARKER = new URL('./__update-on-request', self.location.href).href;

// True when no page of a version from before December 2026 can be open. Every other app cache
// must have the entry: a worker of this version can be left waiting behind an older one, and its
// cache alone does not make it safe.
function safeToTakeOverNow() {
  if (!self.registration.active) return Promise.resolve(true); // first install: nothing to replace
  return caches.keys().then(keys => Promise.all(keys
    .filter(k => k !== CACHE_NAME && k.startsWith('macro-tracker-') && !k.startsWith('macro-tracker-lib-'))
    .map(k => caches.open(k).then(c => c.match(MARKER)))))
    .then(hits => hits.length > 0 && hits.every(Boolean));
}

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE_NAME).then(cache => cache.addAll(STATIC_ASSETS).then(() => cache.put(MARKER, new Response(APP_VERSION))))
      .then(() => safeToTakeOverNow().catch(() => true))
      .then(now => { if (now) return self.skipWaiting(); }) // activate immediately, don't wait for tabs to close
  );
});

self.addEventListener('message', e => {
  const d = e.data || {};
  // A page of this version or later asks a waiting worker to take over (see MARKER)
  if (d.type === 'take-over') self.skipWaiting();
  // A page asks which version is in charge, so it reloads only for a newer one
  if (d.type === 'version' && e.source) e.source.postMessage({ type: 'version', version: APP_VERSION });
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)))
    ).then(() => self.clients.claim()) // take control of all open pages
  );
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);

  // Never intercept docs pages — let them load fresh from the network
  if (url.pathname.startsWith('/docs/')) {
    return;
  }

  // Network-first for Open Food Facts API and USDA
  if (url.hostname.includes('api.nal.usda.gov')) {
    e.respondWith(
      fetch(e.request)
        .then(res => {
          const clone = res.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(e.request, clone));
          return res;
        })
        .catch(() => caches.match(e.request))
    );
    return;
  }

  if (url.hostname.includes('openfoodfacts.org')) { // covers en., uk., world., etc.
    e.respondWith(
      fetch(e.request)
        .then(res => {
          const clone = res.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(e.request, clone));
          return res;
        })
        .catch(() => caches.match(e.request))
    );
    return;
  }

  // Cache-first for ZXing CDN
  if (url.hostname === 'unpkg.com') {
    e.respondWith(
      caches.match(e.request).then(cached => {
        if (cached) return cached;
        return fetch(e.request).then(res => {
          const clone = res.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(e.request, clone));
          return res;
        });
      })
    );
    return;
  }

  // Network-first for the main HTML so updates are always picked up
  if (url.pathname.endsWith('/') || url.pathname.endsWith('index.html')) {
    e.respondWith(
      fetch(e.request)
        .then(res => {
          const clone = res.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(e.request, clone));
          return res;
        })
        .catch(() => caches.match(e.request))
    );
    return;
  }

  // Cache-first for everything else (icons, manifest)
  e.respondWith(
    caches.match(e.request).then(cached => cached || fetch(e.request))
  );
});
