import React, { useCallback, useEffect, useMemo } from 'react';
import { ChatSidebar } from '@/components/ChatSidebar';
import { storageNote } from '@/components/chat/ChatPrivacy';
import { fromGroupMessage } from '@/components/chat/utils';
import { KeyBanner, useMemberKeys } from '@/components/chat/ContactSafety';
import { useGroupChat } from '@/hooks/useGroupChat';
import { useTyping } from '@/hooks/useTyping';
import type { ChatMessage } from '@/components/room/RoomTopbar';
import type { ContactState } from '@/lib/e2ee/contacts';
import type { ChatExtras } from '@/lib/e2ee/group-chat';
import { toast } from '@/lib/toast';
import { useAuthStore } from '@/store/useAuthStore';
import type { Group } from '@/store/useGroupsStore';
import { useSettingsStore } from '@/store/useSettingsStore';
import { useUIStore } from '@/store/useUIStore';

const showError = (err: string | null) => {
    if (err) toast.error(err);
};

/** What to say when the keys of someone in the chat changed. */
export function keyWarning(keys: Record<string, ContactState>, direct: boolean, nameOf: (id: string) => string): { text: string; blocking: boolean } | null {
    const mismatch = Object.keys(keys).find(id => keys[id] === 'mismatch');
    if (mismatch) {
        return {
            blocking: true,
            text: `${nameOf(mismatch)}'s safety number changed. Nothing is sent until you have checked it${direct ? '' : ' in your chat with them'}.`,
        };
    }
    // In a group that would be too much: new keys also come with a password reset.
    const changed = direct && Object.keys(keys).find(id => keys[id] === 'changed');
    return changed ? { blocking: false, text: `${nameOf(changed)}'s keys changed, for example after a password reset.` } : null;
}

/**
 * The stored chat of a group or of two friends in the chat panel. (In a group
 * room the room's own chat panel shows it, see RoomTopbar.)
 */
export function StoredChat({ chat: group, title, onClose, onJoinRoom, memberNames, onShowSettings, ...panel }: {
    chat: Group;
    title: string;
    onClose: () => void;
    onJoinRoom?: () => void;
    memberNames?: string[];
    /** Opens the chat's settings, with the safety number. */
    onShowSettings?: () => void;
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
    const { typingUsers, sendTyping } = useTyping(group.id, nameOf);
    const keys = useMemberKeys(user?.id, chat.members);
    // With two people there is nobody to point at.
    const mentionables = useMemo(() => (direct ? [] : group.members.map(m => ({ id: m.id, name: m.name }))), [group.members, direct]);
    const messages = useMemo<ChatMessage[]>(
        () => chat.messages.map(m => fromGroupMessage(m, { responses: chat.responses, reactions: chat.reactions, myId: user?.id ?? '', nameOf, members: group.members })),
        [chat.messages, chat.responses, chat.reactions, user?.id, nameOf, group.members],
    );
    const pinned = useMemo<ChatMessage[]>(() => chat.pins.map(m => fromGroupMessage(m)), [chat.pins]);
    const { send, edit, remove, pin, respond, react, remind } = chat;
    const respondToCard = useCallback((id: string, data: Record<string, unknown> | null) => void respond(id, data).then(showError), [respond]);
    const reactTo = useCallback((id: string, emoji: string | null) => void react(id, emoji).then(showError), [react]);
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

    const changed = keyWarning(keys, direct, nameOf);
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
            react={reactTo}
            nameOf={nameOf}
            reminders={chat.reminders}
            typingUsers={typingUsers}
            sendTyping={sendTyping}
            banner={changed && <KeyBanner {...changed} action={onShowSettings && { label: 'Check', run: onShowSettings }} />}
            onShowEncryption={onShowSettings}
            encryptionWarning={!!changed}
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
