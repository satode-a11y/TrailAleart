const version = 'trail-shell-v8';
const shell = ['/', '/style.css?v=6', '/app.js?v=8', '/manifest.webmanifest', '/trail-icon-192.png', '/trail-icon-512.png', '/rail-stations-2022.json'];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(version).then(cache => cache.addAll(shell)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(
    keys.filter(key => key.startsWith('trail-shell-') && key !== version).map(key => caches.delete(key))
  )).then(() => self.clients.claim()));
});

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin
      || (!shell.includes(url.pathname + url.search) && event.request.mode !== 'navigate')) return;
  event.respondWith(fetch(event.request, {cache: 'no-cache'}).catch(() => caches.open(version).then(cache =>
    cache.match(event.request.mode === 'navigate' ? '/' : url.pathname + url.search)
  )));
});
