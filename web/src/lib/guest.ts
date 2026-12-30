/**
 * Guests: people without an account who join one call by a one-time link.
 *
 * The session is a cookie the server keeps in memory only. The visit is over
 * when the guest leaves, is removed, or the call ends; coming back takes a new
 * link. Until then the guest is the auth store's `user`, with `guestRoomId`.
 */
import { api } from '@/lib/api';
import { realtime } from '@/lib/realtime';
import { navigate } from '@/lib/router';
import { forgetGuestIdentity } from '@/lib/e2ee/identity';
import { useAuthStore, type GuestEndReason, type User } from '@/store/useAuthStore';
import { useCallStore } from '@/store/useCallStore';

/** Uses up the link and enters the call. Returns an error message or null. */
export async function joinAsGuest(token: string, name: string): Promise<string | null> {
    const r = await api<{ user: User; guestRoomId: string }>('/api/guest/join', { body: { token, name } });
    if (!r.ok) return r.data.error ?? 'Could not join the call';
    useCallStore.getState().endCall();
    forgetGuestIdentity();
    useAuthStore.setState({ user: r.data.user, isAdmin: false, guestRoomId: r.data.guestRoomId, guestEnded: null });
    navigate(`/room/${r.data.guestRoomId}`, true);
    return null;
}

/** Cleans up in this tab and shows the page that says why the visit is over. */
function finish(reason: GuestEndReason) {
    if (!useAuthStore.getState().guestRoomId) return;
    useCallStore.getState().endCall();
    useAuthStore.setState({ user: null, guestRoomId: null, guestEnded: reason });
    navigate('/guest', true);
    realtime.disconnect();
    forgetGuestIdentity();
}

export async function leaveAsGuest() {
    finish('left');
    await api('/api/guest/leave', { method: 'POST' });
}

realtime.on('guest:ended', (d: { reason?: string } | null) => finish(d?.reason === 'removed' ? 'removed' : d?.reason === 'left' ? 'left' : 'ended'));
realtime.on('session:revoked', () => finish('ended'));

// A connection that does not come back may mean that the server no longer
// knows the visit (it was away too long, or the server restarted).
realtime.on('disconnect', () => {
    const check = async () => {
        if (!useAuthStore.getState().guestRoomId || realtime.connected) return;
        const r = await api('/api/auth/me');
        if (r.status === 401) finish('ended');
        else setTimeout(check, 5000);
    };
    if (useAuthStore.getState().guestRoomId) setTimeout(check, 3000);
});
