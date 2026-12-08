// Minimal service worker: makes Voxely installable as a PWA.
// It deliberately has no fetch handler – every request goes straight to the
// network, so nothing (and certainly no API response) is ever cached here.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
