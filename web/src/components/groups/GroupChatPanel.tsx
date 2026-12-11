import React, { useCallback, useEffect, useMemo } from 'react';
import { ChatSidebar } from '@/components/ChatSidebar';
import type { ChatMessage } from '@/components/room/RoomTopbar';
import { useGroupChat } from '@/hooks/useGroupChat';
import { useAuthStore } from '@/store/useAuthStore';
import { useGroupsStore } from '@/store/useGroupsStore';
import { useUIStore } from '@/store/useUIStore';
import { useSettingsStore } from '@/store/useSettingsStore';
import { toast } from '@/lib/toast';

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

    const messages = useMemo<ChatMessage[]>(() => chat.messages.map(m => ({
        id: m.id,
        text: m.text ?? 'This message could not be decrypted.',
        undecryptable: m.text === null,
        timestamp: m.createdAt,
        userId: m.senderId,
        name: m.senderName,
        history: m.history,
    })), [chat.messages]);

    const send = chat.send;
    const sendMessage = useCallback((text: string) => {
        void send(text).then(err => { if (err) toast.error(err); });
    }, [send]);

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
