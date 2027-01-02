// Fretwise service worker. The build fills in the two versions and the file list (see vite.config.ts).
const SHELL = 'fretwise-shell-__VERSION__';
const MEDIA = 'fretwise-media-__MEDIA_VERSION__';
const PRECACHE = [/*__PRECACHE__*/];
const scope = self.registration.scope;
const isMedia = (url) => url.startsWith(`${scope}font/`) || url.startsWith(`${scope}soundfont/`) || url.startsWith(`${scope}ocr/`);
const match = async (name, request) => (await caches.open(name)).match(request, { ignoreVary: true });

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(PRECACHE.map((p) => new Request(new URL(p, scope), { cache: 'reload' })))));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    (async () => {
      const old = (await caches.keys()).filter((k) => k.startsWith('fretwise-') && k !== SHELL && k !== MEDIA);
      await Promise.all(old.map((k) => caches.delete(k)));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (e) => {
  const { request } = e;
  if (request.method !== 'GET' || !request.url.startsWith(scope) || request.headers.has('range')) return;
  if (isMedia(request.url)) {
    e.respondWith(
      (async () => {
        const hit = await match(MEDIA, request.url);
        if (hit) return hit;
        const response = await fetch(request);
        if (response.status === 200) e.waitUntil(caches.open(MEDIA).then((c) => c.put(request.url, response.clone())));
        return response;
      })(),
    );
    return;
  }
  const key = request.mode === 'navigate' ? new URL('index.html', scope).href : request.url;
  e.respondWith((async () => (await match(SHELL, key)) ?? fetch(request))());
});

self.addEventListener('message', (e) => {
  const urls = (e.data?.cache ?? []).filter(isMedia);
  e.waitUntil(
    caches.open(MEDIA).then((c) => Promise.all(urls.map(async (url) => (await c.match(url, { ignoreVary: true })) || c.add(url).catch(() => {})))),
  );
});
