const CACHE_NAME = 'macro-tracker-2026-10-08.1';
const APP_VERSION = '2026-10-08.1';
// Web fonts live in their own cache so an app update (new CACHE_NAME) does not throw them away
const FONT_CACHE = 'macro-tracker-fonts-1';
const STATIC_ASSETS = [
  '/',
  '/index.html',
  '/manifest.json',
  '/icon-192.svg',
  '/icon-512.svg'
];

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE_NAME).then(cache => cache.addAll(STATIC_ASSETS))
  );
  self.skipWaiting(); // activate immediately, don't wait for tabs to close
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE_NAME && k !== FONT_CACHE).map(k => caches.delete(k)))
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

  // Self-hosted fonts: cache-first, stored only when the response is good, so a style
  // that was used online still looks the same offline. Nothing is stored at install.
  if (url.origin === self.location.origin && url.pathname.startsWith('/fonts/') && url.pathname.endsWith('.woff2')) {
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

  // Network-first for the main HTML so updates are always picked up
  if (url.pathname === '/' || url.pathname.endsWith('/index.html')) {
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
