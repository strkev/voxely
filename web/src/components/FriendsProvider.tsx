import React, { createContext, useContext, useEffect, ReactNode } from 'react';
import { realtime } from '@/lib/realtime';
import { useFriendsSocket } from '@/hooks/useFriendsSocket';
import { useAuthStore } from '@/store/useAuthStore';
import type { UserStatus } from '@/store/useFriendsStore';
import { useAllUnread } from '@/store/useGroupsStore';
import { showUnread } from '@/lib/badge';
import { clearDrafts } from '@/lib/drafts';
import { onCallAccepted } from '@/lib/push';
import { navigate } from '@/lib/router';

interface FriendsContextType {
    sendRoomInvite: (friendId: string, roomId: string) => void;
    toggleRoomOpen: (roomId: string, isOpen: boolean) => void;
    initiateCall: (friendId: string, fromRoomId?: string) => void;
    respondToCall: (callerId: string, accepted: boolean) => void;
    terminateCall: (friendId: string) => void;
    setStatus: (status: UserStatus) => void;
}

const FriendsContext = createContext<FriendsContextType | undefined>(undefined);

export function FriendsProvider({ children }: { children: ReactNode }) {
    const userId = useAuthStore(s => s.user?.id ?? null);
    const isGuest = useAuthStore(s => !!s.guestRoomId);
    const socketActions = useFriendsSocket(isGuest ? null : userId);

    const authLoading = useAuthStore(s => s.isLoading);
    const unread = useAllUnread();
    useEffect(() => {
        // Until the chats are loaded, the icon keeps what it shows.
        if (unread !== null) showUnread(unread);
        else if (!authLoading && !userId) showUnread(0);
    }, [unread, userId, authLoading]);
    useEffect(() => onCallAccepted(navigate), []);
    // Drafts belong to whoever wrote them.
    useEffect(() => clearDrafts, [userId]);

    // Guests have no friends, groups or calls – only the connection for their room.
    useEffect(() => {
        if (!isGuest || !userId) return;
        realtime.connect();
        return () => realtime.disconnect();
    }, [isGuest, userId]);

    return (
        <FriendsContext.Provider value={socketActions}>
            {children}
        </FriendsContext.Provider>
    );
}

export function useFriends() {
    const context = useContext(FriendsContext);
    if (context === undefined) {
        throw new Error('useFriends must be used within a FriendsProvider');
    }
    return context;
}
