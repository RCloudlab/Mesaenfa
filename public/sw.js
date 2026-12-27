// Guarda la pantalla en el telefono para que abra aunque no haya internet.
// Siempre intenta primero la red (para tener la version nueva) y si falla usa la copia.
const CACHE = 'mesaenfa-v10';
const SHELL = ['/', '/style.css', '/icons.js', '/app.js', '/icon.png',
  '/fonts/pirata-one.woff2', '/fonts/barlow-500.woff2', '/fonts/barlow-700.woff2'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

async function networkFirst(req) {
  const cache = await caches.open(CACHE);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 4000);
  try {
    const res = await fetch(req, { signal: ctl.signal });
    if (res.ok) cache.put(req, res.clone());
    return res;
  } catch (e) {
    const hit = await cache.match(req, { ignoreSearch: true });
    if (hit) return hit;
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

// Aviso del servidor con el telefono bloqueado o en otra app.
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data.json(); } catch (err) { /* sin contenido */ }
  e.waitUntil(self.registration.showNotification(d.title || 'Pedido listo', {
    body: d.body || '', icon: '/icon.png', badge: '/icon.png', tag: 'ronda-' + d.round, renotify: true, data: { mesa: d.mesa },
  }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    if (!list.length) return self.clients.openWindow('/');
    list[0].postMessage({ mesa: e.notification.data && e.notification.data.mesa });
    return list[0].focus();
  }));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  e.respondWith(networkFirst(e.request));
});
