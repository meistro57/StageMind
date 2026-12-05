// Minimal service worker.
//
// Scope, stated up front: this caches the SHELL so the remote opens instantly and
// survives a brief Wi-Fi dropout. It never caches state, commands or events.
// A cached command response would be a lie about what the stage is doing, which
// is precisely the failure this system must not have.
//
// There is deliberately no offline CONTROL: commands require the server. The app
// installing and opening offline is useful; pretending to drive a stage that is
// not reachable is not.

const SHELL = 'stagemind-shell-v1';
const ASSETS = ['/remote', '/remote.css', '/remote.js', '/manifest.webmanifest', '/icon-192.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(SHELL).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== SHELL).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET') return;
  // Never touch the API or the event stream.
  if (url.pathname.startsWith('/api/')) return;

  // Network first for the shell: a stale remote UI is worse than a slow one.
  event.respondWith(
    fetch(event.request)
      .then((res) => {
        if (res.ok && url.origin === self.location.origin) {
          const copy = res.clone();
          caches.open(SHELL).then((c) => c.put(event.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(event.request).then((hit) => hit || caches.match('/remote'))),
  );
});
