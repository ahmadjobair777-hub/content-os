// Content OS service worker. Bump C on every app update (contentos-v3 → v4 …).
const C = 'contentos-v7';
const F = ['./', './index.html', './app.js','./engine.js', './styles.css', './manifest.json', './icon-192.png', './icon-512.png', './privacy.html', './terms.html', './i18n-en.js', './plans.json', './icon-maskable-192.png', './icon-maskable-512.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(C).then(c => c.addAll(F))); self.skipWaiting(); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== C).map(x => caches.delete(x)))).then(() => self.clients.claim())); });
// Network first, so updates arrive at once; cache only for offline.
// Only this site's own files are touched: API calls (with keys/tokens) are never cached.
self.addEventListener('fetch', e => {
  const r = e.request;
  if (r.method !== 'GET' || new URL(r.url).origin !== self.location.origin) return;
  e.respondWith(fetch(r, {cache: 'no-cache'}).then(res => {
    if (res.ok) { const c = res.clone(); caches.open(C).then(x => x.put(r, c)); }
    return res;
  }).catch(() => caches.match(r, {ignoreSearch: true}).then(m => m || caches.match('./index.html'))));
});
