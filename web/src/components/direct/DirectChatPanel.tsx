import { useCallback, useEffect, useState } from 'react';
import { headerButton } from '@/components/ChatSidebar';
import { ChatPrivacySection } from '@/components/chat/ChatPrivacy';
import { StorageBadge } from '@/components/chat/ChatStorage';
import { ContactSafetySection } from '@/components/chat/ContactSafety';
import { StoredChat } from '@/components/chat/StoredChat';
import { useFriends } from '@/components/FriendsProvider';
import { Avatar } from '@/components/groups/GroupModals';
import { Button } from '@/components/ui/Button';
import { Modal, ModalBody } from '@/components/ui/Modal';
import { Phone, Settings, UserMinus, X, Bell, BellOff } from '@/lib/icons';
import { usePushEnabled } from '@/lib/push';
import { toast } from '@/lib/toast';
import { useAuthStore } from '@/store/useAuthStore';
import { useCallStore } from '@/store/useCallStore';
import { useFriendsStore } from '@/store/useFriendsStore';
import { otherMember, useGroupsStore, type Group } from '@/store/useGroupsStore';
import { useUIStore, type DirectChatPlace } from '@/store/useUIStore';
import { InviteButton } from './InviteButton';

const STATUS = { online: ['Online', 'bg-status-online'], away: ['Away', 'bg-status-away'], dnd: ['Do not disturb', 'bg-status-dnd'], invisible: ['Offline', 'bg-status-invisible'] } as const;

/**
 * The 1:1 chat that is open: over the dashboard ("page"), or next to a call ("panel").
 * Its top bar has the friend at the left and what one can do at the right.
 */
export function DirectChatPanel({ at }: { at: DirectChatPlace }) {
    const chatId = useUIStore(s => (s.directChatAt === at ? s.directChatId : null));
    const setDirectChatId = useUIStore(s => s.setDirectChatId);
    const chat = useGroupsStore(s => s.directs.find(d => d.id === chatId));
    const loaded = useGroupsStore(s => s.loaded);
    const close = useCallback(() => setDirectChatId(null), [setDirectChatId]);
    // No longer friends: nothing to show.
    useEffect(() => {
        if (chatId && loaded && !chat) close();
    }, [chatId, loaded, chat, close]);
    // Leaving the dashboard, or minimising the call next to it, closes the chat.
    useEffect(() => () => {
        if (useUIStore.getState().directChatAt === at) close();
    }, [at, close]);
    if (!chat) return null;
    return <OpenChat key={chat.id} chat={chat} fill={at === 'page'} onClose={close} />;
}

