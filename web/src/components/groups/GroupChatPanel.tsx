import React, { useCallback, useEffect, useMemo } from 'react';
import { ChatSidebar } from '@/components/ChatSidebar';
import type { ChatMessage } from '@/components/room/RoomTopbar';
import { useGroupChat } from '@/hooks/useGroupChat';
import { useAuthStore } from '@/store/useAuthStore';
import { useGroupsStore } from '@/store/useGroupsStore';
import { useUIStore } from '@/store/useUIStore';
import { useSettingsStore } from '@/store/useSettingsStore';
import { toast } from '@/lib/toast';
import type { ChatExtras } from '@/lib/e2ee/group-chat';
import { fromGroupMessage } from '@/components/chat/utils';
import { useRouter } from '@/lib/router';

/**
 * A group's chat on the dashboard, without joining the voice room. Only for
 * members: the panel opens for groups in the user's list, and the server
 * checks membership on every chat request.
 */
export function GroupChatPanel() {
    const groupId = useUIStore(s => s.groupChatId);
    const setGroupChatId = useUIStore(s => s.setGroupChatId);
    const width = useUIStore(s => s.chatSidebarWidth);
    const setWidth = useUIStore(s => s.setChatSidebarWidth);
    const group = useGroupsStore(s => s.groups.find(g => g.id === groupId));
    const loaded = useGroupsStore(s => s.loaded);
    const user = useAuthStore(s => s.user);
    const router = useRouter();
    const theme = useSettingsStore(s => s.theme);
    const isDark = theme === 'dark' || (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);

    const close = useCallback(() => setGroupChatId(null), [setGroupChatId]);
    // Not (or no longer) a member: nothing to show.
    useEffect(() => {
        if (groupId && loaded && !group) close();
    }, [groupId, loaded, group, close]);
    useEffect(() => {
        if (!groupId) return;
        const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [groupId, close]);

    const chat = useGroupChat(group ? group.id : null, user?.id, !!group);

    const nameOf = useCallback((id: string) => group?.members.find(m => m.id === id)?.name ?? 'Former member', [group]);
    const mentionables = useMemo(() => (group?.members ?? []).map(m => ({ id: m.id, name: m.name })), [group?.members]);
    const messages = useMemo<ChatMessage[]>(
        () => chat.messages.map(m => fromGroupMessage(m, { responses: chat.responses, myId: user?.id ?? '', nameOf })),
        [chat.messages, chat.responses, user?.id, nameOf],
    );
    const pinned = useMemo<ChatMessage[]>(() => chat.pins.map(m => fromGroupMessage(m)), [chat.pins]);
    const { send, edit, remove, pin, respond, remind } = chat;
    const respondToCard = useCallback((id: string, data: Record<string, unknown> | null) => {
        void respond(id, data).then(err => { if (err) toast.error(err); });
    }, [respond]);
    const setReminder = useCallback((id: string, kind: 'event' | 'countdown', at: Date | null) => {
        void remind(id, kind, at).then(err => { if (err) toast.error(err); });
    }, [remind]);
    const joinRoom = useCallback(() => {
        if (!groupId) return;
        close();
        router.push(`/room/${groupId}`);
    }, [groupId, close, router]);
    const pinMessage = useCallback((id: string, on: boolean) => {
        void pin(id, on).then(err => { if (err) toast.error(err); });
    }, [pin]);
    const sendMessage = useCallback((text: string, extras?: ChatExtras) => send(text, extras).then(err => {
        if (err) toast.error(err);
        return !err;
    }), [send]);
    const editMessage = useCallback((id: string, text: string) => {
        void edit(id, text).then(err => { if (err) toast.error(err); });
    }, [edit]);
    const deleteMessage = useCallback((id: string) => {
        void remove(id).then(err => { if (err) toast.error(err); });
    }, [remove]);

    if (!group || !user) return null;

    let unavailable: string | undefined;
    if (chat.status === 'no-keys') unavailable = 'Sign out and sign in again to unlock the encrypted group chat on this device.';
    else if (chat.status === 'error') unavailable = chat.error ?? 'The group chat could not be loaded.';

    return (
        <ChatSidebar
            key={group.id}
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
            remind={setReminder}
            onJoinRoom={joinRoom}
            memberNames={group.participants.map(nameOf)}
            mentionables={mentionables}
            fileUnavailable="Only in a call – join it to send files"
            cardKinds={['event', 'when', 'checklist', 'random', 'countdown']}
            ensureLoaded={chat.loadUntil}
            loadOlderPage={chat.loadOlderPage}
            unreadFrom={chat.unreadFrom ?? null}
            unreadPending={chat.unreadFrom === undefined}
            connected={chat.status === 'ready'}
            isOpen
            onToggle={close}
            unreadCount={0}
            onRead={() => {}}
            isDark={isDark}
            width={width}
            onWidthChange={setWidth}
            title={group.name}
            persistent
            unavailableText={unavailable}
            hasOlder={chat.hasMore}
            loadingOlder={chat.loadingOlder}
            onLoadOlder={chat.loadOlder}
            showToggle={false}
        />
    );
}
