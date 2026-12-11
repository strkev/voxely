import React, { useCallback, useEffect } from 'react';
import { Users, Unlock, Lock, LogOut, ImageIcon, ShieldCheck, ShieldAlert } from '@/lib/icons';
import { EncryptionSidebar, useE2EEReady, useKeyWarnings } from '@/components/room/EncryptionSidebar';
import { useLocalParticipant, useChat, useConnectionState } from '@/lib/livekit-react';
import { ConnectionState } from 'livekit-client';
import { ChatSidebar } from '@/components/ChatSidebar';
import { useFileTransfer } from '@/hooks/useFileTransfer';
import { useGroupChat } from '@/hooks/useGroupChat';
import { toast } from '@/lib/toast';
import { GroupSettings } from '@/components/groups/GroupModals';
import { RightPanel } from '@/components/room/RightPanel';
import { CameraEffectsPanel } from '@/components/room/CameraEffectsPanel';
import { useGroupsStore } from '@/store/useGroupsStore';
import { User } from '@/store/useAuthStore';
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
    const chatOpen = useUIStore(s => s.chatOpen);
    const setChatOpen = useUIStore(s => s.setChatOpen);
    const unread = useUIStore(s => s.unread);
    const setUnread = useUIStore(s => s.setUnread);
    const chatSidebarWidth = useUIStore(s => s.chatSidebarWidth);
    const setChatSidebarWidth = useUIStore(s => s.setChatSidebarWidth);
    const isRoomOpen = useUIStore(s => s.isRoomOpen);
    const roomKind = useUIStore(s => s.roomKind);

    const handleRead = React.useCallback(() => {
        if (unread > 0) setUnread(0);
    }, [unread, setUnread]);

    const e2eeReady = useE2EEReady();
    const showE2EE = useUIStore(s => s.e2eeOpen);
    const setShowE2EE = useUIStore(s => s.setE2eeOpen);
    const group = useGroupsStore(s => (roomKind === 'group' ? s.groups.find(g => g.id === roomId) : undefined));
    const showGroupSettings = useUIStore(s => s.groupSettingsOpen);
    const setShowGroupSettings = useUIStore(s => s.setGroupSettingsOpen);
    const closeGroupSettings = useCallback(() => setShowGroupSettings(false), [setShowGroupSettings]);
    const keyWarnings = useKeyWarnings();

    // End-to-end encrypted chat over the LiveKit data channel (gone when the call ends)
    const { send, chatMessages } = useChat();
    const connectionState = useConnectionState();
    const isGroup = roomKind === 'group';
    // Groups keep their chat: stored end-to-end encrypted on the server.
    const groupChat = useGroupChat(isGroup ? roomId : null, user?.id, chatOpen);
    const chatConnected = isGroup ? groupChat.status === 'ready' : connectionState === ConnectionState.Connected;

    const messages = React.useMemo<ChatMessage[]>(() => {
        if (isGroup) {
            return groupChat.messages.map((m) => ({
                id: m.id,
                text: m.text ?? 'This message could not be decrypted.',
                undecryptable: m.text === null,
                timestamp: m.createdAt,
                userId: m.senderId,
                name: m.senderName,
                history: m.history,
            }));
        }
        return chatMessages.map((m) => ({
            id: m.id,
            text: m.message,
            timestamp: new Date(m.timestamp).toISOString(),
            userId: m.from?.identity ?? 'unknown',
            name: m.from?.name ?? 'Unknown',
        }));
    }, [isGroup, groupChat.messages, chatMessages]);

    const sendGroup = groupChat.send;
    const sendMessage = useCallback((text: string) => {
        if (isGroup) {
            void sendGroup(text).then(err => { if (err) toast.error(err); });
            return;
        }
        send(text).catch(err => log.error('send failed', err));
    }, [isGroup, sendGroup, send]);

    let chatUnavailable: string | undefined;
    if (isGroup && groupChat.status === 'no-keys') chatUnavailable = 'Sign out and sign in again to unlock the encrypted group chat on this device.';
    else if (isGroup && groupChat.status === 'error') chatUnavailable = groupChat.error ?? 'The group chat could not be loaded.';

    const lastNotifiedMsgIdRef = React.useRef<string | null>(null);

    useEffect(() => {
        if (messages.length > 0) {
            const lastMsg = messages[messages.length - 1];
            
            // Only process if it's a message from someone else and we haven't processed it yet
            if (!lastMsg.history && lastMsg.userId !== user?.id && lastNotifiedMsgIdRef.current !== lastMsg.id) {
                lastNotifiedMsgIdRef.current = lastMsg.id;
                
                if (!chatOpen) {
                    setUnread(u => u + 1);
                    handleShowToast({
                        id: lastMsg.id,
                        name: lastMsg.name,
                        text: lastMsg.text
                    });
                }
            }
        }
    }, [messages, chatOpen, user?.id, setUnread, handleShowToast]);


    // File transfer via LiveKit data channel
    const { transfers, sendFile, maxFileSize } = useFileTransfer({
        onIncomingTransfer: (t) => {
            if (onIncomingFileTransfer) onIncomingFileTransfer(t.fileName, t.senderName);
        }
    });

    const handleSendFile = useCallback((file: File) => {
        sendFile(file, user?.name ?? 'Anonymous', user?.id ?? '');
    }, [sendFile, user?.name, user?.id]);

    return (
        <>
            <div className="absolute top-4 left-0 right-0 z-(--z-room-ui) flex items-center px-3 sm:px-4 gap-2 sm:gap-3 overflow-visible py-2 -my-2 flex-wrap sm:flex-nowrap">
            {/* Friends toggle button */}
            <button
                onClick={() => setFriendsSidebarOpen(o => !o)}
                aria-label="Friends"
                className="shrink-0 flex items-center bg-glass hover:bg-surface backdrop-blur-md border border-glass-line hover:border-primary/40 rounded-2xl px-3 py-2.5 sm:px-4 sm:py-2.5 text-sm font-medium text-text-main hover:text-primary transition-all duration-150 shadow-sm"
            >
                <div className="relative flex items-center justify-center">
                    <Users className="w-4 h-4" />
                    {incomingRequests.length > 0 && (
                        <span className="absolute -top-1.5 -right-1.5 flex h-[18px] min-w-[18px] px-1 items-center justify-center rounded-full bg-danger-strong text-xs font-bold text-white border border-white/90 sm:border-white shadow-sm pointer-events-none">
                            {incomingRequests.length > 9 ? '9+' : incomingRequests.length}
                        </span>
                    )}
                </div>
                <span className={`topbar-btn-inner ${isCompact ? 'topbar-btn-inner--compact' : ''}`}>Friends</span>
            </button>

            {/* Open Room Status Indicator (groups are members-only, so no toggle) */}
            {roomKind !== 'group' && <button
                onClick={() => handleToggleOpenRoom(!isRoomOpen)}
                title={isRoomOpen ? 'Room is open to friends (click to close)' : 'Room is closed (click to open)'}
                className={`shrink-0 flex items-center justify-center h-[42px] w-[42px] rounded-2xl text-sm font-medium transition-all duration-150 backdrop-blur-md shadow-sm border leading-none ${isRoomOpen ? 'bg-primary/10 hover:bg-primary/20 text-primary border-primary/20 hover:border-primary/40' : 'bg-glass hover:bg-surface text-text-muted hover:text-primary border-glass-line hover:border-primary/40'}`}
            >
                {isRoomOpen ? <Unlock className="w-4 h-4" /> : <Lock className="w-4 h-4" />}
            </button>}

            {/* Group name: opens members and settings */}
            {roomKind === 'group' && (group?.name || roomName) && (
                <button
                    onClick={() => setShowGroupSettings(o => !o)}
                    aria-expanded={showGroupSettings}
                    className={`min-w-0 flex items-center gap-2 h-[42px] px-3.5 rounded-2xl text-sm font-semibold backdrop-blur-md shadow-sm border text-text-main hover:bg-surface hover:border-primary/40 transition-colors ${showGroupSettings ? 'bg-primary/10 border-primary/40' : 'bg-glass border-glass-line'}`}
                    title={`${group?.name || roomName}: members and settings`}
                    aria-label={`Group ${group?.name || roomName}: members and settings`}
                >
                    <Users className="w-4 h-4 shrink-0 text-primary" />
                    <span className="truncate max-w-[10rem] sm:max-w-[16rem]">{group?.name || roomName}</span>
                </button>
            )}
            {/* End-to-end encryption status + safety numbers (right of the group name) */}
            <button
                onClick={() => setShowE2EE(!showE2EE)}
                title={keyWarnings.length > 0
                    ? 'A safety number changed – check it'
                    : e2eeReady ? 'End-to-end encrypted – verify safety numbers' : 'Establishing end-to-end encryption…'}
                aria-label={keyWarnings.length > 0 ? 'Encryption details: a safety number changed' : 'Encryption details'}
                aria-expanded={showE2EE}
                className={`shrink-0 flex items-center justify-center h-[42px] w-[42px] rounded-2xl text-sm font-medium transition-all duration-150 backdrop-blur-md shadow-sm border leading-none bg-glass hover:bg-surface border-glass-line hover:border-primary/40 ${keyWarnings.length > 0 ? 'text-warning' : e2eeReady ? 'text-success' : 'text-text-muted animate-pulse'}`}
            >
                {keyWarnings.length > 0 ? <ShieldAlert className="w-4 h-4" /> : <ShieldCheck className="w-4 h-4" />}
            </button>
            <EncryptionSidebar isOpen={showE2EE} onClose={() => setShowE2EE(false)} />

            {showGroupSettings && group && (
                <RightPanel
                    label={`${group.name}: members and settings`}
                    icon={<Users className="w-4 h-4 shrink-0 text-primary" />}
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
            <ChatSidebar
                roomId={roomId}
                currentUserId={user?.id ?? ''}
                messages={messages}
                typingUsers={[]} // Currently disabled for LiveKit native chat
                sendMessage={sendMessage}
                sendTyping={() => {}} // Disabled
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
                onSendFile={handleSendFile}
                maxFileSize={maxFileSize}
                title={isGroup ? 'Group Chat' : undefined}
                persistent={isGroup}
                unavailableText={chatUnavailable}
                hasOlder={isGroup && groupChat.hasMore}
                loadingOlder={groupChat.loadingOlder}
                onLoadOlder={groupChat.loadOlder}
            />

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
