import { create } from '@/lib/store';
import { api } from '@/lib/api';

/** dnd: do not disturb – nothing rings and no push comes. */
export type UserStatus = 'online' | 'away' | 'dnd' | 'invisible';

export interface Friend {
    id: string;
    name: string;
    avatarColor: string;
}

export interface FriendRequestIncoming {
    id: string;
    senderId: string;
    sender: { id: string; name: string; avatarColor: string };
    createdAt: string;
}

export interface FriendRequestOutgoing {
    id: string;
    receiverId: string;
    receiver: { id: string; name: string; avatarColor: string };
    createdAt: string;
}

export interface RoomInvitation {
    fromUserId: string;
    fromUserName: string;
    roomId: string;
    roomName: string;
    receivedAt: number;
    participantCount?: number;
}

export interface OpenRoom {
    roomId: string;
    roomName: string;
    participants: string[]; // array of friendIds in this room
    totalParticipantCount: number; // total users in room (including non-friends)
}

export interface IncomingCall {
    caller: Friend;
    roomId: string | null;
    roomName?: string;
    participants: Friend[];
}

export interface OutgoingCall {
    recipientId: string;
    /** Set when called from inside a room: shown as a tile there, no popup. */
    roomId: string | null;
    /** In-room calls: what happened, shown on the tile before it goes away. */
    outcome?: 'joining' | 'declined' | 'unanswered';
    /** How the callee is reached: in the app, or via push notification (offline). */
    via?: 'app' | 'push';
}

interface FriendsState {
    friends: Friend[];
    userStatuses: Map<string, UserStatus>;
    myStatus: UserStatus;
    incomingRequests: FriendRequestIncoming[];
    outgoingRequests: FriendRequestOutgoing[];
    pendingInvitation: RoomInvitation | null;
    openRooms: OpenRoom[];
    incomingCall: IncomingCall | null;
    outgoingCall: OutgoingCall | null;
    isSidebarCollapsed: boolean;

    // Data fetching
    fetchFriends: () => Promise<void>;
    fetchRequests: () => Promise<void>;
    reset: () => void;

    // Friend request actions
    sendRequest: (name: string) => Promise<{ error?: string }>;
    acceptRequest: (requestId: string) => Promise<{ error?: string }>;
    declineRequest: (requestId: string) => Promise<{ error?: string }>;

    // Friend management
    removeFriend: (friendId: string) => Promise<{ error?: string }>;

    // Online presence (called by socket hook)
    setOnlineList: (users: { id: string; status: string }[]) => void;
    setUserOnline: (userId: string, status?: UserStatus) => void;
    setUserOffline: (userId: string) => void;
    setUserStatus: (userId: string, status: UserStatus) => void;
    setMyStatus: (status: UserStatus) => void;

    // Room invitations (called by socket hook)
    setInvitation: (invitation: RoomInvitation) => void;
    clearInvitation: () => void;

    // Open Rooms
    setOpenRooms: (rooms: OpenRoom[]) => void;

    // Call Actions
    setIncomingCall: (call: IncomingCall) => void;
    clearIncomingCall: () => void;
    setOutgoingCall: (call: OutgoingCall) => void;
    clearOutgoingCall: () => void;

    // Add a new incoming request (from socket event)
    addIncomingRequest: (request: FriendRequestIncoming) => void;

    // Real-time sync actions (from socket events)
    removeIncomingRequest: (requestId: string) => void;
    removeOutgoingRequest: (requestId: string) => void;
    addFriend: (friend: Friend) => void;
    removeFriendById: (friendId: string) => void;
    updateFriendProfile: (friendId: string, data: Partial<Friend>) => void;
    setSidebarCollapsed: (collapsed: boolean) => void;
}

