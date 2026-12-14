import { create } from '@/lib/store';
import { api } from '@/lib/api';
import { rotateAfterMemberChange } from '@/lib/e2ee/group-chat';
import { useAuthStore } from '@/store/useAuthStore';
import { hideSplash } from '@/lib/splash';

export type GroupRole = 'owner' | 'admin' | 'member';

export interface GroupMember {
    id: string;
    name: string;
    avatarColor: string;
    role: GroupRole;
    addedAt: string;
}

export interface Group {
    id: string;
    name: string;
    createdAt: string;
    members: GroupMember[];
    myRole: GroupRole;
    notify: boolean;
    /** Users in the group room right now. */
    participants: string[];
    /** Unread chat messages from others (server caps it at 100). */
    unread: number;
    /** Chat read up to this message (seq): "New messages" goes below it. */
    lastReadSeq: number;
    /** Pinned to the top of the dashboard (at most MAX_PINNED). */
    pinned: boolean;
    /** The user's own order on the dashboard; null = not arranged yet. */
    position: number | null;
}

export const MAX_PINNED = 3;

/** Dashboard order: pinned first, then the user's order, then by name. */
export function arrangeGroups(groups: Group[]): Group[] {
    return [...groups].sort((a, b) =>
        Number(b.pinned) - Number(a.pinned)
        || (a.position ?? Infinity) - (b.position ?? Infinity)
        || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
}

interface GroupsState {
    groups: Group[];
    loaded: boolean;
    fetchGroups: () => Promise<void>;
    setPresence: (roomId: string, participants: string[]) => void;
    createGroup: (name: string, memberIds: string[]) => Promise<{ ok: boolean; error?: string; group?: Group }>;
    renameGroup: (id: string, name: string) => Promise<string | null>;
    deleteGroup: (id: string) => Promise<string | null>;
    addMember: (id: string, userId: string) => Promise<string | null>;
    removeMember: (id: string, userId: string) => Promise<string | null>;
    setRole: (id: string, userId: string, role: 'admin' | 'member') => Promise<string | null>;
    setNotify: (id: string, notify: boolean) => Promise<string | null>;
    /** The group chat open on this device (its messages are read as they come). */
    viewingChat: string | null;
    setViewingChat: (id: string | null) => void;
    addUnread: (id: string) => void;
    clearUnread: (id: string) => void;
    /** Marks the chat read up to seq on the server (and the badge here). */
    markRead: (id: string, seq: number) => void;
    /** Read up to seq (here or on another device). */
    setReadSeq: (id: string, seq: number) => void;
    /** Saves the dashboard order (front to back) and pins; optimistic. */
    saveLayout: (order: string[], pinned: string[]) => Promise<string | null>;
}

/** Runs a mutation and reloads the list; returns an error message or null. */
async function mutate(path: string, method: string, body: unknown, reload: () => Promise<void>): Promise<string | null> {
    const res = await api(path, { method, body });
    await reload();
    return res.ok ? null : (res.data.error ?? 'Something went wrong');
}

/**
 * The members changed: start the next group chat epoch from this browser right
 * away (the server refuses messages in the old one). In the background.
 */
function rotateChat(groupId: string) {
    const me = useAuthStore.getState().user?.id;
    if (me) void rotateAfterMemberChange(groupId, me);
}

export const useGroupsStore = create<GroupsState>((set, get) => ({
    groups: [],
    loaded: false,

    fetchGroups: async () => {
        const res = await api<{ groups: Group[] }>('/api/groups');
        if (res.ok) set({ groups: res.data.groups ?? [], loaded: true });
        else hideSplash(); // the dashboard shows without its groups: no reason to wait
    },

    setPresence: (roomId, participants) =>
        set(s => ({ groups: s.groups.map(g => (g.id === roomId ? { ...g, participants } : g)) })),

    createGroup: async (name, memberIds) => {
        const res = await api<{ group: Group }>('/api/groups', { body: { name, memberIds } });
        if (!res.ok) return { ok: false, error: res.data.error };
        await get().fetchGroups();
        return { ok: true, group: res.data.group };
    },

    renameGroup: (id, name) => mutate(`/api/groups/${id}`, 'PATCH', { name }, get().fetchGroups),
    deleteGroup: (id) => mutate(`/api/groups/${id}`, 'DELETE', undefined, get().fetchGroups),
    addMember: async (id, userId) => {
        const err = await mutate(`/api/groups/${id}/members`, 'POST', { userId }, get().fetchGroups);
        if (!err) rotateChat(id);
        return err;
    },
    removeMember: async (id, userId) => {
        const err = await mutate(`/api/groups/${id}/members/${userId}`, 'DELETE', undefined, get().fetchGroups);
        if (!err && userId !== useAuthStore.getState().user?.id) rotateChat(id); // after leaving, the others do it
        return err;
    },
    setRole: (id, userId, role) => mutate(`/api/groups/${id}/members/${userId}/role`, 'PUT', { role }, get().fetchGroups),
    setNotify: (id, notify) => mutate(`/api/groups/${id}/notify`, 'PUT', { notify }, get().fetchGroups),

    viewingChat: null,
    setViewingChat: (id) => set({ viewingChat: id }),
    addUnread: (id) => set(s => ({ groups: s.groups.map(g => (g.id === id ? { ...g, unread: Math.min(100, g.unread + 1) } : g)) })),
    setReadSeq: (id, seq) => set(s => ({
        groups: s.groups.map(g => (g.id === id && seq > (g.lastReadSeq ?? 0) ? { ...g, lastReadSeq: seq } : g)),
    })),
    clearUnread: (id) => set(s => ({ groups: s.groups.map(g => (g.id === id && g.unread ? { ...g, unread: 0 } : g)) })),
    markRead: (id, seq) => {
        get().clearUnread(id);
        get().setReadSeq(id, seq);
        void api(`/api/groups/${id}/chat/read`, { method: 'PUT', body: { seq } });
    },
    saveLayout: async (order, pinned) => {
        const pos = new Map(order.map((id, i) => [id, i]));
        set(s => ({ groups: s.groups.map(g => ({ ...g, position: pos.get(g.id) ?? null, pinned: pinned.includes(g.id) })) }));
        const res = await api('/api/groups/layout', { method: 'PUT', body: { order, pinned } });
        if (!res.ok) {
            await get().fetchGroups();
            return res.data.error ?? 'Could not save the order';
        }
        return null;
    },
}));