function OpenChat({ chat, fill, onClose }: { chat: Group; fill: boolean; onClose: () => void }) {
    const me = useAuthStore(s => s.user);
    const other = otherMember(chat, me?.id);
    const status = useFriendsStore(s => (other ? s.userStatuses.get(other.id) : undefined));
    const inCall = useCallStore(s => !!s.activeRoomId);
    const people = useCallStore(s => s.people);
    const { initiateCall } = useFriends();
    const [settingsOpen, setSettingsOpen] = useState(false);
    const [removing, setRemoving] = useState(false);
    if (!other) return null;

    const [statusText, dot] = STATUS[status ?? 'invisible'];
    // During a call "Call" brings the friend into it.
    const callBlocked = inCall ? (people ? people.disabledReason(other.id) : 'The call is still connecting') : undefined;
    const call = () => (inCall ? people?.call(other.id) : initiateCall(other.id));
    const button = `${headerButton} text-text-muted hover:text-text-main`;

    return (
        <>
            <StoredChat
                chat={chat}
                title={other.name}
                fill={fill}
                onClose={onClose}
                onShowSettings={() => setSettingsOpen(true)}
                heading={
                    <div className="flex items-center gap-2.5 min-w-0">
                        <span className="relative shrink-0">
                            <Avatar name={other.name} color={other.avatarColor} size={34} />
                            <span className={`absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full border-2 border-surface ${dot}`} aria-hidden />
                        </span>
                        <span className="min-w-0 leading-tight">
                            <span className="block text-sm font-semibold text-text-main truncate">{other.name}</span>
                            <span className="block text-xs text-text-muted truncate">{statusText}</span>
                        </span>
                    </div>
                }
                headerActions={
                    <>
                        <button
                            type="button"
                            className={`${button} ${settingsOpen ? '!text-primary' : ''}`}
                            title="Chat settings"
                            aria-label="Chat settings"
                            aria-expanded={settingsOpen}
                            onClick={() => setSettingsOpen(o => !o)}
                        >
                            <span className="relative"><Settings className="w-4 h-4" /><StorageBadge chat={chat} /></span>
                        </button>
                        <button
                            type="button"
                            className={button}
                            title={callBlocked ?? (inCall ? 'Call into this call' : 'Call')}
                            aria-label={`Call ${other.name}`}
                            disabled={!!callBlocked}
                            onClick={call}
                        >
                            <Phone className="w-4 h-4" />
                        </button>
                        <InviteButton friend={other} className={button} />
                    </>
                }
                sidePanel={settingsOpen && (
                    <aside aria-label="Chat settings" className="absolute inset-y-0 right-0 w-full sm:max-w-sm z-20 flex flex-col bg-background border-l border-line-subtle shadow-xl">
                        <div className="flex items-center justify-between px-4 py-3 shrink-0">
                            <h2 className="text-sm font-semibold text-text-main">Chat settings</h2>
                            <button type="button" className={button} aria-label="Close chat settings" onClick={() => setSettingsOpen(false)}>
                                <X className="w-4 h-4" />
                            </button>
                        </div>
                        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 pb-4 flex flex-col gap-3">
                            <ChatPrivacySection chat={chat} />
                            <NotifyToggle chat={chat} />
                            {me && <ContactSafetySection chat={chat} userId={me.id} name={other.name} />}
                            <Button variant="danger-outline" size="md" className="shrink-0 w-full" aria-label={`Remove ${other.name}`} onClick={() => setRemoving(true)}>
                                <UserMinus className="w-4 h-4" /> Remove friend
                            </Button>
                        </div>
                    </aside>
                )}
            />
            {removing && <RemoveFriendDialog name={other.name} friendId={other.id} onClose={() => setRemoving(false)} />}
        </>
    );
}

/** Push for this chat (only once push is on for this device). */
function NotifyToggle({ chat }: { chat: Group }) {
    const pushOn = usePushEnabled();
    const setNotify = useGroupsStore(s => s.setNotify);
    if (!pushOn) return null;
    return (
        <label className="flex items-center justify-between gap-3 p-4 rounded-2xl bg-surface-2 border border-line-subtle cursor-pointer">
            <span className="flex items-center gap-3 min-w-0">
                {chat.notify ? <Bell className="w-4 h-4 shrink-0 text-primary" /> : <BellOff className="w-4 h-4 shrink-0 text-text-muted" />}
                <span className="text-sm font-medium text-text-main">Notify me about new messages</span>
            </span>
            <input
                type="checkbox"
                className="accent-[var(--color-primary)] w-4 h-4 shrink-0"
                checked={chat.notify}
                onChange={e => void setNotify(chat.id, e.currentTarget.checked).then(err => { if (err) toast.error(err); })}
            />
        </label>
    );
}

function RemoveFriendDialog({ name, friendId, onClose }: { name: string; friendId: string; onClose: () => void }) {
    const removeFriend = useFriendsStore(s => s.removeFriend);
    const [busy, setBusy] = useState(false);
    return (
        <Modal title={`Remove ${name}?`} onClose={onClose}>
            <ModalBody className="flex flex-col gap-4">
                <p className="text-sm text-text-main">
                    You will no longer be friends, and this chat closes for both of you. It is deleted after 30 days, unless you become friends again.
                    To keep a copy, export the chat first.
                </p>
                <div className="flex gap-2">
                    <Button variant="secondary" size="md" className="flex-1" onClick={onClose}>Cancel</Button>
                    <Button
                        variant="danger"
                        size="md"
                        className="flex-1"
                        disabled={busy}
                        onClick={async () => {
                            setBusy(true);
                            const { error } = await removeFriend(friendId);
                            if (error) {
                                toast.error(error);
                                setBusy(false);
                                return;
                            }
                            onClose();
                            void useGroupsStore.getState().fetchGroups(); // closes the chat
                        }}
                    >
                        Remove
                    </Button>
                </div>
            </ModalBody>
        </Modal>
    );
}
