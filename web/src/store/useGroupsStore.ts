import { create } from '@/lib/store';
import { api } from '@/lib/api';
import { rotateAfterMemberChange } from '@/lib/e2ee/group-chat';
import { collect, countLocalUnread, forgetLocalChat } from '@/lib/e2ee/local-chat';
import { logger } from '@/lib/log';
import { useAuthStore } from '@/store/useAuthStore';

const log = logger('groups');

export type GroupRole = 'owner' | 'admin' | 'member';

export interface GroupMember {
    id: string;
    name: string;
    avatarColor: string;
    role: GroupRole;
    addedAt: string;
    /** Has read up to this message (seq); only if both of us have read receipts on. */
    readSeq?: number;
}

/** A group, or a 1:1 chat (kind "direct": two members, no room, no roles). */
export interface Group {
    id: string;
    kind: 'group' | 'direct';
    /** 1:1 chat: the friend's name. */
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
    /** The history is only on the members' devices (lib/e2ee/local-chat.ts). */
    zeroKnowledge: boolean;
    /** The server holds messages this account has not stored yet. */
    held: boolean;
    /** Unread among those (server; included in `unread` here). */
    heldUnread: number;
    /** New messages disappear after so many seconds; null: they stay. */
    expireAfter: number | null;
    /** What the chat takes up on the server, in bytes, and how much it may. */
    storageUsed: number;
    storageLimit: number;
}

/** From here on the chat says that its storage fills up. */
export const STORAGE_WARN = 0.7;
export const storageLow = (g: Group) => !g.zeroKnowledge && g.storageLimit > 0 && g.storageUsed / g.storageLimit > STORAGE_WARN;

export const MAX_PINNED = 3;

