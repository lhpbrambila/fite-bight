// Noctis Dominion — Service Worker (V5)
// Estratégia: assets locais em stale-while-revalidate; CDN do Supabase em cache de runtime;
// chamadas ao supabase.co NUNCA são interceptadas (sempre rede, sem cache de dados de conta).
const CACHE_NAME = 'noctis-dominion-v8';
const ASSETS = [
  './', './index.html', './manifest.json',
  './css/style.css', './css/icons.css',
  './js/utils.js', './js/config.js', './js/icons.js', './js/formulas.js', './js/generators.js',
  './js/systems.js', './js/abyss.js', './js/state.js', './js/combat.js', './js/narrative.js',
  './js/fx.js', './js/nemesis.js', './js/arena.js', './js/hall.js', './js/sync.js', './js/supabase.js', './js/tests.js', './js/ui.js', './js/main.js',
  './icons/icon.svg', './icons/icon-192.png', './icons/icon-512.png', './icons/icon-maskable-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    // Um asset ausente não derruba a instalação inteira.
    await Promise.allSettled(ASSETS.map((url) => cache.add(url)));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.hostname.endsWith('supabase.co')) return;           // API/Auth: sempre rede

  const sameOrigin = url.origin === self.location.origin;
  const isCdn = url.hostname === 'cdn.jsdelivr.net';
  if (!sameOrigin && !isCdn) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(req, { ignoreSearch: sameOrigin });
    const network = fetch(req).then((res) => {
      if (res && (res.ok || res.type === 'opaque')) cache.put(req, res.clone());
      return res;
    }).catch(() => null);

    if (cached) { event.waitUntil(network); return cached; }
    const res = await network;
    if (res) return res;
    if (req.mode === 'navigate') {
      const fallback = await cache.match('./index.html');
      if (fallback) return fallback;
    }
    return new Response('Offline', { status: 503, statusText: 'Offline' });
  })());
});
