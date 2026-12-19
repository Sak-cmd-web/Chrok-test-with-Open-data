/* Chrok — service worker
   Offline shell for the Phnom Penh 3D rain-route app. Vite fingerprints its
   bundles, so the shell cannot be listed by name ahead of time: the pages and
   bundles are cached as they are visited, network first so an update is never
   hidden behind an old copy. OpenFreeMap styles, glyphs, sprites and vector
   tiles are runtime cached, so a map you have already viewed still paints
   when the network drops. */

const VERSION = 'v108';
const CACHE = `chrok-${VERSION}`;

/* Minimal shell cached at install. These MUST cache or the install is rejected. */
const PRECACHE = ['./', './index.html', './icon.svg', './manifest.webmanifest'];

/* Map styles and Khmer fonts are optional: a transient failure must not block the install. */
const OPTIONAL = [
  'https://tiles.openfreemap.org/styles/liberty',
  'https://tiles.openfreemap.org/styles/dark',
  './fonts/NotoSansKhmer-Regular.ttf',
  './fonts/NotoSansKhmer-Bold.ttf',
];

/* Only OpenFreeMap is handled at runtime. Google Fonts and anything else are
   left to the browser so unrelated responses never land in our cache. */
const isOpenFreeMap = (url) =>
  url.hostname === 'tiles.openfreemap.org' ||
  url.hostname.endsWith('.tiles.openfreemap.org');

/* OpenFreeMap mixes immutable assets (versioned vector tiles, glyphs, Natural
   Earth rasters) with files it edits in place (style JSON, sprites, TileJSON).
   The immutable ones are cache-first; the rest is stale-while-revalidate. */
const isImmutableMapAsset = (url) =>
  url.pathname.startsWith('/planet/') ||
  url.pathname.startsWith('/fonts/') ||
  url.pathname.startsWith('/natural_earth/');

/* install — pre-cache the shell, then activate immediately instead of waiting
   for every old tab to close. Every shell asset is mandatory: if any of them
   fails to cache the install is rejected, so the previously working worker
   (and its complete cache) stays in control. Partially cached shells must
   never replace a good one, or the next offline reload breaks. */
self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      await Promise.all(
        PRECACHE.map((url) => cache.add(new Request(url, { cache: 'reload' }))),
      );
      await Promise.all(
        OPTIONAL.map((url) =>
          cache.add(new Request(url, { cache: 'reload' })).catch(() => null),
        ),
      );
      await self.skipWaiting();
    })(),
  );
});

/* activate — delete caches from previous versions, then control open pages
   so the first navigation after an update is already offline-capable. */
self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key)));
      await self.clients.claim();
    })(),
  );
});

/* A response may enter the cache only if it is a complete 200. Error pages,
   redirects and opaque responses (status 0) are never stored, and range
   requests are skipped because a 206 body is only part of the file. */
const isCacheable = (request, response) =>
  response.status === 200 && !request.headers.has('range');

const putIfCacheable = async (cache, request, response) => {
  if (!isCacheable(request, response)) return;
  try {
    await cache.put(request, response.clone());
  } catch (error) {
    /* quota full or storage read-only — the network response is still usable */
  }
};

/* Cross-origin <script> and <link> tags send no-cors requests, whose replies
   are opaque (status 0) and therefore never cacheable. Re-ask the map hosts
   for a CORS response so a 200 can be stored; if CORS is unavailable, fall
   back to the original request (it still renders, it just is not cached). */
async function fetchMapAsset(request) {
  if (request.mode === 'no-cors') {
    try {
      return await fetch(request.url, { mode: 'cors', credentials: 'omit' });
    } catch (error) {
      /* fall through to the plain request below */
    }
  }
  return fetch(request);
}

/* Versioned libraries and tiles never change under the same URL: serve from
   the cache when present, otherwise fetch and keep a copy. */
async function cacheFirst(request) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;

  const response = await fetchMapAsset(request);
  await putIfCacheable(cache, request, response);
  return response;
}

/* Style JSON, sprites and TileJSON change in place: answer from the cache at
   once and refresh it in the background so the next visit is current. The
   network work starts before the first await so waitUntil can be attached
   synchronously, while the event is still being dispatched. */
function staleWhileRevalidate(request, event) {
  const network = fetchMapAsset(request).then(async (response) => {
    const cache = await caches.open(CACHE);
    await putIfCacheable(cache, request, response);
    return response;
  });

  /* waitUntil keeps the worker alive until the background write lands. */
  event.waitUntil(network.catch(() => null));

  return caches.match(request).then((cached) => cached || network);
}

function isApiPath(pathname) {
  return /^\/(auth|routes|flood|traffic|places|events|health)(\/|$)/.test(pathname);
}

/* Same-origin: network first, so a code change is never hidden behind an old
   cache, with the cache as the offline fallback. A failed navigation falls back
   to the cached app page. */
async function shellResponse(request) {
  const cache = await caches.open(CACHE);
  try {
    const response = await fetch(request);
    await putIfCacheable(cache, request, response);
    return response;
  } catch (error) {
    const cached = await caches.match(request);
    if (cached) return cached;
    if (request.mode === 'navigate') {
      const shell = await caches.match('./index.html', { ignoreSearch: true });
      if (shell) return shell;
    }
    throw error;
  }
}

/* fetch — static local files via shellResponse; OpenFreeMap assets
   via the runtime rules; API and other requests stay with the browser. */
self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  if (url.origin === self.location.origin) {
    if (isApiPath(url.pathname)) return;
    event.respondWith(shellResponse(request));
    return;
  }

  if (!isOpenFreeMap(url)) return;

  if (isImmutableMapAsset(url)) {
    event.respondWith(cacheFirst(request));
    return;
  }

  event.respondWith(staleWhileRevalidate(request, event));
});
