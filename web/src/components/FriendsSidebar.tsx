import { badgeCount } from '@/lib/badge';
import { useState, useMemo } from 'react';
import { useFriendsStore, Friend, UserStatus } from '@/store/useFriendsStore';
import { Search, UserPlus, X, UserMinus, Mail, ChevronLeft, Check, Lock, Unlock, Phone, History } from '@/lib/icons';
import { getContrastColor } from '@/lib/colors';
import { Mascot } from '@/components/voxy';
import { CallListModal } from '@/components/CallListModal';
import { useMissedCalls } from '@/store/useCallsStore';

interface FriendsSidebarProps {
    /** Current room ID when user is in a room — enables invite buttons */
    currentRoomId?: string;
    /** Is the current room open? */
    isRoomOpen?: boolean;
    /** Callback to send invitation via socket */
    onInvite?: (friendId: string) => void;
    /** Callback to open the friend requests modal */
    onOpenRequests: () => void;
    /** Callback to fully close/dismiss the sidebar (used in room overlay mode) */
    onClose?: () => void;
    /** Callback to toggle room open state */
    onToggleOpen?: (isOpen: boolean) => void;
    /** Callback to initiate a direct call */
    onCall?: (friendId: string) => void;
    /** Why calling this friend from here is not possible (button greyed out). */
    callDisabledReason?: (friendId: string) => string | undefined;
    /** IDs of users already in the current room */
    inRoomUserIds?: Set<string>;
}