export const useFriendsStore = create<FriendsState>()((set, get) => ({
    friends: [],
    userStatuses: new Map<string, UserStatus>(),
    myStatus: 'online' as UserStatus,
    incomingRequests: [],
    outgoingRequests: [],
    pendingInvitation: null,
    openRooms: [],
    incomingCall: null,
    outgoingCall: null,
    isSidebarCollapsed: false,

    fetchFriends: async () => {
        const r = await api<{ friends: Friend[] }>('/api/friends');
        if (r.ok) set({ friends: r.data.friends ?? [] });
    },

    fetchRequests: async () => {
        const r = await api<{ incoming: FriendRequestIncoming[]; outgoing: FriendRequestOutgoing[] }>('/api/friends/requests');
        if (r.ok) set({ incomingRequests: r.data.incoming ?? [], outgoingRequests: r.data.outgoing ?? [] });
    },

    reset: () =>
        set({
            friends: [],
            userStatuses: new Map<string, UserStatus>(),
            myStatus: 'online',
            incomingRequests: [],
            outgoingRequests: [],
            pendingInvitation: null,
            openRooms: [],
            incomingCall: null,
            outgoingCall: null,
        }),

    sendRequest: async (name) => {
        const r = await api('/api/friends/request', { body: { name } });
        if (!r.ok) return { error: r.data.error ?? 'Failed to send request' };
        await get().fetchRequests();
        return {};
    },

    acceptRequest: async (requestId) => {
        const r = await api(`/api/friends/requests/${encodeURIComponent(requestId)}/accept`, { method: 'POST' });
        if (!r.ok) return { error: r.data.error ?? 'Failed to accept request' };
        await Promise.all([get().fetchFriends(), get().fetchRequests()]);
        return {};
    },

    declineRequest: async (requestId) => {
        const r = await api(`/api/friends/requests/${encodeURIComponent(requestId)}`, { method: 'DELETE' });
        if (!r.ok) return { error: r.data.error ?? 'Failed to decline request' };
        await get().fetchRequests();
        return {};
    },

    removeFriend: async (friendId) => {
        const r = await api(`/api/friends/${encodeURIComponent(friendId)}`, { method: 'DELETE' });
        if (!r.ok) return { error: r.data.error ?? 'Failed to remove friend' };
        await get().fetchFriends();
        return {};
    },

    setOnlineList: (users) => set(() => {
        const next = new Map<string, UserStatus>();
        for (const u of users) {
            next.set(u.id, (u.status as UserStatus) || 'online');
        }
        return { userStatuses: next };
    }),
    setUserOnline: (userId, status) =>
        set((state) => {
            const next = new Map(state.userStatuses);
            next.set(userId, status ?? 'online');
            return { userStatuses: next };
        }),
    setUserOffline: (userId) =>
        set((state) => {
            const next = new Map(state.userStatuses);
            next.delete(userId);
            return { userStatuses: next };
        }),
    setUserStatus: (userId, status) =>
        set((state) => {
            const next = new Map(state.userStatuses);
            next.set(userId, status);
            return { userStatuses: next };
        }),
    setMyStatus: (status) => set({ myStatus: status }),

    setInvitation: (invitation) => set({ pendingInvitation: invitation }),
    clearInvitation: () => set({ pendingInvitation: null }),

    setOpenRooms: (rooms) => set({ openRooms: rooms }),

    setIncomingCall: (call) => set({ incomingCall: call }),
    clearIncomingCall: () => set({ incomingCall: null }),
    setOutgoingCall: (call) => set({ outgoingCall: call }),
    clearOutgoingCall: () => set({ outgoingCall: null }),

    addIncomingRequest: (request) =>
        set((state) => ({
            incomingRequests: [request, ...state.incomingRequests],
        })),

    removeIncomingRequest: (requestId) =>
        set((state) => ({
            incomingRequests: state.incomingRequests.filter(r => r.id !== requestId),
        })),

    removeOutgoingRequest: (requestId) =>
        set((state) => ({
            outgoingRequests: state.outgoingRequests.filter(r => r.id !== requestId),
        })),

    addFriend: (friend) =>
        set((state) => ({
            friends: [friend, ...state.friends],
        })),

    removeFriendById: (friendId) =>
        set((state) => ({
            friends: state.friends.filter(f => f.id !== friendId),
            userStatuses: (() => {
                const next = new Map(state.userStatuses);
                next.delete(friendId);
                return next;
            })(),
        })),

    updateFriendProfile: (friendId, data) =>
        set((state) => ({
            friends: state.friends.map(f =>
                f.id === friendId ? { ...f, ...data } : f
            ),
        })),
    setSidebarCollapsed: (collapsed) => set({ isSidebarCollapsed: collapsed }),
}));
