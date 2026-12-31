import { badgeCount } from '@/lib/badge';
import React from 'react';
import { Users } from '@/lib/icons';
import { useFriendsStore } from '@/store/useFriendsStore';
import { useMissedCalls } from '@/store/useCallsStore';
import { useDirectUnread } from '@/store/useGroupsStore';
import { useUIStore } from '@/store/useUIStore';

function useFriendsBadge() {
    const requests = useFriendsStore(s => s.incomingRequests.length);
    const online = useFriendsStore(s => s.friends.filter(f => s.userStatuses.has(f.id)).length);
    const missed = useMissedCalls();
    const unread = useDirectUnread();
    return { requests, online, missed, unread };
}

/** Requests, missed calls and messages waiting in the friends list. */
function NewsBadge({ count }: { count: number }) {
    return (
        <span className="absolute -top-1 -right-1 flex h-[18px] min-w-[18px] px-1 items-center justify-center rounded-full bg-primary text-[11px] font-bold text-white ring-2 ring-surface">
            {badgeCount(count)}
        </span>
    );
}

function label(requests: number, online: number, missed: number, unread: number) {
    const parts = ['Friends'];
    if (online) parts.push(`${online} online`);
    if (requests) parts.push(`${requests} request${requests === 1 ? '' : 's'}`);
    if (missed) parts.push(`${missed} missed call${missed === 1 ? '' : 's'}`);
    if (unread) parts.push(`${unread} unread message${unread === 1 ? '' : 's'}`);
    return parts.join(', ');
}

/** Phones: round floating button in the accent colour that opens the friends list. */
export function MobileFriendsButton() {
    const open = useUIStore(s => s.friendsSidebarOpen);
    const setOpen = useUIStore(s => s.setFriendsSidebarOpen);
    const { requests, online, missed, unread } = useFriendsBadge();
    return (
        <button
            type="button"
            onClick={() => setOpen(o => !o)}
            aria-label={label(requests, online, missed, unread)}
            aria-expanded={open}
            className="fixed bottom-5 right-4 z-(--z-room-ui) sm:hidden w-14 h-14 flex items-center justify-center rounded-full bg-primary text-white shadow-lg shadow-primary/30 hover:bg-primary-hover active:scale-95 transition-all"
        >
            <Users className="w-6 h-6" />
            {requests + missed + unread > 0 ? (
                <NewsBadge count={requests + missed + unread} />
            ) : online > 0 ? (
                <span className="absolute top-0.5 right-0.5 w-3.5 h-3.5 rounded-full bg-status-online ring-2 ring-surface" />
            ) : null}
        </button>
    );
}
