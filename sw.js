// Network first; the cached page is used only when offline. The last 30 balls live in localStorage.
self.addEventListener('install', e => e.waitUntil(caches.open('v1').then(c => c.addAll(['/', '/manifest.json', '/icon.svg']))));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).pathname.startsWith('/api/')) return;
  e.respondWith(fetch(e.request).catch(() => caches.match(e.request)));
});
