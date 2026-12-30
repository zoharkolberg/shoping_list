// Change the version on every shell change. The old worker keeps its own complete shell.
const prefix = 'shopping-list-local-shell:' + self.registration.scope + ':';
const version = prefix + '40';
const assets = [
  'index.html', 'style.css', 'app.js', 'db.js', 'catalog.js', 'product-picker.js', 'products.json',
  'cloud.js', 'cloud-sync.js', '../sheets.js', '../sharing.js', '../picker.js',
  'manifest.webmanifest', 'family.html','family.webmanifest','family.js','../firestore/sync.mjs','../firestore/invitation.mjs',
  'icon-192.png', 'icon-512.png', 'icon-maskable-512.png',
].map((path) => new URL(path, self.registration.scope).href);
const [entry] = assets;

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(version);
    const existing = await cache.keys();
    if (existing.length === assets.length && assets.every((url) =>
      existing.some((request) => request.url === url))) return;
    try {
      await cache.addAll(assets.map((url) => new Request(url, { cache: 'reload' })));
    } catch (error) {
      await caches.delete(version);
      throw error;
    }
  })());
});

let promptedActivation = false;
self.addEventListener('message', event => {
  if (event.data?.type !== 'ACTIVATE_UPDATE') return;
  promptedActivation = true;
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((name) => name.startsWith(prefix) && name !== version)
      .map((name) => caches.delete(name)));
    if (promptedActivation) await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  const isEntry = event.request.mode === 'navigate' &&
    (url.origin + url.pathname === self.registration.scope || url.origin + url.pathname === entry);
  if (!isEntry && !assets.includes(url.href)) return;
  event.respondWith((async () => {
    const cache = await caches.open(version);
    return (await cache.match(isEntry ? entry : url.href)) ?? fetch(event.request);
  })());
});

