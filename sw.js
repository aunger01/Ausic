/* Ausic Player · 离线缓存（仅同源静态资源，不缓存第三方音源 API 与音频流） */
const CACHE = 'ausic-v90';
const SHELL = [
  '/',
  '/index.html',
  '/pad/index.html',
  '/manifest.json',
  '/apple-touch-icon.png',
  '/icon-192.png',
  '/app-logo.png?v=20261231-90',
  '/icon-512.png',
  '/style.css?v=20261231-90',
  '/style-classic.css?v=20261231-90',
  '/layout-carpad.css?v=20261231-90',
  '/js/store.js?v=20261231-90',
  '/js/providers.js?v=20261231-90',
  '/js/lx.js?v=20261231-90',
  '/js/radio.js?v=20261231-90',
  '/js/desktop.js?v=20261231-90',
  '/js/app.js?v=20261231-90',
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (req.mode === 'navigate') {
    e.respondWith(caches.match(req).then((hit) => hit || fetch(req).catch(() => caches.match('/index.html'))));
    return;
  }
  e.respondWith(
    caches.match(req).then((hit) => hit || fetch(req).then((res) => {
      if (res.ok) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(req, copy));
      }
      return res;
    }))
  );
});
