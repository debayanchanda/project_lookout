/* Lookout offline cache service worker (caches MediaPipe WASM/model + demo clips) */
const CACHE_NAME = 'lookout-assets-v1';
const PRECACHE_URLS = [
  '/mediapipe/pose_landmarker_lite.task',
];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.allSettled(PRECACHE_URLS.map((url) => cache.add(url))),
    ),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)),
      ),
    ).then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  const isCacheableAsset =
    url.origin === self.location.origin &&
    (url.pathname.startsWith('/mediapipe/') || url.pathname.startsWith('/demos/'));

  if (!isCacheableAsset) return;

  event.respondWith(
    caches.open(CACHE_NAME).then(async (cache) => {
      const cached = await cache.match(request);
      if (cached) return cached;
      try {
        const res = await fetch(request);
        if (res.ok && res.status === 200) {
          cache.put(request, res.clone());
        }
        return res;
      } catch {
        return cached || Response.error();
      }
    }),
  );
});
