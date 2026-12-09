import { create } from '@/lib/store';
import { api } from '@/lib/api';
import { realtime } from '@/lib/realtime';
import { resetIdentity } from '@/lib/e2ee/identity';

export interface User {
    id: string;
    name: string;
    avatarColor: string;
}

interface AuthState {
    user: User | null;
    /** May open the read-only admin panel (granted with `voxely-admin admins allow`). */
    isAdmin: boolean;
    isLoading: boolean; // true while checkAuth is in progress
    setAuth: (user: User) => void;
    checkAuth: () => Promise<void>;
    logout: () => Promise<void>;
    /** Deletes the account (password required). Returns an error message or null. */
    deleteAccount: (password: string) => Promise<string | null>;
    updateProfile: (data: Record<string, string>) => Promise<{ success: boolean; error?: string }>;
}

/**
 * Authentication state. The session itself lives in an HttpOnly,
 * SameSite=Strict cookie (`__Host-voxely_session`) that JavaScript cannot read;
 * this store only mirrors the public profile of the signed-in user.
 */
export const useAuthStore = create<AuthState>()((set, get) => ({
    user: null,
    isAdmin: false,
    isLoading: true,

    setAuth: user => set({ user }),

    checkAuth: async () => {
        set({ isLoading: true });
        const r = await api<{ user: User; isAdmin?: boolean }>('/api/auth/me');
        set({ user: r.ok ? r.data.user : null, isAdmin: r.ok && !!r.data.isAdmin, isLoading: false });
    },

    logout: async () => {
        await api('/api/auth/logout', { method: 'POST' });
        realtime.disconnect();
        set({ user: null, isAdmin: false });
    },

    deleteAccount: async password => {
        if (!get().user) return 'Not signed in';
        const r = await api('/api/auth/me', { method: 'DELETE', body: { password } });
        if (!r.ok) return r.data.error ?? 'Could not delete the account';
        realtime.disconnect();
        await resetIdentity();
        set({ user: null });
        return null;
    },

    updateProfile: async data => {
        const r = await api<{ user: User }>('/api/auth/me', { method: 'PATCH', body: data });
        if (!r.ok) return { success: false, error: r.data.error || 'Update failed' };
        set({ user: r.data.user });
        return { success: true };
    },
}));

// A revoked/expired session (e.g. logout in another tab) signs this tab out.
realtime.on('session:revoked', () => {
    if (useAuthStore.getState().user) {
        useAuthStore.setState({ user: null, isAdmin: false });
        realtime.disconnect();
    }
});