/** Dashboard order: pinned first, then the user's order, then by name. */
export function arrangeGroups(groups: Group[]): Group[] {
    return [...groups].sort((a, b) =>
        Number(b.pinned) - Number(a.pinned)
        || (a.position ?? Infinity) - (b.position ?? Infinity)
        || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
}

/** A group or 1:1 chat by its id. */
export const findChat = (s: { groups: Group[]; directs: Group[] }, id: string | null) =>
    s.groups.find(g => g.id === id) ?? s.directs.find(d => d.id === id);

/** The 1:1 chat with a friend, if there is one yet. */
export const directWith = (directs: Group[], friendId: string) => directs.find(d => d.members.some(m => m.id === friendId));

/** The other person in a 1:1 chat. */
export const otherMember = (d: Group, myId: string | undefined) => d.members.find(m => m.id !== myId);

/** The friend's id if this is a 1:1 chat. */
export const friendIn = (g: Group | undefined, myId: string | undefined) => (g?.kind === 'direct' ? otherMember(g, myId)?.id : undefined);

interface GroupsState {
    groups: Group[];
    /** 1:1 chats with friends. */
    directs: Group[];
    loaded: boolean;
    fetchGroups: () => Promise<void>;
    /** Opens (or starts) the 1:1 chat with a friend; resolves to its id. */
    openDirect: (friendId: string) => Promise<{ id?: string; error?: string }>;
    setPresence: (roomId: string, participants: string[]) => void;
    createGroup: (name: string, memberIds: string[]) => Promise<{ ok: boolean; error?: string; group?: Group }>;
    renameGroup: (id: string, name: string) => Promise<string | null>;
    deleteGroup: (id: string) => Promise<string | null>;
    addMember: (id: string, userId: string) => Promise<string | null>;
    removeMember: (id: string, userId: string) => Promise<string | null>;
    setRole: (id: string, userId: string, role: 'admin' | 'member') => Promise<string | null>;
    setNotify: (id: string, notify: boolean) => Promise<string | null>;
    /** The group or 1:1 chat open on this device (its messages are read as they come). */
    viewingChat: string | null;
    setViewingChat: (id: string | null) => void;
    addUnread: (id: string) => void;
    clearUnread: (id: string) => void;
    /** Marks the chat read up to seq on the server (and the badge here). */
    markRead: (id: string, seq: number) => void;
    /** Read up to seq (here or on another device). */
    setReadSeq: (id: string, seq: number) => void;
    /** Someone else has read up to seq. */
    setMemberRead: (id: string, userId: string, seq: number) => void;
    /** What a chat takes up on the server now. */
    setStorageUsed: (id: string, bytes: number) => void;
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

/** Left or deleted: its keys are gone, so this device's copy is of no use. */
function forgetHere(groupId: string) {
    const me = useAuthStore.getState().user?.id;
    if (me) void forgetLocalChat(me, groupId);
}

/** Applies a change to one chat, whichever list it is in. */
const patch = (id: string, change: (g: Group) => Group) => (s: GroupsState) => {
    const list = (all: Group[]) => (all.some(g => g.id === id) ? all.map(g => (g.id === id ? change(g) : g)) : all);
    return { groups: list(s.groups), directs: list(s.directs) };
};

/** Unread messages: on the server, plus those only this device still has. */
async function withLocalUnread(g: Group, me: string, stored: boolean): Promise<Group> {
    const local = await countLocalUnread(me, g.id, g.lastReadSeq);
    // Until they are stored here, held ones are only known to the server.
    return { ...g, unread: Math.min(100, g.unread + (stored ? local : Math.max(local, g.heldUnread))) };
}

let fetches = 0;

export const useGroupsStore = create<GroupsState>((set, get) => ({
    groups: [],
    directs: [],
    loaded: false,

    fetchGroups: async () => {
        const run = ++fetches;
        const me = useAuthStore.getState().user?.id;
        const res = await api<{ groups: Group[]; directs: Group[] }>('/api/groups');
        if (!res.ok || !me) return;
        const all = [...(res.data.groups ?? []), ...(res.data.directs ?? [])];
        const shown = await Promise.all(all.map(g => withLocalUnread(g, me, false)));
        if (run !== fetches || useAuthStore.getState().user?.id !== me) return; // a newer list is on its way
        const viewing = get().viewingChat;
        const list = shown.map(g => (g.id === viewing ? { ...g, unread: 0 } : g));
        set({ groups: list.filter(g => g.kind !== 'direct'), directs: list.filter(g => g.kind === 'direct'), loaded: true });
        // Take what the server holds for us, then count again.
        for (const g of all.filter(x => x.held)) {
            collect(me, g.id)
                .then(() => withLocalUnread(g, me, true))
                .then(({ unread }) => {
                    // Read meanwhile (or a newer list came): that count is right already.
                    const now = findChat(get(), g.id);
                    if (run === fetches && now && now.lastReadSeq === g.lastReadSeq && get().viewingChat !== g.id) set(patch(g.id, x => ({ ...x, unread, held: false })));
                })
                .catch(err => log.warn('collect', err));
        }
    },

    openDirect: async (friendId) => {
        const known = directWith(get().directs, friendId);
        if (known) return { id: known.id };
        const res = await api<{ chat: Group }>(`/api/friends/${friendId}/chat`, { method: 'POST', body: {} });
        if (!res.ok) return { error: res.data.error ?? 'Could not open the chat' };
        const chat = res.data.chat;
        set(s => (s.directs.some(d => d.id === chat.id) ? {} : { directs: [...s.directs, chat] }));
        return { id: chat.id };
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
    deleteGroup: async (id) => {
        const err = await mutate(`/api/groups/${id}`, 'DELETE', undefined, get().fetchGroups);
        if (!err) forgetHere(id);
        return err;
    },
    addMember: async (id, userId) => {
        const err = await mutate(`/api/groups/${id}/members`, 'POST', { userId }, get().fetchGroups);
        if (!err) rotateChat(id);
        return err;
    },
    removeMember: async (id, userId) => {
        const err = await mutate(`/api/groups/${id}/members/${userId}`, 'DELETE', undefined, get().fetchGroups);
        if (!err && userId === useAuthStore.getState().user?.id) forgetHere(id);
        else if (!err) rotateChat(id); // after leaving, the others do it
        return err;
    },
    setRole: (id, userId, role) => mutate(`/api/groups/${id}/members/${userId}/role`, 'PUT', { role }, get().fetchGroups),
    setNotify: (id, notify) => mutate(`/api/groups/${id}/notify`, 'PUT', { notify }, get().fetchGroups),

    viewingChat: null,
    setViewingChat: (id) => set({ viewingChat: id }),
    addUnread: (id) => set(patch(id, g => ({ ...g, unread: Math.min(100, g.unread + 1) }))),
    setReadSeq: (id, seq) => set(patch(id, g => (seq > (g.lastReadSeq ?? 0) ? { ...g, lastReadSeq: seq } : g))),
    setMemberRead: (id, userId, seq) => set(patch(id, g => (g.members.some(m => m.id === userId && (m.readSeq ?? -1) < seq)
        ? { ...g, members: g.members.map(m => (m.id === userId ? { ...m, readSeq: Math.max(m.readSeq ?? 0, seq) } : m)) }
        : g))),
    setStorageUsed: (id, bytes) => set(patch(id, g => (g.storageUsed === bytes ? g : { ...g, storageUsed: bytes }))),
    clearUnread: (id) => set(patch(id, g => (g.unread ? { ...g, unread: 0 } : g))),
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

/** Unread messages in all chats; null: not known yet. */
export const useAllUnread = () => useGroupsStore(s => (s.loaded ? [...s.groups, ...s.directs].reduce((n, g) => n + g.unread, 0) : null));

/** Unread messages in all 1:1 chats (badge on the closed friends list). */
export const useDirectUnread = () => useGroupsStore(s => s.directs.reduce((n, d) => n + d.unread, 0));
