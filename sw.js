// Mi Ruta: guarda la app para que abra aunque haya poca cobertura
const V = 'mi-ruta-v14';
const APP = ['./', 'index.html', 'css/app.css', 'js/app.js', 'js/match.js', 'js/geo.js', 'js/store.js', 'js/plan.js', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png',
  'https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.js', 'https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.css'];
self.addEventListener('install', e => e.waitUntil(caches.open(V).then(c => c.addAll(APP)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V && k !== 'tiles').map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  // Mapas: usa la red y guarda copia para zonas sin cobertura
  if (u.hostname === 'tiles.openfreemap.org') {
    e.respondWith(caches.open('tiles').then(async c => {
      try { const r = await fetch(e.request); if (r.ok) c.put(e.request, r.clone()); return r; }
      catch (err) { return (await c.match(e.request)) || Response.error(); }
    }));
    return;
  }
  // App: red primero (para recibir actualizaciones), copia si no hay red
  if (u.origin === location.origin || u.hostname === 'unpkg.com') {
    e.respondWith(fetch(e.request).then(r => { if (r.ok) caches.open(V).then(c => c.put(e.request, r.clone())); return r; })
      .catch(() => caches.match(e.request)));
  }
});
