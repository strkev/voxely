import { useEffect, useCallback } from 'react';
import { realtime } from '@/lib/realtime';
import { useFriendsStore, UserStatus, RoomInvitation, Friend, FriendRequestIncoming, OpenRoom, IncomingCall, type OutgoingCall } from '@/store/useFriendsStore';
import { useAuthStore } from '@/store/useAuthStore';
import { useRouter } from '@/lib/router';
import { toast } from '@/lib/toast';
import { useUIStore } from '@/store/useUIStore';
import { showMentionToast, showReminderToast } from '@/lib/chat-reminder-toast';
import { findChat, useGroupsStore } from '@/store/useGroupsStore';
import type { StoredChatMessage } from '@/lib/e2ee/group-chat';
import { collectSoon, storeMessages, sweepLocal } from '@/lib/e2ee/local-chat';
import { resetCalls, useCallsStore } from '@/store/useCallsStore';

/**
 * Connects to the Go realtime hub (`/ws`) for presence, friend and call events.
 * Authentication is the session cookie; the hook is active while a user is
 * signed in. Mounted once at app level (FriendsProvider).
 *
 * Listens for friend:* (online, offline, online-list, status-changed,
 * invite-received, open-rooms-list, request-received/accepted/declined,
 * removed, profile-updated), room:open-status and call:* events.
 */
/**
 * A call placed from inside a room ended: the tile shows the outcome briefly
 * (or, once accepted, waits until the person shows up), then goes away – if
 * no newer call replaced it meanwhile.
 */
function finishInRoomCall(call: OutgoingCall, outcome: NonNullable<OutgoingCall['outcome']>, ms = 3000) {
    const next = { ...call, outcome };
    useFriendsStore.getState().setOutgoingCall(next);
    setTimeout(() => {
        if (useFriendsStore.getState().outgoingCall === next) useFriendsStore.getState().clearOutgoingCall();
    }, ms);
}

/** Zero knowledge: the server only holds this message until we have it. */
function keepHere(me: string, groupId: string, message: StoredChatMessage) {
    storeMessages(me, groupId, [message]).then(
        () => collectSoon(me, groupId),
        () => {}, // no storage (private window): it stays on the server
    );
}

