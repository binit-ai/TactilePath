const SHELL_CACHE = 'tactilepath-shell-v1';
const DATA_CACHE = 'tactilepath-data-v1';

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) => cache.addAll(['/', '/index.html', '/manifest.webmanifest']))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);

  // Stale-while-revalidate for vector tiles and hazard snapshots.
  if (
    url.pathname.startsWith('/tiles/') ||
    url.pathname === '/hazards' ||
    url.pathname.startsWith('/api/tiles/') ||
    url.pathname === '/api/hazards'
  ) {
    event.respondWith(
      caches.open(DATA_CACHE).then(async (cache) => {
        const cached = await cache.match(event.request);
        const fresh = fetch(event.request)
          .then((res) => {
            if (res.ok) cache.put(event.request, res.clone());
            return res;
          })
          .catch(() => cached);
        return cached || fresh;
      })
    );
    return;
  }

  // Do not cache dynamic API responses in the app shell cache.
  if (url.pathname.startsWith('/api/')) return;

  // Network-first with offline shell fallback for same-origin assets.
  if (url.origin === self.location.origin) {
    event.respondWith(
      fetch(event.request)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(SHELL_CACHE).then((c) => c.put(event.request, copy));
          }
          return res;
        })
        .catch(() => caches.match(event.request).then((m) => m || caches.match('/index.html')))
    );
  }
});

// Background Sync fallback for Chromium; browsers without SyncManager rely on window 'online' events.
self.addEventListener('sync', (event) => {
  if (event.tag === 'sync-reports') {
    event.waitUntil(
      self.clients.matchAll({ includeUncontrolled: true }).then((clients) => {
        for (const client of clients) client.postMessage({ type: 'SYNC_OUTBOX' });
      })
    );
  }
});
