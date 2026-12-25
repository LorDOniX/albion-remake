// Albion Web Port — lightweight Network-first Service Worker for installable PWA & offline app shell.
// BUILD_ID is stamped by vite.config.ts on every build so updated deploys immediately replace old caches.
const CACHE = 'albion-shell-__ALBION_BUILD_ID__';

self.addEventListener('install', event => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE).then(cache =>
      Promise.all(['./', './index.html', './manifest.webmanifest', './icon.svg'].map(url =>
        fetch(url, { cache: 'no-cache' })
          .then(res => (res.ok ? cache.put(url, res) : undefined))
          .catch(() => {}),
      )),
    ),
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET' || !req.url.startsWith(self.location.origin)) return;
  const url = new URL(req.url);
  // Never intercept update metadata or the service worker itself.
  if (url.pathname.endsWith('/version.json') || url.pathname.endsWith('/sw.js')) return;
  const isHtml = req.mode === 'navigate' || url.pathname.endsWith('/') || url.pathname.endsWith('.html');
  const fetchPromise = isHtml
    ? fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' })
    : fetch(req);
  event.respondWith(
    fetchPromise.then(res => {
      if (res.ok && res.type === 'basic' && !url.searchParams.has('_v')) {
        const copy = res.clone();
        caches.open(CACHE).then(cache => cache.put(req, copy)).catch(() => {});
      }
      return res;
    }).catch(() => caches.match(req)),
  );
});
