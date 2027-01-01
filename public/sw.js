// Offline support. Hashed assets are cache-first; the page itself is network-first so updates arrive immediately.
const C = 'photocopy';
const install = async () => {
  const c = await caches.open(C), list = await (await fetch('./precache.json', { cache: 'no-store' })).json();
  await c.addAll(['./', './icon.svg', './manifest.webmanifest', ...list.map(f => './' + f)]);
  // Drop assets from earlier builds.
  for (const r of await c.keys()) { const p = new URL(r.url).pathname; if (p.includes('/assets/') && !list.some(f => p.endsWith(f))) await c.delete(r); }
};
self.addEventListener('install', e => e.waitUntil(install().then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  const put = r => { if (r.ok) { const k = r.clone(); caches.open(C).then(c => c.put(e.request, k)); } return r; };
  e.respondWith(u.pathname.includes('/assets/') ? caches.match(e.request, { ignoreVary: true }).then(r => r || fetch(e.request).then(put)) : fetch(e.request).then(put).catch(() => caches.match(e.request, { ignoreVary: true }).then(r => r || caches.match('./'))));
});
