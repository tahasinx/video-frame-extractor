/* Offline support: always prefer the network, so updates arrive immediately. */
const CACHE = 'frame-camera';
const FILES = [
    './', 'index.html', 'manifest.webmanifest', 'assets/style.css', 'assets/core.js', 'assets/decoder.js',
    'assets/aperture.js', 'assets/script.js', 'assets/fonts/gabarito.woff2', 'assets/icon.svg',
    'assets/icon-192.png', 'assets/icon-512.png',
];

self.addEventListener('install', (e) => {
    e.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
    if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
    e.respondWith((async () => {
        const cache = await caches.open(CACHE);
        try {
            const fresh = await fetch(e.request);
            if (fresh.ok) await cache.put(e.request, fresh.clone());
            return fresh;
        } catch {
            return (await cache.match(e.request, { ignoreSearch: true })) || Response.error();
        }
    })());
});
