import { navigate } from '@/lib/router';
import { toast } from '@/lib/toast';
import { useGroupsStore } from '@/store/useGroupsStore';
import { useUIStore, type DirectChatPlace } from '@/store/useUIStore';

/**
 * Opens the 1:1 chat with a friend. "page": over the dashboard (a call goes on
 * minimised); "panel": next to the call.
 */
export async function openDirectChat(friendId: string, where: DirectChatPlace) {
    const { id, error } = await useGroupsStore.getState().openDirect(friendId);
    if (!id) {
        toast.error(error ?? 'Could not open the chat');
        return;
    }
    const ui = useUIStore.getState();
    ui.setFriendsSidebarOpen(false);
    // First leave the room view, so the chat does not flash up next to it.
    if (where === 'page' && location.pathname !== '/dashboard') navigate('/dashboard');
    ui.setDirectChatId(id, where);
}

/** Opens a group or 1:1 chat by its id (from a notification). */
export function openChatById(id: string) {
    const direct = useGroupsStore.getState().directs.some(d => d.id === id);
    const ui = useUIStore.getState();
    if (location.pathname.startsWith('/room/')) {
        if (direct) ui.setDirectChatId(id, 'panel'); // a room's own chat is one click away
    } else if (location.pathname !== '/dashboard') navigate(`/dashboard?chat=${id}`);
    else if (direct) ui.setDirectChatId(id);
    else ui.setGroupChatId(id);
}
