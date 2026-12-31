import { useMemo } from 'react';
import { useParticipants } from '@/lib/livekit-react';
import { FriendsSidebar } from '@/components/FriendsSidebar';
import { openDirectChat } from '@/lib/open-chat';

/** The friends sidebar inside a room: marks friends who are already in it. */
export function FriendsSidebarWithPresence({
    roomId,
    isRoomOpen,
    onInvite,
    onOpenRequests,
    onClose,
    onToggleOpen,
    onCall,
    callDisabledReason,
}: {
    roomId: string;
    isRoomOpen: boolean;
    onInvite: (friendId: string) => void;
    onOpenRequests: () => void;
    /** Phones: closes the overlay. Without it the sidebar collapses instead (desktop). */
    onClose?: () => void;
    onToggleOpen?: (isOpen: boolean) => void;
    onCall: (friendId: string) => void;
    callDisabledReason?: (friendId: string) => string | undefined;
}) {
    const participants = useParticipants();
    const inRoomUserIds = useMemo(() => {
        const ids = new Set<string>();
        participants.forEach(p => {
            if (p.identity) ids.add(p.identity);
        });
        return ids;
    }, [participants]);

    return (
        <FriendsSidebar
            currentRoomId={roomId}
            isRoomOpen={isRoomOpen}
            onInvite={onInvite}
            onOpenRequests={onOpenRequests}
            onClose={onClose}
            onToggleOpen={onToggleOpen}
            onCall={onCall}
            callDisabledReason={callDisabledReason}
            inRoomUserIds={inRoomUserIds}
            onOpenChat={id => void openDirectChat(id, 'page')}
            onChatHere={id => void openDirectChat(id, 'panel')}
        />
    );
}