export function useFriendsSocket(userId: string | null) {
    const {
        setOnlineList,
        setUserOnline,
        setUserOffline,
        setUserStatus,
        setMyStatus,
        setInvitation,
        setOpenRooms,
        addIncomingRequest,
        removeIncomingRequest,
        removeOutgoingRequest,
        addFriend,
        removeFriendById,
        updateFriendProfile,
        fetchFriends,
        fetchRequests,
        setIncomingCall,
        clearIncomingCall,
        setOutgoingCall,
        clearOutgoingCall,
    } = useFriendsStore();
    const router = useRouter();

    useEffect(() => {
        if (!userId) return;

        // 1. Initial data fetch – the list appears even while the socket connects.
        fetchFriends();
        fetchRequests();
        void useGroupsStore.getState().fetchGroups();
        void useCallsStore.getState().fetchCalls();
        // Disappeared messages also leave this device in chats nobody opens. Not
        // while the page starts: see open-db.ts on leaving it in that moment.
        const sweep = () => void sweepLocal(userId).catch(() => {});
        const firstSweep = setTimeout(sweep, 10_000);
        const sweeper = setInterval(sweep, 3_600_000);

        const socket = realtime;
        const offs: (() => void)[] = [];
        const on = (event: string, fn: (data: any) => void) => offs.push(socket.on(event, fn)); // eslint-disable-line @typescript-eslint/no-explicit-any
        socket.connect();

        // 2. Re-fetch data on reconnect to ensure sync
        on('reconnect', () => {
            fetchFriends();
            fetchRequests();
            void useGroupsStore.getState().fetchGroups();
            void useCallsStore.getState().fetchCalls();
            // Request fresh presence data from server after reconnect
            socket.emit('presence:request-sync');
        });

        on('friend:online-list', ({ users }: { users: { id: string; status: string }[] }) => {
            setOnlineList(users);
        });

        on('friend:online', ({ userId, status }: { userId: string; status?: string }) => {
            setUserOnline(userId, (status as UserStatus) ?? 'online');
        });

        on('friend:offline', ({ userId }: { userId: string }) => {
            setUserOffline(userId);
        });

        on('friend:status-changed', ({ userId, status }: { userId: string; status: string }) => {
            // Check if this is our own status update
            const myUserId = useAuthStore.getState().user?.id;
            if (userId === myUserId) {
                setMyStatus(status as UserStatus);
            } else {
                setUserStatus(userId, status as UserStatus);
            }
        });

        on('friend:invite-received', (data: Omit<RoomInvitation, 'receivedAt'>) => {
            setInvitation({ ...data, receivedAt: Date.now() });
        });

        // Groups: membership/role/name changes, and who is in a group room
        on('groups:changed', () => {
            void useGroupsStore.getState().fetchGroups();
        });
        // Chat badge: count messages from others in chats not open here.
        on('chat:message', ({ groupId, message }: { groupId: string; message?: StoredChatMessage }) => {
            const groups = useGroupsStore.getState();
            const me = useAuthStore.getState().user?.id;
            if (typeof groupId !== 'string' || !message || !me) return;
            if (message.held) keepHere(me, groupId, message);
            // The first message of a chat someone else started.
            if (groups.loaded && !findChat(groups, groupId)) void groups.fetchGroups();
            if (message.senderId === me || message.silent || groups.viewingChat === groupId) return;
            groups.addUnread(groupId);
        });
        // Deleted while it waited here for someone.
        on('chat:update', ({ groupId, message }: { groupId: string; message?: StoredChatMessage }) => {
            const me = useAuthStore.getState().user?.id;
            if (typeof groupId === 'string' && message?.held && me) keepHere(me, groupId, message);
        });
        // Mentioned with @ in a group chat that is not open here.
        on('chat:mention', (d: { groupId: string; groupName: string; senderName: string }) => {
            if (typeof d?.groupId !== 'string' || typeof d.groupName !== 'string' || typeof d.senderName !== 'string') return;
            if (useGroupsStore.getState().viewingChat === d.groupId || useFriendsStore.getState().myStatus === 'dnd') return;
            showMentionToast(d);
        });
        // A reminder of an event or countdown went off.
        on('chat:reminder', (d: { groupId: string; groupName: string; messageId: string; kind: string }) => {
            if (typeof d?.groupId === 'string' && typeof d.messageId === 'string') showReminderToast(d);
        });
        // Someone else has read up to a message.
        on('chat:receipt', (d: { groupId: string; userId: string; seq: number }) => {
            if (typeof d?.groupId === 'string' && typeof d.userId === 'string' && typeof d.seq === 'number') {
                useGroupsStore.getState().setMemberRead(d.groupId, d.userId, d.seq);
            }
        });
        // Read on another device of ours.
        on('chat:read', ({ groupId, seq }: { groupId: string; seq?: number }) => {
            if (typeof groupId !== 'string') return;
            useGroupsStore.getState().clearUnread(groupId);
            if (typeof seq === 'number') useGroupsStore.getState().setReadSeq(groupId, seq);
        });
        on('group:presence', ({ roomId, participants }: { roomId: string; participants: string[] }) => {
            if (typeof roomId !== 'string' || !Array.isArray(participants)) return;
            useGroupsStore.getState().setPresence(roomId, participants.filter(p => typeof p === 'string'));
        });

        on('friend:open-rooms-list', (rooms: OpenRoom[]) => {
            setOpenRooms(rooms);
        });

        on('room:open-status', ({ isOpen }: { isOpen: boolean }) => {
            useUIStore.getState().setIsRoomOpen(isOpen);
        });

        on('friend:request-received', (data: FriendRequestIncoming) => {
            addIncomingRequest(data);
        });

        on('friend:request-accepted', (data: { requestId: string; friend: Friend }) => {
            removeOutgoingRequest(data.requestId);
            addFriend(data.friend);
        });

        on('friend:request-declined', ({ requestId }: { requestId: string }) => {
            removeIncomingRequest(requestId);
            removeOutgoingRequest(requestId);
        });

        on('friend:removed', ({ userId }: { userId: string }) => {
            removeFriendById(userId);
        });

        on('friend:profile-updated', (data: { userId: string } & Partial<Friend>) => {
            const { userId, ...updates } = data;
            updateFriendProfile(userId, updates);
        });

        // --- Direct Call Events ---
        on('call:incoming', (call: IncomingCall) => {
            setIncomingCall(call);
        });

        on('call:accepted', ({ roomId }: { roomId: string }) => {
            // Only follow an accept for a call this tab placed or answered.
            const { incomingCall, outgoingCall } = useFriendsStore.getState();
            if (!incomingCall && !outgoingCall) return;
            if (typeof roomId !== 'string' || !/^[A-Za-z0-9_-]{22}$/.test(roomId)) return;
            clearIncomingCall();
            if (!incomingCall && outgoingCall?.roomId === roomId) {
                // Called from inside this room: stay; the tile waits for them.
                finishInRoomCall(outgoingCall, 'joining', 30_000);
                return;
            }
            clearOutgoingCall();
            router.push(`/room/${roomId}`);
        });

        on('call:not-member', ({ friendId }: { friendId: string }) => {
            const call = useFriendsStore.getState().outgoingCall;
            if (!call || call.recipientId !== friendId) return;
            clearOutgoingCall();
            const friend = useFriendsStore.getState().friends.find(f => f.id === friendId);
            toast.error(`${friend?.name || 'They'} isn't in this group. An admin has to add them first.`);
        });

        on('call:ringing', ({ friendId, via }: { friendId: string; via: 'app' | 'push' | 'dnd' | 'none' }) => {
            const call = useFriendsStore.getState().outgoingCall;
            if (!call || call.recipientId !== friendId) return;
            const friend = useFriendsStore.getState().friends.find(f => f.id === friendId);
            if (via === 'dnd') {
                clearOutgoingCall();
                toast(`${friend?.name || 'User'} doesn't want to be disturbed right now. They will see your call later.`);
                return;
            }
            if (via === 'none') {
                clearOutgoingCall();
                toast(`${friend?.name || 'User'} is offline and has no notifications enabled.`);
                return;
            }
            setOutgoingCall({ ...call, via });
        });

        on('call:unanswered', ({ friendId }: { friendId: string }) => {
            const call = useFriendsStore.getState().outgoingCall;
            if (!call || call.recipientId !== friendId) return;
            if (call.roomId) {
                finishInRoomCall(call, 'unanswered');
                return;
            }
            clearOutgoingCall();
            const friend = useFriendsStore.getState().friends.find(f => f.id === friendId);
            toast(`${friend?.name || 'User'} didn't answer.`);
        });

        on('call:rejected', ({ fromUserId }: { fromUserId: string }) => {
            const call = useFriendsStore.getState().outgoingCall;
            if (call?.roomId && call.recipientId === fromUserId) {
                finishInRoomCall(call, 'declined');
                return;
            }
            clearOutgoingCall();
            const friend = useFriendsStore.getState().friends.find(f => f.id === fromUserId);
            toast.error(`${friend?.name || 'User'} declined the call.`);
        });

        // Answered or declined on another of this user's devices.
        on('call:handled', ({ callerId }: { callerId: string }) => {
            if (useFriendsStore.getState().incomingCall?.caller.id === callerId) clearIncomingCall();
        });

        on('call:terminated', ({ fromUserId }: { fromUserId: string }) => {
            // Still ringing here: it is a missed call now (also in the call list).
            const ringing = useFriendsStore.getState().incomingCall;
            clearIncomingCall();
            if (ringing?.caller.id === fromUserId) {
                toast(`Missed call from ${ringing.caller.name}.`);
                return;
            }
            const friend = useFriendsStore.getState().friends.find(f => f.id === fromUserId);
            toast(`${friend?.name || 'User'} ended the call.`);
        });

        // A call ended, or the list was read or cleared on another device.
        on('calls:changed', () => {
            void useCallsStore.getState().fetchCalls();
        });

        return () => {
            clearTimeout(firstSweep);
            clearInterval(sweeper);
            offs.forEach(off => off());
            socket.disconnect();
            useFriendsStore.getState().reset();
            useGroupsStore.setState({ groups: [], directs: [], loaded: false });
            resetCalls();
        };
    }, [userId, setOnlineList, setUserOnline, setUserOffline, setUserStatus, setMyStatus, setInvitation, setOpenRooms, addIncomingRequest, removeIncomingRequest, removeOutgoingRequest, addFriend, removeFriendById, updateFriendProfile, fetchFriends, fetchRequests, setIncomingCall, clearIncomingCall, setOutgoingCall, clearOutgoingCall, router]);

    const sendRoomInvite = useCallback((friendId: string, roomId: string) => {
        realtime.emit('friend:invite', { friendId, roomId });
    }, []);

    const toggleRoomOpen = useCallback((roomId: string, isOpen: boolean) => {
        realtime.emit('room:set-open', { roomId, isOpen });
    }, []);

    const initiateCall = useCallback((friendId: string, fromRoomId?: string) => {
        setOutgoingCall({ recipientId: friendId, roomId: fromRoomId ?? null });
        realtime.emit('call:initiate', { friendId });
    }, [setOutgoingCall]);

    const respondToCall = useCallback((callerId: string, accepted: boolean) => {
        realtime.emit('call:response', { callerId, accepted });
        if (!accepted) clearIncomingCall();
    }, [clearIncomingCall]);

    const terminateCall = useCallback((friendId: string) => {
        realtime.emit('call:terminate', { friendId });
        clearOutgoingCall();
        clearIncomingCall();
    }, [clearOutgoingCall, clearIncomingCall]);

    const setStatus = useCallback((status: UserStatus) => {
        realtime.emit('presence:set-status', { status });
    }, []);

    return {
        sendRoomInvite,
        toggleRoomOpen,
        initiateCall,
        respondToCall,
        terminateCall,
        setStatus
    };
}
