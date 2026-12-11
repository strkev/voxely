import { useCallback, useState } from 'react';
import { useUIStore } from '@/store/useUIStore';
import { useGroupsStore } from '@/store/useGroupsStore';
import { useFriendsStore } from '@/store/useFriendsStore';
import { toast } from '@/lib/toast';

/**
 * Inviting and calling friends into a room. Group rooms only let members in:
 * admins add someone before calling them (confirmed in AddAndCallModal),
 * plain members can only call people already in the group.
 */
export function useRoomCalls(
    roomId: string,
    sendRoomInvite: (friendId: string, roomId: string) => void,
    initiateCall: (friendId: string, roomId: string) => void,
) {
    const roomKind = useUIStore(s => s.roomKind);
    const handleInviteFriend = useCallback((friendId: string) => {
        if (roomKind === 'group') {
            const group = useGroupsStore.getState().groups.find(g => g.id === roomId);
            if (!group?.members.some(m => m.id === friendId)) {
                toast.error('Only group members can join. Add them in the group settings first.');
                return;
            }
        }
        sendRoomInvite(friendId, roomId);
    }, [sendRoomInvite, roomId, roomKind]);

    const group = useGroupsStore(s => (roomKind === 'group' ? s.groups.find(g => g.id === roomId) : undefined));
    const canAddToGroup = group?.myRole === 'owner' || group?.myRole === 'admin';
    const [addAndCall, setAddAndCall] = useState<{ id: string; name: string } | null>(null);
    const [addingToGroup, setAddingToGroup] = useState(false);
    const handleCallFriend = useCallback((friendId: string) => {
        if (group && !group.members.some(m => m.id === friendId)) {
            if (!canAddToGroup) {
                toast.error('Only the group\'s admins can add people.');
                return;
            }
            const friend = useFriendsStore.getState().friends.find(f => f.id === friendId);
            setAddAndCall({ id: friendId, name: friend?.name ?? 'This friend' });
            return;
        }
        initiateCall(friendId, roomId);
    }, [group, canAddToGroup, initiateCall, roomId]);
    const callDisabledReason = useCallback((friendId: string) => {
        if (!group || canAddToGroup || group.members.some(m => m.id === friendId)) return undefined;
        return "Not in this group. Only the group's admins can add people.";
    }, [group, canAddToGroup]);
    const confirmAddAndCall = useCallback(async () => {
        if (!addAndCall) return;
        setAddingToGroup(true);
        const err = await useGroupsStore.getState().addMember(roomId, addAndCall.id);
        setAddingToGroup(false);
        setAddAndCall(null);
        if (err) {
            toast.error(err);
            return;
        }
        initiateCall(addAndCall.id, roomId);
    }, [addAndCall, roomId, initiateCall]);

    return {
        roomKind, group, handleInviteFriend, handleCallFriend, callDisabledReason,
        addAndCall, setAddAndCall, addingToGroup, confirmAddAndCall,
    };
}
