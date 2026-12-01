// Runa's service worker: the app works offline with what it last saw.
// Network first for everything (so updates show at once), the cache only when the network fails.
// API calls that change something are never cached.
const CACHE = 'runa-v8';
const SHELL = ['/app/', '/app/app.css', '/app/app.js', '/app/i18n.js', '/app/views/today.js', '/app/views/learn.js', '/app/views/plan.js', '/app/chat.js', '/app/charts.js', '/app/water.js', '/app/crop.js', '/app/views/health.js', '/app/views/money.js', '/app/views/chat.js', '/app/views/runa.js', '/app/views/settings.js', '/app/manifest.webmanifest', '/app/icons/icon-192.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin || !url.pathname.startsWith('/app/')) return;
  if (url.pathname === '/app/login') return; // one-time sign-in links: never cached
  e.respondWith(
    fetch(req, { cache: 'no-cache' })
      .then((res) => {
        if (res.ok && res.type === 'basic') {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req.mode === 'navigate' ? '/app/' : req, copy));
        }
        return res;
      })
      .catch(async () => (await caches.match(req.mode === 'navigate' ? '/app/' : req)) ?? Response.error()),
  );
});
