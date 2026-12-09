import React, { createContext, useContext, ReactNode } from 'react';
import { useFriendsSocket } from '@/hooks/useFriendsSocket';
import { useAuthStore } from '@/store/useAuthStore';
import type { UserStatus } from '@/store/useFriendsStore';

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
    const socketActions = useFriendsSocket(userId);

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
