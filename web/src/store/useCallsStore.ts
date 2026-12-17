import { create } from '@/lib/store';
import { api } from '@/lib/api';
import type { Friend } from '@/store/useFriendsStore';

/** One of the user's recent calls (GET /api/calls). */
export interface RecentCall {
    id: number;
    /** The other side. */
    user: Friend;
    incoming: boolean;
    outcome: 'missed' | 'declined' | 'answered';
    at: string;
    /** False only for a missed call the user has not looked at yet. */
    seen: boolean;
}

interface CallsState {
    calls: RecentCall[];
    loaded: boolean;
    fetchCalls: () => Promise<void>;
    /** Marks the missed calls in the list as looked at, on all devices. */
    markSeen: () => Promise<void>;
    clearCalls: () => Promise<{ error?: string }>;
}

// Only the latest request may fill the list (two can overtake each other).
let latest = 0;

export const useCallsStore = create<CallsState>()((set, get) => ({
    calls: [],
    loaded: false,
    fetchCalls: async () => {
        const request = ++latest;
        const r = await api<{ calls: RecentCall[] }>('/api/calls');
        if (r.ok && request === latest) set({ calls: r.data.calls ?? [], loaded: true });
    },
    markSeen: async () => {
        const { calls } = get();
        if (!calls.some(c => !c.seen)) return;
        // The server answers with calls:changed, which reloads the list.
        await api('/api/calls/seen', { body: { upTo: Math.max(...calls.map(c => c.id)) } });
    },
    clearCalls: async () => {
        const r = await api('/api/calls', { method: 'DELETE' });
        if (!r.ok) return { error: r.data.error ?? 'Could not clear the list' };
        latest++;
        set({ calls: [] });
        return {};
    },
}));

/** Signed out: nothing of the previous user stays, not even a late answer. */
export function resetCalls() {
    latest++;
    useCallsStore.setState({ calls: [], loaded: false });
}

export const useMissedCalls = () => useCallsStore(s => s.calls.filter(c => !c.seen).length);
