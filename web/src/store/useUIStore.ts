import { create } from '@/lib/store';

export type SettingsTab = 'devices' | 'interface' | 'sounds' | 'profile' | 'account' | 'security';

interface UIState {
    // Sidebar
    friendsSidebarOpen: boolean;
    setFriendsSidebarOpen: (open: boolean | ((prev: boolean) => boolean)) => void;
    
    // Modals
    showFriendsModal: boolean;
    setShowFriendsModal: (show: boolean) => void;
    showSettings: boolean;
    setShowSettings: (show: boolean) => void;
    settingsTab: SettingsTab;
    setSettingsTab: (tab: SettingsTab) => void;
    
    // Chat
    isRoomOpen: boolean;
    setIsRoomOpen: (open: boolean) => void;
    /** 'room' | 'call' | 'group' of the room the user is in. */
    roomKind: string;
    setRoomKind: (kind: string) => void;
    /** The safety-number panel in the room. */
    e2eeOpen: boolean;
    setE2eeOpen: (open: boolean) => void;
    /** Group chat opened on the dashboard (without joining the voice room). */
    groupChatId: string | null;
    setGroupChatId: (id: string | null) => void;
    /** 1:1 chat on screen: over the dashboard ("page"), or in the room's right-hand panel. */
    directChatId: string | null;
    directChatAt: DirectChatPlace;
    setDirectChatId: (id: string | null, at?: DirectChatPlace) => void;
    /** Camera effects panel (background blur / image) with a live preview. */
    effectsOpen: boolean;
    setEffectsOpen: (open: boolean | ((prev: boolean) => boolean)) => void;
    /** The group's settings panel in a group room. */
    groupSettingsOpen: boolean;
    setGroupSettingsOpen: (open: boolean | ((prev: boolean) => boolean)) => void;
    chatOpen: boolean;
    setChatOpen: (open: boolean | ((prev: boolean) => boolean)) => void;
    chatSidebarWidth: number;
    setChatSidebarWidth: (width: number) => void;
    /** Muted only for this user, during this call: "<user id>-<track source>". */
    mutedForMe: Record<string, boolean>;
    setMutedForMe: (key: string, muted: boolean) => void;
    unread: number;
    setUnread: (count: number | ((prev: number) => number)) => void;
}

export type DirectChatPlace = 'page' | 'panel';

/** The panels that share the right side of a room. */
const NO_PANEL = { chatOpen: false, e2eeOpen: false, groupSettingsOpen: false, effectsOpen: false, directChatId: null };

export const useUIStore = create<UIState>((set) => ({
    friendsSidebarOpen: false,
    setFriendsSidebarOpen: (open) => set((state) => ({ 
        friendsSidebarOpen: typeof open === 'function' ? open(state.friendsSidebarOpen) : open 
    })),
    
    showFriendsModal: false,
    setShowFriendsModal: (show) => set({ showFriendsModal: show }),
    
    showSettings: false,
    setShowSettings: (show) => set({ showSettings: show }),
    
    settingsTab: 'devices',
    setSettingsTab: (tab) => set({ settingsTab: tab }),
    
    isRoomOpen: false,
    setIsRoomOpen: (open) => set({ isRoomOpen: open }),
    roomKind: 'room',
    setRoomKind: (kind) => set({ roomKind: kind }),
    // Chats, encryption details, group settings and camera effects share the right-hand panel:
    // opening one closes the others.
    e2eeOpen: false,
    setE2eeOpen: (open) => set(open ? { ...NO_PANEL, e2eeOpen: true } : { e2eeOpen: false }),
    groupChatId: null,
    setGroupChatId: (id) => set(id ? { groupChatId: id, directChatId: null } : { groupChatId: null }),
    directChatId: null,
    directChatAt: 'page',
    setDirectChatId: (id, at = 'page') => set(id ? { ...NO_PANEL, groupChatId: null, directChatId: id, directChatAt: at } : { directChatId: null }),
    effectsOpen: false,
    setEffectsOpen: (open) => set((state) => {
        const next = typeof open === 'function' ? open(state.effectsOpen) : open;
        return next ? { ...NO_PANEL, effectsOpen: true } : { effectsOpen: false };
    }),
    groupSettingsOpen: false,
    setGroupSettingsOpen: (open) => set((state) => {
        const next = typeof open === 'function' ? open(state.groupSettingsOpen) : open;
        return next ? { ...NO_PANEL, groupSettingsOpen: true } : { groupSettingsOpen: false };
    }),
    chatOpen: false,
    setChatOpen: (open) => set((state) => {
        const next = typeof open === 'function' ? open(state.chatOpen) : open;
        return next ? { ...NO_PANEL, chatOpen: true } : { chatOpen: false };
    }),
    chatSidebarWidth: 320,
    setChatSidebarWidth: (width) => set({ chatSidebarWidth: width }),
    mutedForMe: {},
    setMutedForMe: (key, muted) => set((state) => ({ mutedForMe: { ...state.mutedForMe, [key]: muted } })),
    unread: 0,
    setUnread: (unread) => set((state) => ({
        unread: typeof unread === 'function' ? (unread as (prev: number) => number)(state.unread) : unread
    })),
}));
