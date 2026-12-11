const CACHE = 'rk-ventas-v25';
const ARCHIVOS = ['./', 'index.html', 'style.css', 'app.js', 'manifest.webmanifest', 'icon-v2-192.png', 'icon-v2-512.png', 'logo.jpg'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ARCHIVOS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Con internet siempre se pide la version mas nueva; sin internet (o si la red tarda mas de 4 segundos) se usa lo guardado.
self.addEventListener('fetch', e => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin || url.pathname.endsWith('datos.json') || url.searchParams.has('chk')) return;
  e.respondWith((async () => {
    const red = fetch(req, { cache: 'no-cache' }).then(r => {
      if (r && r.ok) { const copia = r.clone(); caches.open(CACHE).then(c => c.put(req, copia)); }
      return r;
    });
    try {
      return await Promise.race([red, new Promise((_, no) => setTimeout(() => no(new Error('lento')), 4000))]);
    } catch (err) {
      const guardado = await caches.match(req, { ignoreSearch: true });
      if (guardado) return guardado;
      try { return await red; } catch (err2) { return (await caches.match('index.html')) || Response.error(); }
    }
  })());
});
