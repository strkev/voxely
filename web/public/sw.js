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
    if (ringing) {
        options.vibrate = [400, 200, 400, 200, 400, 200, 400];
        // Browsers without buttons (iPhone) ignore them: a tap opens the app, where it still rings.
        if (typeof m.callerId === 'string' && /^[0-9a-f-]{36}$/i.test(m.callerId)) {
            options.data.callerId = m.callerId;
            options.actions = [{ action: 'accept', title: 'Accept' }, { action: 'decline', title: 'Decline' }];
        }
    }
    // Something new to read: a dot on the installed app's icon, until the app counts for itself.
    if ((m.type === 'group-message' || m.type === 'group-mention') && 'setAppBadge' in self.navigator) {
        event.waitUntil(self.navigator.setAppBadge().catch(() => undefined));
    }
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

/** Accepts or declines without opening the app. Resolves to the call's path, or null if it is over or the server can't be reached. */
async function answerCall(callerId, accept) {
    try {
        const res = await fetch('/api/calls/answer', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ callerId, accept }),
            // A window can only be opened for a few seconds after the click.
            signal: AbortSignal.timeout(6000),
        });
        const { roomId } = res.ok ? await res.json() : {};
        return typeof roomId === 'string' && /^[A-Za-z0-9_-]{22}$/.test(roomId) ? `/room/${roomId}` : null;
    } catch {
        return null;
    }
}

self.addEventListener('notificationclick', event => {
    event.notification.close();
    const data = event.notification.data || {};
    event.waitUntil((async () => {
        if (event.action === 'decline') {
            await answerCall(data.callerId, false);
            return;
        }
        const call = event.action === 'accept' ? await answerCall(data.callerId, true) : null;
        const path = call ?? safePath(data.url);
        const target = new URL(path, self.location.origin).href;
        const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
        for (const client of windows) {
            if (new URL(client.url).origin !== self.location.origin) continue;
            await client.focus().catch(() => undefined);
            // Never pull someone out of a running call by navigating away.
            if (new URL(client.url).pathname.startsWith('/room/')) {
                // They accepted another one: the app changes over by itself (lib/push.ts).
                if (call) client.postMessage({ type: 'open-call', path });
            } else if (client.url !== target && 'navigate' in client) {
                await client.navigate(target).catch(() => undefined);
            }
            return;
        }
        await self.clients.openWindow(target);
    })());
});
