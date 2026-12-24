/* ANNA - Service Worker (app shell + runtime cache) */
const CACHE_NAME = 'anna-shell-v6';
const APP_SHELL = [
  '/manifest.webmanifest',
  '/favicon-v3.svg',
  '/fonts/hind-madurai-400.woff2',
  '/fonts/hind-madurai-600.woff2',
  '/fonts/hind-madurai-700.woff2',
  '/fonts/montserrat.woff2',
  '/fonts/lora.woff2',
  '/icons/anna-icon-192-v3.png',
  '/icons/anna-icon-512-v3.png',
  '/icons/anna-maskable-512-v3.png',
  '/icons/apple-touch-icon-v3.png',
];

async function precacheShell() {
  const cache = await caches.open(CACHE_NAME);

  try {
    const response = await fetch('/');
    if (response && response.ok) {
      const html = await response.clone().text();
      await cache.put('/', response);
      const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map(
        (match) => match[1]
      );
      await Promise.allSettled(assets.map((asset) => cache.add(asset)));
    }
  } catch {
    // Sin red durante la instalación: se intentará en la próxima visita.
  }

  await Promise.allSettled(APP_SHELL.map((url) => cache.add(url)));
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    precacheShell()
      .catch(() => undefined)
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;

  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // La API siempre va a la red para no mostrar datos obsoletos.
  if (url.pathname.startsWith('/api/')) return;

  // Navegación: red primero y, si falla, la interfaz guardada.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put('/', copy)).catch(() => undefined);
          }
          return response;
        })
        .catch(async () => {
          const cached = await caches.match('/');
          return (
            cached ||
            new Response(
              '<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>ANNA sin conexión</title></head><body style="background:#0a0e1a;color:#f1f5f9;font-family:system-ui;padding:2rem;text-align:center"><h1>ANNA</h1><p>Sin conexión. Vuelve a intentarlo cuando tengas internet.</p></body></html>',
              { headers: { 'Content-Type': 'text/html; charset=utf-8' }, status: 503 }
            )
          );
        })
    );
    return;
  }

  // Recursos estáticos: caché primero y actualización en segundo plano.
  event.respondWith(
    caches.match(request).then((cached) => {
      const network = fetch(request)
        .then((response) => {
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => undefined);
          }
          return response;
        })
        .catch(() => cached);

      return cached || network;
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = event.notification.data?.url || '/';
  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if ('focus' in client) {
          client.navigate?.(targetUrl).catch(() => undefined);
          return client.focus();
        }
      }
      return clients.openWindow ? clients.openWindow(targetUrl) : undefined;
    })
  );
});
