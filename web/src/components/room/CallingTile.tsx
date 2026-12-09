import React, { useEffect } from 'react';
import { useParticipants } from '@/lib/livekit-react';
import { useFriendsStore } from '@/store/useFriendsStore';
import { useFriends } from '@/components/FriendsProvider';
import { getContrastColor } from '@/lib/colors';
import { PhoneOff } from '@/lib/icons';

/** The call placed from inside this room, if any (see CallingTile). */
export function useInRoomCall() {
    return useFriendsStore(s => (s.outgoingCall?.roomId ? s.outgoingCall : null));
}

/**
 * A greyed-out tile for someone being called from inside the room. It turns
 * into their real tile when they join, and shows "Declined" / "No answer"
 * briefly before going away otherwise.
 */
export function CallingTile() {
    const call = useInRoomCall();
    const friend = useFriendsStore(s => (call ? s.friends.find(f => f.id === call.recipientId) : undefined));
    const clearOutgoingCall = useFriendsStore(s => s.clearOutgoingCall);
    const { terminateCall } = useFriends();
    const participants = useParticipants();

    // Joined: their own tile takes over.
    const joined = !!call && participants.some(p => p.identity === call.recipientId);
    useEffect(() => {
        if (joined) clearOutgoingCall();
    }, [joined, clearOutgoingCall]);

    if (!call || joined) return null;

    const name = friend?.name ?? 'Someone';
    const color = friend?.avatarColor ?? '#9CA3AF';
    const status =
        call.outcome === 'declined' ? 'Declined' :
            call.outcome === 'unanswered' ? 'No answer' :
                call.outcome === 'joining' ? 'Joining…' :
                    call.via === 'push' ? 'Calling… (notification sent)' : 'Calling…';
    const ringing = !call.outcome;

    return (
        <div
            className={`relative w-full h-full rounded-[16px] overflow-hidden flex flex-col items-center justify-center gap-3 bg-surface border border-line-subtle animate-in`}
            style={{ containerType: 'inline-size' }}
            role="status"
            aria-label={`${name}: ${status}`}
        >
            <div className="relative w-[32%] max-w-[120px] min-w-[40px] aspect-square">
                {ringing && <span className="absolute inset-0 rounded-full animate-ping opacity-25" style={{ backgroundColor: color }} />}
                <div
                    className="relative w-full h-full rounded-full flex items-center justify-center font-bold grayscale opacity-60"
                    style={{ fontSize: 'clamp(18px, 12cqw, 54px)', backgroundColor: color, color: getContrastColor(color) }}
                >
                    {name.charAt(0).toUpperCase()}
                </div>
            </div>
            <div className="text-center px-3">
                <p className={`text-sm font-semibold truncate max-w-[220px] text-text-main`}>{name}</p>
                <p className={`text-xs ${call.outcome === 'declined' || call.outcome === 'unanswered' ? 'text-danger' : 'text-text-muted'}`}>{status}</p>
            </div>
            {ringing && (
                <button
                    onClick={() => terminateCall(call.recipientId)}
                    className="absolute top-2 right-2 flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-black/60 hover:bg-danger-strong text-white/80 hover:text-white text-xs font-medium border border-white/10 backdrop-blur-md transition-colors"
                    title={`Stop calling ${name}`}
                    aria-label={`Stop calling ${name}`}
                >
                    <PhoneOff className="w-3.5 h-3.5" />
                    Cancel
                </button>
            )}
        </div>
    );
}
