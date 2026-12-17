// Voxely service worker: makes Voxely installable (PWA) and shows push
// notifications for calls, room invites and friend requests.
// It deliberately has no fetch handler – every request goes straight to the
// network, so nothing (and certainly no API response) is ever cached here.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

// Only same-origin paths may be opened from a notification.
function safePath(url) {
    // A backslash counts as a slash in URLs: "/\\host" would leave the site.
    return typeof url === 'string' && url.startsWith('/') && !url.startsWith('//') && !url.includes('\\') ? url : '/dashboard';
}

self.addEventListener('push', event => {
    let m = {};
    try {
        m = event.data ? event.data.json() : {};
    } catch {
        m = {};
    }
    const ringing = m.type === 'call';
    const options = {
        body: typeof m.body === 'string' ? m.body : '',
        icon: '/logo_192x192.png',
        badge: '/logo_192x192.png',
        data: { url: safePath(m.url) },
        timestamp: Date.now(),
        requireInteraction: ringing,
    };
    if (typeof m.tag === 'string' && m.tag) {
        options.tag = m.tag; // "missed call" replaces "incoming call"
        options.renotify = ringing;
    }
    if (ringing) options.vibrate = [400, 200, 400, 200, 400, 200, 400];
    const title = typeof m.title === 'string' && m.title ? m.title : 'Voxely';
    if (m.type === 'chat-reminder') {
        // Reminders come even with Voxely open; it shows them itself while it has the focus.
        event.waitUntil(
            self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list =>
                list.some(c => c.focused && c.visibilityState === 'visible') ? undefined : self.registration.showNotification(title, options),
            ),
        );
        return;
    }
    event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', event => {
    event.notification.close();
    const target = new URL(safePath(event.notification.data && event.notification.data.url), self.location.origin).href;
    event.waitUntil((async () => {
        const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
        for (const client of windows) {
            if (new URL(client.url).origin !== self.location.origin) continue;
            await client.focus();
            // Never pull someone out of a running call by navigating away.
            if (!new URL(client.url).pathname.startsWith('/room/') && client.url !== target && 'navigate' in client) {
                await client.navigate(target).catch(() => undefined);
            }
            return;
        }
        await self.clients.openWindow(target);
    })());
});
