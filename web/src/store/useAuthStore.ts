import { create } from '@/lib/store';
import { api } from '@/lib/api';
import { realtime } from '@/lib/realtime';
import { resetIdentity } from '@/lib/e2ee/identity';
import { forgetAccountKeys, passwordChange, passwordProof } from '@/lib/e2ee/account';
import { forgetLocalChat } from '@/lib/e2ee/local-chat';

export interface User {
    id: string;
    name: string;
    avatarColor: string;
}

export type GuestEndReason = 'left' | 'removed' | 'ended';

interface AuthState {
    user: User | null;
    /** May open the read-only admin panel (granted with `voxely-admin admins allow`). */
    isAdmin: boolean;
    /** Others see what this user has read, and the other way round. */
    readReceipts: boolean;
    setReadReceipts: (on: boolean) => Promise<string | null>;
    isLoading: boolean; // true while checkAuth is in progress
    /** Set while the user is a guest: no account, only this room (see lib/guest.ts). */
    guestRoomId: string | null;
    /** Why the last guest visit in this tab ended. */
    guestEnded: GuestEndReason | null;
    setAuth: (user: User) => void;
    checkAuth: () => Promise<void>;
    logout: () => Promise<void>;
    /** Deletes the account (password required). Returns an error message or null. */
    deleteAccount: (password: string) => Promise<string | null>;
    updateProfile: (data: Record<string, unknown>) => Promise<{ success: boolean; error?: string }>;
    /** Changes the password (plus optional profile fields in the same request). */
    changePassword: (current: string, next: string, extra?: Record<string, string>) => Promise<{ success: boolean; error?: string }>;
}

/**
 * Authentication state. The session itself lives in an HttpOnly,
 * SameSite=Strict cookie (`__Host-voxely_session`) that JavaScript cannot read;
 * this store only mirrors the public profile of the signed-in user.
 */
export const useAuthStore = create<AuthState>()((set, get) => ({
    user: null,
    isAdmin: false,
    readReceipts: true,
    isLoading: true,
    guestRoomId: null,
    guestEnded: null,

    setAuth: user => set({ user, guestRoomId: null, guestEnded: null }),

    checkAuth: async () => {
        set({ isLoading: true });
        const r = await api<{ user: User; isAdmin?: boolean; readReceipts?: boolean; guestRoomId?: string }>('/api/auth/me');
        set({
            user: r.ok ? r.data.user : null,
            isAdmin: r.ok && !!r.data.isAdmin,
            readReceipts: !r.ok || r.data.readReceipts !== false,
            guestRoomId: (r.ok && r.data.guestRoomId) || null,
            isLoading: false,
        });
    },

    setReadReceipts: async on => {
        const before = get().readReceipts;
        set({ readReceipts: on });
        const r = await api('/api/auth/read-receipts', { method: 'PUT', body: { on } });
        if (r.ok) return null;
        set({ readReceipts: before });
        return r.data.error ?? 'Could not be saved';
    },

    logout: async () => {
        await api('/api/auth/logout', { method: 'POST' });
        await forgetAccountKeys();
        realtime.disconnect();
        set({ user: null, isAdmin: false });
    },

    deleteAccount: async password => {
        const user = get().user;
        if (!user) return 'Not signed in';
        let proof: string;
        try {
            proof = await passwordProof(user.name, password);
        } catch (e) {
            return (e as Error).message;
        }
        const r = await api('/api/auth/me', { method: 'DELETE', body: { password: proof } });
        if (!r.ok) return r.data.error ?? 'Could not delete the account';
        realtime.disconnect();
        await resetIdentity();
        await forgetAccountKeys();
        await forgetLocalChat(user.id);
        set({ user: null });
        return null;
    },

    updateProfile: async data => {
        const r = await api<{ user: User }>('/api/auth/me', { method: 'PATCH', body: data });
        if (!r.ok) return { success: false, error: r.data.error || 'Update failed' };
        set({ user: r.data.user });
        return { success: true };
    },

    changePassword: async (current, next, extra = {}) => {
        const user = get().user;
        if (!user) return { success: false, error: 'Not signed in' };
        let change: Awaited<ReturnType<typeof passwordChange>>;
        try {
            change = await passwordChange(user.name, current, next);
        } catch (e) {
            return { success: false, error: (e as Error).message || 'Could not change the password' };
        }
        if ('error' in change) return { success: false, error: change.error };
        const r = await api<{ user: User }>('/api/auth/me', { method: 'PATCH', body: { ...extra, ...change.fields } });
        if (!r.ok) return { success: false, error: r.data.error || 'Update failed' };
        await change.commit(r.data.user.id);
        set({ user: r.data.user });
        return { success: true };
    },
}));

// A revoked/expired session (e.g. logout in another tab) signs this tab out.
// Guests are handled in lib/guest.ts.
realtime.on('session:revoked', () => {
    if (!useAuthStore.getState().guestRoomId && useAuthStore.getState().user) {
        useAuthStore.setState({ user: null, isAdmin: false });
        realtime.disconnect();
    }
});
