import { badgeCount } from '@/lib/badge';
import { CallTimer } from '@/components/call/CallTimer';
import React, { useCallback, useEffect } from 'react';
import { Users, Unlock, Lock, LogOut, ImageIcon, Settings } from '@/lib/icons';
import { EncryptionSidebar, useKeyState, useKeyWarnings } from '@/components/room/EncryptionSidebar';
import { useLocalParticipant, useChat, useConnectionState, useKeyManager, useParticipants } from '@/lib/livekit-react';
import { ConnectionState } from 'livekit-client';
import { ChatSidebar } from '@/components/ChatSidebar';
import { useFileTransfer } from '@/hooks/useFileTransfer';
import { useGroupChat } from '@/hooks/useGroupChat';
import { useTyping } from '@/hooks/useTyping';
import { keyWarning } from '@/components/chat/StoredChat';
import { KeyBanner, useMemberKeys } from '@/components/chat/ContactSafety';
import { StorageBadge } from '@/components/chat/ChatStorage';
import { toast } from '@/lib/toast';
import { GroupSettings } from '@/components/groups/GroupModals';
import { RightPanel } from '@/components/room/RightPanel';
import { CameraEffectsPanel } from '@/components/room/CameraEffectsPanel';
import type { ChatMention, ChatNotice, ChatReply } from '@/lib/chat-message';
import { groupReactions, type ReactionGroup } from '@/lib/reactions';
import type { ChatExtras } from '@/lib/e2ee/group-chat';
import type { CardView, PollView } from '@/components/chat/utils';
import { fromGroupMessage, pollView, previewText } from '@/components/chat/utils';
import { User, useAuthStore } from '@/store/useAuthStore';
import { storageNote } from '@/components/chat/ChatPrivacy';
import { useDirectUnread, useGroupsStore } from '@/store/useGroupsStore';
import { GuestInviteButton } from '@/components/room/GuestInvite';
import { FriendRequestIncoming } from '@/store/useFriendsStore';

import { useUIStore } from '@/store/useUIStore';
import { logger } from '@/lib/log';

const log = logger('room-chat');

export interface ChatMessage {
    id: string;
    text: string;
    userId: string;
    name: string;
    timestamp: string; // ISO string
    fileTransfer?: Record<string, unknown>; // Avoid circular dependency with useFileTransfer
    /** Loaded from the stored group chat history (no toast, not unread). */
    history?: boolean;
    /** Stored message this browser could not decrypt. */
    undecryptable?: boolean;
    /** Quoted message (the sender's snapshot of it). */
    reply?: ChatReply;
    edited?: boolean;
    /** Deleted by its sender: shown as a tombstone, text is empty. */
    deleted?: boolean;
    /** The message is a poll (its text is the question). */
    poll?: PollView;
    /** The message is a card (its text is the title). */
    card?: CardView;
    /** Members named with @ in the text. */
    mentions?: ChatMention[];
    /** Emoji reactions, counted per emoji. */
    reactions?: ReactionGroup[];
    /** Own stored message: who has read it, and whether that is everyone who shares it. */
    receipt?: { readBy: string[]; all: boolean };
    /** Disappears then. */
    expiresAt?: string;
    /** Not a message: this person changed something about the chat. */
    notice?: ChatNotice;
    /** From a backup file on this device: read only, nobody vouches for it. */
    imported?: boolean;
}

export interface TypingUser {
    userId: string;
    name: string;
}

interface RoomTopbarProps {
    roomId: string;
    /** Shown for group rooms, so members see which group they are in. */
    roomName?: string;
    user: User | null;
    incomingRequests: FriendRequestIncoming[];
    handleToggleOpenRoom: (open: boolean) => void;
    isCompact: boolean;
    isDark: boolean;
    requestLeave: (target: string) => void;
    onIncomingFileTransfer?: (fileName: string, senderName: string) => void;
    handleShowToast: (msg: { id?: string, name: string, text: string }) => void;
}

function LocalCameraAwareQuickAction() {
    const { isCameraEnabled } = useLocalParticipant();
    const effectsOpen = useUIStore(s => s.effectsOpen);
    const setEffectsOpen = useUIStore(s => s.setEffectsOpen);

    if (!isCameraEnabled && !effectsOpen) return null;

    return (
        <button
            onClick={() => setEffectsOpen(o => !o)}
            aria-expanded={effectsOpen}
            className={`shrink-0 flex items-center justify-center h-[42px] w-[42px] rounded-2xl text-sm font-medium transition-all duration-150 backdrop-blur-md shadow-sm border bg-glass hover:bg-surface hover:text-primary border-glass-line hover:border-primary/40 leading-none ${effectsOpen ? 'text-primary' : 'text-text-main'}`}
            title="Camera effects"
            aria-label="Camera effects"
        >
            <ImageIcon className="w-4 h-4" />
        </button>
    );
}

