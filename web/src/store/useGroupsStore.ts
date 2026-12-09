import { create } from '@/lib/store';
import { api } from '@/lib/api';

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
}

/** Runs a mutation and reloads the list; returns an error message or null. */
async function mutate(path: string, method: string, body: unknown, reload: () => Promise<void>): Promise<string | null> {
    const res = await api(path, { method, body });
    await reload();
    return res.ok ? null : (res.data.error ?? 'Something went wrong');
}

export const useGroupsStore = create<GroupsState>((set, get) => ({
    groups: [],
    loaded: false,

    fetchGroups: async () => {
        const res = await api<{ groups: Group[] }>('/api/groups');
        if (res.ok) set({ groups: res.data.groups ?? [], loaded: true });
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
    addMember: (id, userId) => mutate(`/api/groups/${id}/members`, 'POST', { userId }, get().fetchGroups),
    removeMember: (id, userId) => mutate(`/api/groups/${id}/members/${userId}`, 'DELETE', undefined, get().fetchGroups),
    setRole: (id, userId, role) => mutate(`/api/groups/${id}/members/${userId}/role`, 'PUT', { role }, get().fetchGroups),
    setNotify: (id, notify) => mutate(`/api/groups/${id}/notify`, 'PUT', { notify }, get().fetchGroups),
}));
