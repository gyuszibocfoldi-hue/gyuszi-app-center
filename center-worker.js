'use strict';

const home = new URL(self.registration.scope);

self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.mode !== 'navigate' || request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== home.origin || ![home.pathname, home.pathname + 'index.html'].includes(url.pathname)) return;
  event.respondWith(fetch(request).catch(() => new Response(
    '<!doctype html><html lang="hu"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<title>Gyuszi App Center</title><body style="margin:2rem;font:1rem/1.5 system-ui;color:#153b31">' +
    '<h1>Gyuszi App Center</h1><p>A kezdőlap megnyitásához csatlakozz az internethez.</p>' +
    '<p><a href="./">Újrapróbálom</a></p></body></html>',
    {headers:{'Content-Type':'text/html; charset=utf-8', 'Cache-Control':'no-store'}}
  )));
});
