import { useEffect } from 'react';
import { useParticipants } from '@/lib/livekit-react';
import { useCallStore } from '@/store/useCallStore';

/**
 * Lets the rest of the app (the 1:1 chat's top bar) invite and call people
 * into this call, also while it is minimised.
 */
export function CallPeopleBridge({ joined, roomId, onInvite, onCall, disabledReason }: {
    joined: boolean;
    roomId: string;
    onInvite: (friendId: string) => void;
    onCall: (friendId: string) => void;
    disabledReason: (friendId: string) => string | undefined;
}) {
    const participants = useParticipants();
    const setPeople = useCallStore(s => s.setPeople);
    const waiting = useCallStore(s => s.inviteOnJoin);

    useEffect(() => {
        if (!joined) return;
        const here = (id: string) => participants.some(p => p.identity === id);
        setPeople({
            invite: onInvite,
            call: onCall,
            here,
            disabledReason: id => (here(id) ? 'Already in this call' : disabledReason(id)),
        });
    }, [joined, participants, onInvite, onCall, disabledReason, setPeople]);
    useEffect(() => () => setPeople(null), [setPeople]);

    // The room was opened to meet someone: invite them now that we are in it.
    useEffect(() => {
        if (!joined || !waiting) return;
        useCallStore.getState().setInviteOnJoin(null);
        if (waiting.roomId === roomId) onInvite(waiting.friendId);
    }, [joined, waiting, roomId, onInvite]);
    return null;
}
