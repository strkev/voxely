import { useCallback, useEffect } from 'react';
import { StoredChat } from '@/components/chat/StoredChat';
import { useRouter } from '@/lib/router';
import { useGroupsStore } from '@/store/useGroupsStore';
import { useUIStore } from '@/store/useUIStore';

/**
 * A group's chat on the dashboard: writing and reading without joining the
 * voice room. Members only: the panel opens for groups in the user's list, and
 * the server checks membership on every chat request.
 */
export function GroupChatPanel() {
    const groupId = useUIStore(s => s.groupChatId);
    const setGroupChatId = useUIStore(s => s.setGroupChatId);
    const group = useGroupsStore(s => s.groups.find(g => g.id === groupId));
    const loaded = useGroupsStore(s => s.loaded);
    const router = useRouter();

    const close = useCallback(() => setGroupChatId(null), [setGroupChatId]);
    // Not (or no longer) a member: nothing to show.
    useEffect(() => {
        if (groupId && loaded && !group) close();
    }, [groupId, loaded, group, close]);
    const joinRoom = useCallback(() => {
        close();
        router.push(`/room/${groupId}`);
    }, [groupId, close, router]);

    if (!group) return null;
    return (
        <StoredChat
            key={group.id}
            chat={group}
            title={group.name}
            onClose={close}
            onJoinRoom={joinRoom}
            memberNames={group.participants.map(id => group.members.find(m => m.id === id)?.name ?? 'Former member')}
        />
    );
}