export function FriendsSidebar({ currentRoomId, isRoomOpen, onInvite, onOpenRequests, onClose, onToggleOpen, onCall, callDisabledReason, inRoomUserIds }: FriendsSidebarProps) {
    const { friends, userStatuses, incomingRequests, removeFriend, isSidebarCollapsed, setSidebarCollapsed } = useFriendsStore();
    const missedCalls = useMissedCalls();
    const [callsOpen, setCallsOpen] = useState(false);
    const [search, setSearch] = useState('');
    const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
    const [invitedFriendIds, setInvitedFriendIds] = useState<Set<string>>(new Set());

    // Filter friends by search query (client-side)
    const filteredFriends = useMemo(() => {
        const q = search.toLowerCase().trim();
        if (!q) return friends;
        return friends.filter(f => f.name.toLowerCase().includes(q));
    }, [friends, search]);

    // Sort: online friends first, then away, then offline
    const sortedFriends = useMemo(() => {
        const statusOrder = (id: string): number => {
            const s = userStatuses.get(id);
            if (s === 'online') return 0;
            if (s === 'away') return 1;
            return 2; // offline / invisible / not in map
        };
        return [...filteredFriends].sort((a, b) => {
            const orderDiff = statusOrder(a.id) - statusOrder(b.id);
            if (orderDiff !== 0) return orderDiff;
            return a.name.localeCompare(b.name);
        });
    }, [filteredFriends, userStatuses]);

    const onlineCount = friends.filter(f => userStatuses.has(f.id)).length;

    const handleRemoveFriend = async (friend: Friend) => {
        await removeFriend(friend.id);
        setConfirmRemove(null);
    };

    const getInitials = (name: string) =>
        name.split(' ').map(w => w[0]).join('').toUpperCase().slice(0, 2);

    const handleInvite = (friendId: string) => {
        onInvite?.(friendId);
        setInvitedFriendIds(prev => new Set(prev).add(friendId));
        // Revert after 2 seconds
        setTimeout(() => {
            setInvitedFriendIds(prev => {
                const next = new Set(prev);
                next.delete(friendId);
                return next;
            });
        }, 2000);
    };
    
    const handleCollapse = () => {
        if (onClose) {
            onClose();
        } else {
            setSidebarCollapsed(true);
        }
    };

    const handleToggleOpenRoom = () => {
        onToggleOpen?.(!isRoomOpen);
    };

    if (isSidebarCollapsed && !onClose) {
        return (
            <div className="friends-sidebar friends-sidebar--collapsed">
                <button
                    onClick={() => setSidebarCollapsed(false)}
                    className="friends-sidebar__toggle"
                    aria-label="Open friends sidebar"
                >
                    <ChevronLeft className="w-4 h-4 rotate-180" />
                </button>
                {incomingRequests.length + missedCalls > 0 && (
                    <div
                        className="friends-sidebar__badge-collapsed animate-pulse-soft"
                        title={[incomingRequests.length && `${incomingRequests.length} friend request${incomingRequests.length === 1 ? '' : 's'}`, missedCalls && `${missedCalls} missed call${missedCalls === 1 ? '' : 's'}`].filter(Boolean).join(', ')}
                    >
                        {badgeCount(incomingRequests.length + missedCalls)}
                    </div>
                )}
            </div>
        );
    }

    return (
        <aside className="friends-sidebar" aria-label="Friends" data-tutorial="friends-sidebar">
            {/* Header */}
            <div className="friends-sidebar__header">
                <div className="friends-sidebar__title-row">
                    <h2 className="friends-sidebar__title">Friends</h2>
                    <span className="friends-sidebar__count">{onlineCount} online</span>
                </div>
                <div className="friends-sidebar__actions">
                    <button
                        onClick={() => setCallsOpen(true)}
                        className="friends-sidebar__btn"
                        aria-label={missedCalls ? `Calls, ${missedCalls} missed` : 'Calls'}
                        title="Recent calls"
                    >
                        <History className="w-4 h-4" />
                        {missedCalls > 0 && (
                            <span className="friends-sidebar__badge animate-pulse-soft">{badgeCount(missedCalls)}</span>
                        )}
                    </button>
                    <button
                        onClick={onOpenRequests}
                        className="friends-sidebar__btn"
                        aria-label="Friend requests"
                        title="Friend Requests"
                    >
                        <UserPlus className="w-4 h-4" />
                        {incomingRequests.length > 0 && (
                            <span className="friends-sidebar__badge animate-pulse-soft">{badgeCount(incomingRequests.length)}</span>
                        )}
                    </button>
                    <button
                        onClick={handleCollapse}
                        className="friends-sidebar__btn friends-sidebar__btn--collapse"
                        aria-label="Collapse sidebar"
                    >
                        <ChevronLeft className="w-4 h-4" />
                    </button>
                </div>
            </div>

            {/* Open Room Toggle (only visible in room) */}
            {currentRoomId && onToggleOpen && (
                <div className="px-4 py-3 border-b border-line-subtle flex items-center justify-between">
                    <div className="flex items-center gap-2">
                        {isRoomOpen ? <Unlock className="w-4 h-4 text-primary" /> : <Lock className="w-4 h-4 text-text-muted" />}
                        <div className="flex flex-col">
                            <span className="text-sm font-medium text-text-main">Open Room</span>
                            <span className="text-xs text-text-muted">Allow friends to join</span>
                        </div>
                    </div>
                    <button
                        onClick={handleToggleOpenRoom}
                        className={`relative w-9 h-5 rounded-full transition-colors duration-200 ${isRoomOpen ? 'bg-primary' : 'bg-surface-4'}`}
                    >
                        <span className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform duration-200 ${isRoomOpen ? 'translate-x-4' : 'translate-x-0'}`} />
                    </button>
                </div>
            )}

            {/* Search */}
            <div className="friends-sidebar__search">
                <Search className="friends-sidebar__search-icon" />
                <input
                    type="text"
                    placeholder="Search friends..."
                    value={search}
                    onChange={e => setSearch(e.currentTarget.value)}
                    className="friends-sidebar__search-input"
                    aria-label="Search friends"
                />
                {search && (
                    <button onClick={() => setSearch('')} className="friends-sidebar__search-clear" aria-label="Clear search">
                        <X className="w-3.5 h-3.5" />
                    </button>
                )}
            </div>

            {/* Friends list */}
            <div className="friends-sidebar__list scrollbar-hide flex-1 flex flex-col">
                {sortedFriends.length === 0 ? (
                    <div className="friends-sidebar__empty flex-1">
                        {friends.length === 0
                            ? (
                                <div className="flex-1 flex flex-col items-center justify-center py-8">
                                    <div className="h-44 flex items-center justify-center">
                                        <Mascot
                                            state="friends"
                                            trigger="hover"
                                            message="It's a bit empty here. Why not invite some friends?"
                                            className="scale-[0.55]"
                                        />
                                    </div>
                                    <div className="mt-4 text-center">
                                        <p className="text-sm font-semibold text-text-main">No friends yet</p>
                                        <p className="text-xs text-text-muted mt-1">Add friends from the menu above</p>
                                    </div>
                                </div>
                            )
                            : <p>No matching friends</p>
                        }
                    </div>
                ) : (
                    sortedFriends.map(friend => {
                        const friendStatus: UserStatus | undefined = userStatuses.get(friend.id);
                        const isOnline = !!friendStatus; // has any status = connected
                        const dotClass = friendStatus === 'online'
                            ? 'friends-sidebar__status-dot--online'
                            : friendStatus === 'away'
                                ? 'friends-sidebar__status-dot--away'
                                : '';
                        return (
                            <div key={friend.id} className="friends-sidebar__item">
                                {/* Avatar + status dot */}
                                <div className="friends-sidebar__avatar-wrap">
                                    <div
                                        className="friends-sidebar__avatar"
                                        style={{
                                            backgroundColor: friend.avatarColor || '#FF5A5F',
                                            color: getContrastColor(friend.avatarColor || '#FF5A5F')
                                        }}
                                    >
                                        {getInitials(friend.name)}
                                    </div>
                                    <span
                                        className={`friends-sidebar__status-dot ${dotClass}`}
                                        aria-label={friendStatus ?? 'Offline'}
                                    />
                                </div>

                                {/* Name */}
                                <span className={`friends-sidebar__name ${isOnline ? '' : 'friends-sidebar__name--offline'}`}>
                                    {friend.name}
                                </span>

                                {/* Actions */}
                                <div className="friends-sidebar__item-actions">
                                    {confirmRemove === friend.id ? (
                                        <div className="friends-sidebar__confirm-remove animate-pop-in">
                                            <button
                                                onClick={() => handleRemoveFriend(friend)}
                                                className="friends-sidebar__confirm-yes"
                                                aria-label="Confirm remove"
                                                title="Remove friend"
                                            >
                                                Remove
                                            </button>
                                            <button
                                                onClick={() => setConfirmRemove(null)}
                                                className="friends-sidebar__confirm-no"
                                                aria-label="Cancel remove"
                                                title="Cancel"
                                            >
                                                Cancel
                                            </button>
                                        </div>
                                    ) : (
                                        <>
                                            {onCall && !inRoomUserIds?.has(friend.id) && (
                                                <button
                                                    onClick={() => onCall(friend.id)}
                                                    disabled={!!callDisabledReason?.(friend.id)}
                                                    className="friends-sidebar__call-btn disabled:opacity-35 disabled:cursor-not-allowed disabled:pointer-events-auto"
                                                    title={callDisabledReason?.(friend.id) ?? 'Call'}
                                                    aria-label={callDisabledReason?.(friend.id) ? `Call ${friend.name}: ${callDisabledReason(friend.id)}` : `Call ${friend.name}`}
                                                >
                                                    <Phone className="w-3.5 h-3.5" />
                                                </button>
                                            )}
                                            {currentRoomId && onInvite && !inRoomUserIds?.has(friend.id) && (
                                                invitedFriendIds.has(friend.id) ? (
                                                    <span className="friends-sidebar__invited-indicator" title="Invited!">
                                                        <Check className="w-3.5 h-3.5 text-success" />
                                                    </span>
                                                ) : (
                                                    <button
                                                        onClick={() => handleInvite(friend.id)}
                                                        className="friends-sidebar__invite-btn"
                                                        title="Invite to room"
                                                        aria-label={`Invite ${friend.name} to room`}
                                                    >
                                                        <Mail className="w-3.5 h-3.5" />
                                                    </button>
                                                )
                                            )}
                                            <button
                                                onClick={() => setConfirmRemove(friend.id)}
                                                className="friends-sidebar__remove-btn"
                                                title="Remove friend"
                                                aria-label={`Remove ${friend.name}`}
                                            >
                                                <UserMinus className="w-3.5 h-3.5" />
                                            </button>
                                        </>
                                    )}
                                </div>
                            </div>
                        );
                    })
                )}
            </div>

            {callsOpen && (
                <CallListModal
                    onClose={() => setCallsOpen(false)}
                    onCall={onCall}
                    callDisabledReason={id => (inRoomUserIds?.has(id) ? 'Already in this room' : callDisabledReason?.(id))}
                />
            )}
        </aside>
    );
}