export function RoomTopbar({
    roomId,
    roomName,
    user,
    incomingRequests,
    handleToggleOpenRoom,
    isCompact,
    isDark,
    requestLeave,
    onIncomingFileTransfer,
    handleShowToast,
}: RoomTopbarProps) {
    const setFriendsSidebarOpen = useUIStore(s => s.setFriendsSidebarOpen);
    const friendsNews = incomingRequests.length + useDirectUnread();
    const chatOpen = useUIStore(s => s.chatOpen);
    const setChatOpen = useUIStore(s => s.setChatOpen);
    const unread = useUIStore(s => s.unread);
    const setUnread = useUIStore(s => s.setUnread);
    const chatSidebarWidth = useUIStore(s => s.chatSidebarWidth);
    const setChatSidebarWidth = useUIStore(s => s.setChatSidebarWidth);
    const isRoomOpen = useUIStore(s => s.isRoomOpen);
    const roomKind = useUIStore(s => s.roomKind);
    const isGuest = useAuthStore(s => !!s.guestRoomId);

    const handleRead = React.useCallback(() => {
        if (unread > 0) setUnread(0);
    }, [unread, setUnread]);

    const showE2EE = useUIStore(s => s.e2eeOpen);
    const setShowE2EE = useUIStore(s => s.setE2eeOpen);
    const group = useGroupsStore(s => (roomKind === 'group' ? s.groups.find(g => g.id === roomId) : undefined));
    const showGroupSettings = useUIStore(s => s.groupSettingsOpen);
    const setShowGroupSettings = useUIStore(s => s.setGroupSettingsOpen);
    const closeGroupSettings = useCallback(() => setShowGroupSettings(false), [setShowGroupSettings]);
    const keyWarnings = useKeyWarnings();
    const e2eeFromChat = React.useRef(false);

    // End-to-end encrypted chat over the LiveKit data channel (gone when the call ends)
    const { send, change, pin, respond, react, chatMessages, pins: roomPins, responses: roomResponses, reactions: roomReactions } = useChat();
    const participants = useParticipants();
    const connectionState = useConnectionState();
    const isGroup = roomKind === 'group';
    // Groups keep their chat: stored end-to-end encrypted on the server, for
    // members only. Guests of a group call have no chat at all.
    const hasChat = !(isGroup && isGuest);
    const groupChat = useGroupChat(isGroup && hasChat ? roomId : null, user?.id, chatOpen);
    const chatConnected = isGroup ? groupChat.status === 'ready' : connectionState === ConnectionState.Connected;

    // Voter names: group members, or who is in the room.
    const nameOf = React.useCallback((id: string) => {
        if (isGroup) return group?.members.find(m => m.id === id)?.name ?? 'Former member';
        return participants.find(p => p.identity === id)?.name || 'Someone who left';
    }, [isGroup, group, participants]);

    // @: group members (they get a push), or who is in the room.
    const participantKey = participants.map(p => `${p.identity}:${p.name}`).join(',');
    const mentionables = React.useMemo(
        () => isGroup
            ? (group?.members ?? []).map(m => ({ id: m.id, name: m.name }))
            : participants.filter(p => p.name).map(p => ({ id: p.identity, name: p.name as string })),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [isGroup, group?.members, participantKey],
    );

    const messages = React.useMemo<ChatMessage[]>(() => {
        const myId = user?.id ?? '';
        if (isGroup) {
            return groupChat.messages.map(m => fromGroupMessage(m, { responses: groupChat.responses, reactions: groupChat.reactions, myId, nameOf, members: group?.members }));
        }
        return chatMessages.map((m) => ({
            id: m.id,
            text: m.message,
            timestamp: new Date(m.timestamp).toISOString(),
            userId: m.from?.identity ?? 'unknown',
            name: m.from?.name ?? 'Unknown',
            reply: m.reply,
            edited: m.edited,
            deleted: m.deleted,
            poll: m.poll && !m.deleted ? pollView(m.poll, roomResponses[m.id], myId, nameOf) : undefined,
            card: m.card && !m.deleted ? { card: m.card, responses: roomResponses[m.id] ?? {} } : undefined,
            mentions: m.deleted ? undefined : m.mentions,
            reactions: m.deleted ? undefined : groupReactions(roomReactions[m.id], myId, nameOf),
        }));
    }, [isGroup, groupChat.messages, groupChat.responses, groupChat.reactions, group?.members, chatMessages, roomResponses, roomReactions, user?.id, nameOf]);

    const pinned = React.useMemo<ChatMessage[]>(() => {
        if (isGroup) return groupChat.pins.map(m => fromGroupMessage(m));
        return roomPins.map(id => messages.find(m => m.id === id)).filter((m): m is ChatMessage => !!m);
    }, [isGroup, groupChat.pins, roomPins, messages]);

    const { typingUsers, sendTyping } = useTyping(isGroup && hasChat ? roomId : null, nameOf);
    const changedKeys = keyWarning(useMemberKeys(user?.id, groupChat.members), false, nameOf);

    const { send: sendGroup, edit: editGroup, remove: removeGroup, pin: pinGroup, respond: respondGroup, react: reactGroup, remind: remindGroup } = groupChat;
    const respondToCard = useCallback((id: string, data: Record<string, unknown> | null) => {
        if (isGroup) {
            void respondGroup(id, data).then(err => { if (err) toast.error(err); });
            return;
        }
        respond(id, data).catch(err => toast.error((err as Error).message));
    }, [isGroup, respondGroup, respond]);
    const reactTo = useCallback((id: string, emoji: string | null) => {
        if (isGroup) {
            void reactGroup(id, emoji).then(err => { if (err) toast.error(err); });
            return;
        }
        react(id, emoji).catch(err => toast.error((err as Error).message));
    }, [isGroup, reactGroup, react]);
    const remind = useCallback((id: string, kind: 'event' | 'countdown', at: Date | null) => {
        void remindGroup(id, kind, at).then(err => { if (err) toast.error(err); });
    }, [remindGroup]);
    const pinMessage = useCallback((id: string, on: boolean) => {
        if (isGroup) {
            void pinGroup(id, on).then(err => { if (err) toast.error(err); });
            return;
        }
        pin(id, on).catch(err => toast.error((err as Error).message));
    }, [isGroup, pinGroup, pin]);
    const sendMessage = useCallback((text: string, extras?: ChatExtras) => {
        if (isGroup) {
            return sendGroup(text, extras).then(err => {
                if (err) toast.error(err);
                return !err;
            });
        }
        send(text, extras).catch(err => log.error('send failed', err));
    }, [isGroup, sendGroup, send]);
    const editMessage = useCallback((id: string, text: string) => {
        if (isGroup) {
            void editGroup(id, text).then(err => { if (err) toast.error(err); });
            return;
        }
        change(id, 'edit', text).catch(err => toast.error((err as Error).message));
    }, [isGroup, editGroup, change]);
    const deleteMessage = useCallback((id: string) => {
        if (isGroup) {
            void removeGroup(id).then(err => { if (err) toast.error(err); });
            return;
        }
        change(id, 'delete').catch(err => toast.error((err as Error).message));
    }, [isGroup, removeGroup, change]);

    let chatUnavailable: string | undefined;
    if (isGroup && groupChat.status === 'no-keys') chatUnavailable = 'Sign out and sign in again to unlock the encrypted group chat on this device.';
    else if (isGroup && groupChat.status === 'error') chatUnavailable = groupChat.error ?? 'The group chat could not be loaded.';

    useEffect(() => {
        if (!hasChat) setChatOpen(false); // may still be open from an earlier call
    }, [hasChat, setChatOpen]);

    const lastNotifiedMsgIdRef = React.useRef<string | null>(null);

    useEffect(() => {
        if (messages.length > 0) {
            const lastMsg = messages[messages.length - 1];
            
            // Only process if it's a message from someone else and we haven't processed it yet
            if (!lastMsg.history && !lastMsg.notice && lastMsg.userId !== user?.id && lastNotifiedMsgIdRef.current !== lastMsg.id) {
                lastNotifiedMsgIdRef.current = lastMsg.id;
                
                if (!chatOpen) {
                    setUnread(u => u + 1);
                    handleShowToast({
                        id: lastMsg.id,
                        name: lastMsg.name,
                        text: previewText(lastMsg)
                    });
                }
            }
        }
    }, [messages, chatOpen, user?.id, setUnread, handleShowToast]);


    // File transfer via LiveKit data channel
    const { transfers, sendFile, maxFileSize } = useFileTransfer({
        membersOnly: isGroup,
        onIncomingTransfer: (t) => {
            if (onIncomingFileTransfer) onIncomingFileTransfer(t.fileName, t.senderName);
        }
    });

    const handleSendFile = useCallback((file: File) => {
        sendFile(file, user?.name ?? 'Anonymous', user?.id ?? '').catch(err => toast.error((err as Error).message, { id: 'chat-file' }));
    }, [sendFile, user?.name, user?.id]);

    // Files only reach who is here now: not offered while that is nobody
    // (guests of a group call do not get them).
    const { members: inCall } = useKeyState(useKeyManager());
    const fileUnavailable = participants.some(p => !p.isLocal && (!isGroup || inCall.some(m => m.userId === p.identity && !m.guest)))
        ? undefined
        : isGroup && participants.length > 1 ? 'No group member is in the call yet' : 'Nobody else is in the call yet';

    return (
        <>
            <div className="absolute top-4 left-0 right-0 z-(--z-room-ui) flex flex-nowrap items-center px-3 sm:px-4 gap-1.5 sm:gap-3 overflow-visible py-2 -my-2">
            {/* Friends toggle (phones only; on larger screens the sidebar sits at the left) */}
            {!isGuest && <button
                onClick={() => setFriendsSidebarOpen(o => !o)}
                aria-label="Friends"
                className="sm:hidden shrink-0 flex items-center bg-glass hover:bg-surface backdrop-blur-md border border-glass-line hover:border-primary/40 rounded-2xl px-3 py-2.5 sm:px-4 sm:py-2.5 text-sm font-medium text-text-main hover:text-primary transition-all duration-150 shadow-sm"
            >
                <div className="relative flex items-center justify-center">
                    <Users className="w-4 h-4" />
                    {friendsNews > 0 && (
                        <span className="absolute -top-1.5 -right-1.5 flex h-[18px] min-w-[18px] px-1 items-center justify-center rounded-full bg-danger-strong text-xs font-bold text-white border border-white/90 sm:border-white shadow-sm pointer-events-none">
                            {badgeCount(friendsNews)}
                        </span>
                    )}
                </div>
                <span className={`topbar-btn-inner ${isCompact ? 'topbar-btn-inner--compact' : ''}`}>Friends</span>
            </button>}

            {/* Open Room Status Indicator (groups are members-only, so no toggle) */}
            {roomKind !== 'group' && !isGuest && <button
                onClick={() => handleToggleOpenRoom(!isRoomOpen)}
                title={isRoomOpen ? 'Call is open to friends (click to close)' : 'Call is closed (click to open)'}
                className={`hidden sm:flex shrink-0 items-center justify-center h-[42px] w-[42px] rounded-2xl text-sm font-medium transition-all duration-150 backdrop-blur-md shadow-sm border leading-none ${isRoomOpen ? 'bg-primary/10 hover:bg-primary/20 text-primary border-primary/20 hover:border-primary/40' : 'bg-glass hover:bg-surface text-text-muted hover:text-primary border-glass-line hover:border-primary/40'}`}
            >
                {isRoomOpen ? <Unlock className="w-4 h-4" /> : <Lock className="w-4 h-4" />}
            </button>}

            {/* Guests by link */}
            {!isGuest && <GuestInviteButton roomId={roomId} isGroup={isGroup} />}

            {/* Group name: opens members and settings (not for guests) */}
            {isGroup && isGuest && roomName && !isCompact && (
                <span className="min-w-0 flex items-center h-[42px] px-3.5 rounded-2xl text-sm font-semibold backdrop-blur-md shadow-sm border bg-glass border-glass-line text-text-main">
                    <span className="truncate max-w-[16rem]">{roomName}</span>
                </span>
            )}
            {roomKind === 'group' && !isGuest && (group?.name || roomName) && (
                <button
                    onClick={() => setShowGroupSettings(o => !o)}
                    aria-expanded={showGroupSettings}
                    className={`relative min-w-0 flex items-center justify-center gap-2 h-[42px] ${isCompact ? 'w-[42px] shrink-0' : 'px-3.5'} rounded-2xl text-sm font-semibold backdrop-blur-md shadow-sm border text-text-main hover:bg-surface hover:border-primary/40 transition-colors ${showGroupSettings ? 'bg-primary/10 border-primary/40' : 'bg-glass border-glass-line'}`}
                    title={`${group?.name || roomName}: members and settings`}
                    aria-label={`Group ${group?.name || roomName}: members and settings`}
                >
                    <Settings className="w-4 h-4 shrink-0 text-primary" />
                    <StorageBadge chat={group} />
                    {/* Narrow screens: icon only, like the other top bar buttons */}
                    {!isCompact && <span className="truncate max-w-[10rem] sm:max-w-[16rem]">{group?.name || roomName}</span>}
                </button>
            )}
            {/* Encryption details (safety numbers): opened from the chat's shield */}
            <EncryptionSidebar
                isOpen={showE2EE}
                onClose={() => {
                    setShowE2EE(false);
                    // Opened from the chat's shield: closing goes back to the chat.
                    if (e2eeFromChat.current) setChatOpen(true);
                    e2eeFromChat.current = false;
                }}
            />
            <CallTimer compact={isCompact} />

            {showGroupSettings && group && (
                <RightPanel
                    label={`${group.name}: members and settings`}
                    icon={<Settings className="w-4 h-4 shrink-0 text-primary" />}
                    title={group.name}
                    closeLabel="Close group settings"
                    onClose={closeGroupSettings}
                >
                    <GroupSettings groupId={group.id} onClose={closeGroupSettings} />
                </RightPanel>
            )}

            <div className="flex-1 min-w-[8px]" />
            <LocalCameraAwareQuickAction />
            <CameraEffectsPanel />


            {/* Chat toggle button lives inside ChatSidebar */}
            {hasChat && <ChatSidebar
                roomId={roomId}
                currentUserId={user?.id ?? ''}
                messages={messages}
                typingUsers={typingUsers} // stored chats only
                sendMessage={sendMessage}
                editMessage={editMessage}
                deleteMessage={deleteMessage}
                pinned={pinned}
                pinMessage={pinMessage}
                respond={respondToCard}
                react={reactTo}
                nameOf={nameOf}
                reminders={isGroup ? groupChat.reminders : undefined}
                remind={isGroup && !group?.zeroKnowledge ? remind : undefined}
                memberNames={participants.map(p => p.name || nameOf(p.identity))}
                mentionables={mentionables}
                cardKinds={isGroup ? ['event', 'when', 'checklist', 'random', 'countdown'] : ['checklist', 'random', 'countdown']}
                ensureLoaded={isGroup ? groupChat.loadUntil : undefined}
                loadOlderPage={isGroup ? groupChat.loadOlderPage : undefined}
                unreadFrom={isGroup ? (groupChat.unreadFrom ?? null) : null}
                unreadPending={isGroup && chatOpen && groupChat.unreadFrom === undefined}
                sendTyping={sendTyping}
                banner={changedKeys && <KeyBanner {...changedKeys} />}
                connected={chatConnected}
                isOpen={chatOpen}
                onToggle={() => setChatOpen(o => !o)}
                unreadCount={unread}
                onRead={handleRead}
                width={chatSidebarWidth}
                onWidthChange={setChatSidebarWidth}
                forceCompact={isCompact}
                isDark={isDark}
                fileTransfers={transfers}
                onSendFile={fileUnavailable ? undefined : handleSendFile}
                fileUnavailable={fileUnavailable}
                maxFileSize={maxFileSize}
                title={isGroup ? 'Group Chat' : undefined}
                persistent={isGroup}
                storageNote={group ? storageNote(group) : undefined}
                unavailableText={chatUnavailable}
                hasOlder={isGroup && groupChat.hasMore}
                loadingOlder={groupChat.loadingOlder}
                onLoadOlder={groupChat.loadOlder}
                onShowEncryption={() => { e2eeFromChat.current = true; setShowE2EE(true); }}
                encryptionWarning={keyWarnings.length > 0}
            />}

            <button
                onClick={() => requestLeave('/dashboard')}
                className="shrink-0 flex items-center bg-primary/90 hover:bg-primary border border-primary/60 text-white rounded-2xl px-3 py-2.5 sm:px-4 sm:py-2.5 text-sm font-medium transition-all duration-150 backdrop-blur-md shadow-sm"
            >
                <LogOut className="w-4 h-4" />
                <span className={`topbar-btn-inner ${isCompact ? 'topbar-btn-inner--compact' : ''}`}>Leave</span>
            </button>
        </div>
        </>
    );
}
