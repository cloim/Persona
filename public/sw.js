// 빌드할 때 vite.config가 버전과 앱 파일 목록을 채운다. 개발 서버에서는 등록하지 않는다
const VERSION = '__BUILD_ID__';
const PRECACHE = [/* __PRECACHE__ */];
const CACHE = `persona-shell-${VERSION}`;

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(['/', '/icon.svg', '/manifest.webmanifest', ...PRECACHE].map(url => new Request(url, { cache: 'reload' })));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter(name => name.startsWith('persona-shell-') && name !== CACHE).map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  // 화면 주소는 항상 최신 HTML을 받고, 서버에 닿지 못할 때만 저장한 셸을 연다
  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).catch(async () => (await caches.match('/', { cacheName: CACHE })) || Response.error()));
    return;
  }
  // 이름에 내용 해시가 있는 파일은 바뀌지 않으므로 저장한 것을 먼저 쓴다
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE);
      const cached = await cache.match(request);
      if (cached) return cached;
      const response = await fetch(request);
      if (response.ok) event.waitUntil(cache.put(request, response.clone()));
      return response;
    })());
    return;
  }
  event.respondWith(fetch(request).catch(async () => (await caches.match(request, { cacheName: CACHE })) || Response.error()));
});
