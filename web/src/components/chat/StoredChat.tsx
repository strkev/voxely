import React, { useCallback, useEffect, useMemo } from 'react';
import { ChatSidebar } from '@/components/ChatSidebar';
import { storageNote } from '@/components/chat/ChatPrivacy';
import { fromGroupMessage } from '@/components/chat/utils';
import { useGroupChat } from '@/hooks/useGroupChat';
import type { ChatMessage } from '@/components/room/RoomTopbar';
import type { ChatExtras } from '@/lib/e2ee/group-chat';
import { toast } from '@/lib/toast';
import { useAuthStore } from '@/store/useAuthStore';
import type { Group } from '@/store/useGroupsStore';
import { useSettingsStore } from '@/store/useSettingsStore';
import { useUIStore } from '@/store/useUIStore';

const showError = (err: string | null) => {
    if (err) toast.error(err);
};

/**
 * The stored chat of a group or of two friends in the chat panel. (In a group
 * room the room's own chat panel shows it, see RoomTopbar.)
 */
export function StoredChat({ chat: group, title, onClose, onJoinRoom, memberNames, ...panel }: {
    chat: Group;
    title: string;
    onClose: () => void;
    onJoinRoom?: () => void;
    memberNames?: string[];
    fill?: boolean;
    heading?: React.ReactNode;
    headerActions?: React.ReactNode;
    sidePanel?: React.ReactNode;
}) {
    const user = useAuthStore(s => s.user);
    const width = useUIStore(s => s.chatSidebarWidth);
    const setWidth = useUIStore(s => s.setChatSidebarWidth);
    const theme = useSettingsStore(s => s.theme);
    const isDark = theme === 'dark' || (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    const direct = group.kind === 'direct';

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !document.querySelector('[data-popover-open]') && onClose();
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [onClose]);

    const chat = useGroupChat(group.id, user?.id, true);

    const nameOf = useCallback((id: string) => group.members.find(m => m.id === id)?.name ?? (direct ? 'Someone' : 'Former member'), [group.members, direct]);
    // With two people there is nobody to point at.
    const mentionables = useMemo(() => (direct ? [] : group.members.map(m => ({ id: m.id, name: m.name }))), [group.members, direct]);
    const messages = useMemo<ChatMessage[]>(
        () => chat.messages.map(m => fromGroupMessage(m, { responses: chat.responses, myId: user?.id ?? '', nameOf })),
        [chat.messages, chat.responses, user?.id, nameOf],
    );
    const pinned = useMemo<ChatMessage[]>(() => chat.pins.map(m => fromGroupMessage(m)), [chat.pins]);
    const { send, edit, remove, pin, respond, remind } = chat;
    const respondToCard = useCallback((id: string, data: Record<string, unknown> | null) => void respond(id, data).then(showError), [respond]);
    const setReminder = useCallback((id: string, kind: 'event' | 'countdown', at: Date | null) => void remind(id, kind, at).then(showError), [remind]);
    const pinMessage = useCallback((id: string, on: boolean) => void pin(id, on).then(showError), [pin]);
    const editMessage = useCallback((id: string, text: string) => void edit(id, text).then(showError), [edit]);
    const deleteMessage = useCallback((id: string) => void remove(id).then(showError), [remove]);
    const sendMessage = useCallback((text: string, extras?: ChatExtras) => send(text, extras).then(err => {
        showError(err);
        return !err;
    }), [send]);

    if (!user) return null;

    let unavailable: string | undefined;
    if (chat.status === 'no-keys') unavailable = 'Sign out and sign in again to unlock your encrypted chats on this device.';
    else if (chat.status === 'error') unavailable = chat.error ?? 'The chat could not be loaded.';

    return (
        <ChatSidebar
            roomId={group.id}
            currentUserId={user.id}
            messages={messages}
            sendMessage={sendMessage}
            editMessage={editMessage}
            deleteMessage={deleteMessage}
            pinned={pinned}
            pinMessage={pinMessage}
            respond={respondToCard}
            nameOf={nameOf}
            reminders={chat.reminders}
            remind={group.zeroKnowledge ? undefined : setReminder}
            onJoinRoom={onJoinRoom}
            memberNames={memberNames ?? group.members.map(m => m.name)}
            mentionables={mentionables}
            fileUnavailable={direct ? 'Only in a call – call to send files' : 'Only in a call – join it to send files'}
            cardKinds={['event', 'when', 'checklist', 'random', 'countdown']}
            ensureLoaded={chat.loadUntil}
            loadOlderPage={chat.loadOlderPage}
            unreadFrom={chat.unreadFrom ?? null}
            unreadPending={chat.unreadFrom === undefined}
            connected={chat.status === 'ready'}
            isOpen
            onToggle={onClose}
            unreadCount={0}
            onRead={() => {}}
            isDark={isDark}
            width={width}
            onWidthChange={setWidth}
            title={title}
            persistent
            storageNote={storageNote(group)}
            unavailableText={unavailable}
            hasOlder={chat.hasMore}
            loadingOlder={chat.loadingOlder}
            onLoadOlder={chat.loadOlder}
            showToggle={false}
            {...panel}
        />
    );
}
