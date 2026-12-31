import { hasKeyboard } from '@/lib/push-to-talk';
import { useState, useEffect, useCallback, useRef } from 'react';
import { useRouter } from '@/lib/router';
import { useShallow } from '@/lib/store';
import { useAuthStore } from '@/store/useAuthStore';
import { useSettingsStore } from '@/store/useSettingsStore';
import { useWindowWidth, useThemeBackground, usePreventTabClose, useKeepScreenOn, useRightPanelLayout } from '@/hooks/useRoomHooks';
import { useSecureRoom } from '@/hooks/useSecureRoom';
import { useParams } from '@/lib/router';
import { DisconnectReason } from 'livekit-client';
import {
    LiveKitRoom,
    KeyManagerProvider,
    RoomAudioRenderer,
} from '@/lib/livekit-react';
import { ChevronUp } from '@/lib/icons';
import { playSound } from '@/lib/sounds';
import { FriendsSidebarWithPresence } from '@/components/room/FriendsSidebarWithPresence';
import { showRoomToast, type RoomToastMessage } from '@/components/room/roomToast';
import { useRoomBuilder } from '@/hooks/useRoomBuilder';
import { useRoomCalls } from '@/hooks/useRoomCalls';
import { RoomInviteBanner } from '@/components/RoomInviteBanner';
import { useFriends } from '@/components/FriendsProvider';
import { useFriendsStore } from '@/store/useFriendsStore';
import { useLeaveGuardStore } from '@/store/useLeaveGuardStore';
import { AutoStartAudio } from '@/components/room/AutoStartAudio';
import { useUIStore } from '@/store/useUIStore';
import { RoomModals } from '@/components/room/RoomModals';
import { DevicesSource } from '@/hooks/useDevices';
import { useRoomDevices } from '@/hooks/useRoomDevices';
import { CallPeopleBridge } from '@/components/room/CallPeopleBridge';
import { DirectChatPanel } from '@/components/direct/DirectChatPanel';
import { RoomTopbar } from '@/components/room/RoomTopbar';
import { VideoConferenceView } from '@/components/room/VideoConferenceView';
import { RoomEffects } from '@/components/room/RoomEffects';
import { DevInfoOverlay } from '@/components/room/DevInfoOverlay';
import { ConnectionError } from '@/components/room/ConnectionError';
import { SecureContextWarning } from '@/components/room/SecureContextWarning';
import { LeaveConfirmModal } from '@/components/room/LeaveConfirmModal';
import { AddAndCallModal } from '@/components/room/AddAndCallModal';
import { CustomControlBar } from '@/components/room/CustomControlBar';
import { ReactionsProvider } from '@/components/room/Reactions';
import { WeakConnectionNotice } from '@/components/room/ConnectionQuality';
import { KeyChangeWarning } from '@/components/room/EncryptionSidebar';
import { MediaErrorNotice } from '@/components/room/MediaErrorNotice';
import { EncryptionErrorNotice } from '@/components/room/EncryptionErrorNotice';
import { SecurityCheckOverlay } from '@/components/room/SecurityCheckOverlay';
import { useCallStore } from '@/store/useCallStore';
import { leaveAsGuest } from '@/lib/guest';
import { MiniCallChrome, useMiniFrame } from '@/components/call/MiniCall';



// ─── Page ─────────────────────────────────────────────────────────────────────
/**
 * The call. Rendered by <CallHost> for the whole app, not by the route: on
 * /room/:id it fills the page, elsewhere (`mini`) it stays connected and is
 * shown minimised.
 */
export default function RoomPage({ mini = false }: { mini?: boolean }) {
    const router = useRouter();
    const endCall = useCallStore(s => s.endCall);
    const miniRef = useRef(mini);
    miniRef.current = mini;
    const frame = useMiniFrame(mini);
    const { user, isGuest, isLoading: authLoading } = useAuthStore(
        useShallow(s => ({
            user: s.user,
            isGuest: !!s.guestRoomId,
            isLoading: s.isLoading
        }))
    );
    const { activate: activateGuard, deactivate: deactivateGuard, pendingTarget, requestLeave, cancelLeave, confirmLeave: storeConfirmLeave } = useLeaveGuardStore(
        useShallow(s => ({
            activate: s.activate,
            deactivate: s.deactivate,
            pendingTarget: s.pendingTarget,
            requestLeave: s.requestLeave,
            cancelLeave: s.cancelLeave,
            confirmLeave: s.confirmLeave
        }))
    );
    const [isSecureContext, setIsSecureContext] = useState<boolean | null>(null);
    const [mounted, setMounted] = useState(false);
    const windowWidth = useWindowWidth(1200);
    const { roomId } = useParams<{ roomId: string }>();

    // ── Chat state ────────────────────────────────────────────────────────────
    const soundsEnabled = useSettingsStore(s => s.soundsEnabled);
    const videoQuality = useSettingsStore(s => s.videoQuality);
    const showDevInfo = useSettingsStore(s => s.showDevInfo);
    const controlBarVisible = useSettingsStore(s => s.controlBarVisible);
    const autoHideControlBar = useSettingsStore(s => s.autoHideControlBar);
    const screenShareFps = useSettingsStore(s => s.screenShareFps);
    const theme = useSettingsStore(s => s.theme);
    const hydrated = useSettingsStore(s => s.hydrated);
    const setControlBarVisible = useSettingsStore(s => s.setControlBarVisible);

    // UI Store access
    const {
        chatOpen, setChatOpen, chatSidebarWidth,
        e2eeOpen, setE2eeOpen,
        groupSettingsOpen, setGroupSettingsOpen,
        effectsOpen, directPanelOpen,
        setUnread,
        friendsSidebarOpen, setFriendsSidebarOpen,
        isRoomOpen: uiIsRoomOpen, setIsRoomOpen: setUiIsRoomOpen,
        setShowFriendsModal,
        setShowSettings
    } = useUIStore(useShallow(s => ({
        chatOpen: s.chatOpen,
        setChatOpen: s.setChatOpen,
        chatSidebarWidth: s.chatSidebarWidth,
        e2eeOpen: s.e2eeOpen,
        setE2eeOpen: s.setE2eeOpen,
        groupSettingsOpen: s.groupSettingsOpen,
        setGroupSettingsOpen: s.setGroupSettingsOpen,
        effectsOpen: s.effectsOpen,
        directPanelOpen: !!s.directChatId && s.directChatAt === 'panel',
        setUnread: s.setUnread,
        friendsSidebarOpen: s.friendsSidebarOpen,
        setFriendsSidebarOpen: s.setFriendsSidebarOpen,
        isRoomOpen: s.isRoomOpen,
        setIsRoomOpen: s.setIsRoomOpen,
        setShowFriendsModal: s.setShowFriendsModal,
        setShowSettings: s.setShowSettings
    })));

    const handleShowToast = useCallback(
        (msg: RoomToastMessage) => showRoomToast(msg, { openChat: () => setChatOpen(true), openSettings: () => setShowSettings(true) }),
        [setChatOpen, setShowSettings],
    );

    // Friends state & socket
    const incomingRequests = useFriendsStore(s => s.incomingRequests);
    const { sendRoomInvite, toggleRoomOpen, initiateCall } = useFriends();
    const isDark = mounted ? (theme === 'dark' || (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)) : (theme === 'dark');

    // Not signed in → login, then come back.
    useEffect(() => {
        if (mounted && !authLoading && !user) {
            endCall();
            // A guest's visit ended: the guest page says why.
            if (useAuthStore.getState().guestEnded) router.replace('/guest');
            else router.push('/login?redirect=' + encodeURIComponent(window.location.pathname));
        }
    }, [mounted, authLoading, user, router]);

    useThemeBackground(theme, !mini);
    const { buildRoom, devicesReady } = useRoomBuilder(hydrated, videoQuality, screenShareFps);

    const { room, keyManager, livekitToken, serverUrl, roomName, error: roomError, retry, connectFailed, rejoin } =
        useSecureRoom(roomId, mounted && hydrated && devicesReady && !!user, buildRoom);
    usePreventTabClose(!!livekitToken);
    useKeepScreenOn(!!livekitToken);
    const humanReadableRoomName = roomName || 'Call';

    const {
        roomKind, group, handleInviteFriend, handleCallFriend, callDisabledReason,
        addAndCall, setAddAndCall, addingToGroup, confirmAddAndCall,
    } = useRoomCalls(roomId, sendRoomInvite, initiateCall);

    const handleToggleOpenRoom = useCallback((isOpen: boolean) => {
        setUiIsRoomOpen(isOpen);
        toggleRoomOpen(roomId, isOpen);
    }, [toggleRoomOpen, roomId, setUiIsRoomOpen]);

    const controlBarTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    useEffect(() => {
        setControlBarVisible(true);
        activateGuard();
        setUnread(0);
        return () => { 
            deactivateGuard(); 
            setUnread(0);
            setGroupSettingsOpen(false); // belongs to this room's group
            useUIStore.setState({ mutedForMe: {} });
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [roomId]);

    // Auto-hide control bar after 4s of inactivity
    useEffect(() => {
        if (!autoHideControlBar || !controlBarVisible) return;

        if (controlBarTimerRef.current) clearTimeout(controlBarTimerRef.current);
        controlBarTimerRef.current = setTimeout(() => setControlBarVisible(false), 4000);

        return () => {
            if (controlBarTimerRef.current) clearTimeout(controlBarTimerRef.current);
        };
    }, [autoHideControlBar, controlBarVisible, setControlBarVisible]);

    const handleIncomingFile = useCallback((fileName: string, senderName: string) => {
        if (!chatOpen) {
            setUnread(u => u + 1);
            handleShowToast({
                id: `file-toast-${Date.now()}`,
                name: senderName,
                text: `📁 Sent a file: ${fileName}`
            });
        }
    }, [chatOpen, setUnread, handleShowToast]);

    useEffect(() => { setMounted(true); }, []);
    useEffect(() => {
        const isSecure = typeof window !== 'undefined' && (window.isSecureContext || !!navigator.mediaDevices);
        setIsSecureContext(isSecure);
    }, []);

    // Chat, encryption details, group settings and camera effects share the right-hand panel
    // (one at a time). If the room would get too narrow next to it, the panel
    // covers the whole width and the room keeps its full size behind it.
    const rightPanelOpen = chatOpen || e2eeOpen || groupSettingsOpen || effectsOpen || directPanelOpen;
    const rightPanel = useRightPanelLayout(chatSidebarWidth);
    const roomPadding = rightPanelOpen && !rightPanel.full ? rightPanel.width : 0;
    // Desktop: the friends sidebar sits at the left (collapsible, like on the dashboard).
    const sidebarCollapsed = useFriendsStore(s => s.isSidebarCollapsed);
    const sidebarWidth = windowWidth >= 640 && !isGuest ? (sidebarCollapsed ? 40 : 260) : 0;
    const isCompact = windowWidth - roomPadding - sidebarWidth < 700;



    const handleConfirmLeave = useCallback(() => {
        if (soundsEnabled) {
            playSound('leave');
        }

        const target = storeConfirmLeave();
        if (target) {
            // Delay the actual navigation by 400ms to allow the LiveKit disconnected 
            // 'leave' sound effect to finish playing before the page unmounts
            setTimeout(() => {
                if (useAuthStore.getState().guestRoomId) {
                    void leaveAsGuest();
                    return;
                }
                endCall();
                router.push(target);
            }, 400);
        }
    }, [storeConfirmLeave, router, soundsEnabled, endCall]);

    /** Leaves without asking: there is no call to lose yet. */
    const leaveNow = useCallback(() => {
        if (useAuthStore.getState().guestRoomId) {
            void leaveAsGuest();
            return;
        }
        endCall();
        router.push('/dashboard');
    }, [endCall, router]);

    // Minimised: close everything that belongs to the full room view.
    useEffect(() => {
        if (!mini) return;
        const ui = useUIStore.getState();
        ui.setChatOpen(false);
        ui.setE2eeOpen(false);
        ui.setGroupSettingsOpen(false);
        ui.setEffectsOpen(false);
        ui.setFriendsSidebarOpen(false);
        cancelLeave();
    }, [mini, cancelLeave]);

    // A minimised call that fails (removed from the group, room deleted…) just ends.
    useEffect(() => {
        if (mini && roomError) endCall();
    }, [mini, roomError, endCall]);


    // Escape key closes the right-hand panel (chat or encryption details)
    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key !== 'Escape' || miniRef.current) return;
            const ui = useUIStore.getState(); // current state, not the last render's
            if (ui.chatOpen) setChatOpen(false);
            if (ui.e2eeOpen) setE2eeOpen(false);
            if (ui.groupSettingsOpen) setGroupSettingsOpen(false);
            if (ui.effectsOpen) ui.setEffectsOpen(false);
        };
        document.addEventListener('keydown', handleKeyDown);
        return () => document.removeEventListener('keydown', handleKeyDown);
    }, [setChatOpen, setE2eeOpen, setGroupSettingsOpen]);

    if (roomError) {
        if (mini) return null;
        return <ConnectionError reason={roomError} onRetry={retry} />;
    }

    if (isSecureContext === null || authLoading || !mounted || !hydrated) {
        if (mini) return null;
        return (
            <div className="flex-1 flex items-center justify-center min-h-[50vh]">
                <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary"></div>
            </div>
        );
    }

    if (!user) return null;

    if (isSecureContext === false) {
        return mini ? null : <SecureContextWarning />;
    }

    return (
        <>
        <div
            data-mini-call={mini ? '' : undefined}
            className={frame.className}
            style={mini ? frame.style : { paddingRight: `${roomPadding}px`, paddingLeft: `${sidebarWidth}px` }}
        >
            {room && keyManager && (
            <KeyManagerProvider value={keyManager}>
            <LiveKitRoom
                room={room}
                video={false}
                audio={true}
                startMuted={useSettingsStore.getState().pushToTalk && hasKeyboard()}
                token={livekitToken || undefined}
                serverUrl={serverUrl}
                data-lk-theme="default"
                style={{ height: '100%', width: '100%', background: 'transparent', position: 'relative' }}
                onError={connectFailed}
                onDisconnected={reason => {
                    const auth = useAuthStore.getState();
                    if (auth.guestRoomId && reason === DisconnectReason.CLIENT_INITIATED) {
                        // LiveKit hangs up when the page is about to unload. A reload must
                        // not end a guest's only visit; if the page stays, connect again.
                        setTimeout(retry, 3000);
                        return;
                    }
                    if (auth.guestRoomId) {
                        void leaveAsGuest();
                        return;
                    }
                    endCall();
                    if (!auth.user) return; // signed out, or the guest visit ended
                    if (!miniRef.current) router.push('/dashboard');
                }}
            >
                <ReactionsProvider>
                {/* Media: stays mounted (and audible) in every view */}
                <AutoStartAudio />
                <RoomEffects />
                {/* The grid stays mounted while minimised (per-person volume, sounds). */}
                <div data-tile-root className={mini ? 'hidden' : 'contents'}>
                    <VideoConferenceView />
                </div>
                <RoomAudioRenderer />
                <CallPeopleBridge joined={!!livekitToken} roomId={roomId} onInvite={handleInviteFriend} onCall={handleCallFriend} disabledReason={callDisabledReason} />
                {!mini && !isGuest && <DirectChatPanel at="panel" />}
                {mini && <MiniCallChrome roomName={humanReadableRoomName} />}

                {/* Full room view only. Kept mounted while minimised (chat, file transfers). */}
                <div className={mini ? 'hidden' : 'contents'}>
                {/* Top bar */}
                <RoomTopbar
                    roomId={roomId}
                    roomName={roomName}
                    user={user}
                    incomingRequests={incomingRequests}
                    handleToggleOpenRoom={handleToggleOpenRoom}
                    isCompact={isCompact}
                    isDark={isDark}
                    requestLeave={requestLeave}
                    onIncomingFileTransfer={handleIncomingFile}
                    handleShowToast={handleShowToast}
                />
                <SecurityCheckOverlay onRetry={retry} onLeave={leaveNow} />
                {/* Notices below the room's button row (centred on the room, not the window) */}
                <div className="absolute top-12 left-1/2 -translate-x-1/2 z-(--z-room-notice) flex flex-col items-center gap-2 pointer-events-none">
                    <KeyChangeWarning />
                    <EncryptionErrorNotice onReconnect={rejoin} />
                    <MediaErrorNotice />
                    <WeakConnectionNotice />
                </div>
                {showDevInfo && <DevInfoOverlay />}

                <DevicesSource.Provider value={useRoomDevices}>
                    <RoomModals />
                </DevicesSource.Provider>

                {/* Collapsible control bar */}
                {controlBarVisible ? (
                    <div
                        className={`absolute bottom-4 left-1/2 -translate-x-1/2 z-(--z-room-ui) transition-opacity duration-200 ${rightPanelOpen && rightPanel.full ? 'opacity-0 pointer-events-none' : ''}`}
                        onMouseEnter={() => {
                            if (autoHideControlBar && controlBarTimerRef.current) {
                                clearTimeout(controlBarTimerRef.current);
                                controlBarTimerRef.current = null;
                            }
                        }}
                        onMouseLeave={() => {
                            if (autoHideControlBar) {
                                if (controlBarTimerRef.current) clearTimeout(controlBarTimerRef.current);
                                controlBarTimerRef.current = setTimeout(() => setControlBarVisible(false), 4000);
                            }
                        }}
                    >
                        <CustomControlBar showLabels={windowWidth - roomPadding - sidebarWidth >= 960} />
                    </div>
                ) : (
                    <button
                        onClick={() => setControlBarVisible(true)}
                        className={`absolute bottom-3 left-1/2 -translate-x-1/2 z-(--z-room-ui) bg-glass hover:bg-surface backdrop-blur-md border border-glass-line rounded-full shadow-lg p-2 transition-all duration-200 hover:scale-105 ${rightPanelOpen && rightPanel.full ? 'opacity-0 pointer-events-none' : ''}`}
                        title="Show controls"
                    >
                        <ChevronUp className="w-4 h-4 text-text-main" />
                    </button>
                )}

                {/* Friends sidebar, desktop: docked at the left, collapses to a thin strip */}
                {!isGuest && <div className="hidden sm:block fixed left-0 top-(--header-height) bottom-0 z-(--z-panel) [&_.friends-sidebar]:!static [&_.friends-sidebar]:!h-full">
                    <FriendsSidebarWithPresence
                        roomId={roomId}
                        isRoomOpen={uiIsRoomOpen}
                        onInvite={handleInviteFriend}
                        onOpenRequests={() => setShowFriendsModal(true)}
                        onToggleOpen={roomKind === 'group' ? undefined : handleToggleOpenRoom}
                        onCall={handleCallFriend}
                        callDisabledReason={callDisabledReason}
                    />
                </div>}

                {/* Friends Sidebar, phones — toggle overlay (inside LiveKitRoom for context) */}
                {friendsSidebarOpen && !isGuest && (
                    <div className="sm:hidden">
                        {/* Invisible backdrop to capture outside clicks */}
                        <div
                            className="fixed inset-0 z-(--z-room-ui) bg-transparent"
                            onClick={() => setFriendsSidebarOpen(false)}
                        />
                        {/* Wrapper with !static and !h-full to prevent Mobile Safari from shifting the sticky sidebar upwards and hiding its header */}
                        <div className="fixed top-(--header-height) left-0 bottom-0 z-(--z-panel) [&_.friends-sidebar]:!static [&_.friends-sidebar]:!h-full">
                            <FriendsSidebarWithPresence
                                roomId={roomId}
                                isRoomOpen={uiIsRoomOpen}
                                onInvite={handleInviteFriend}
                                onOpenRequests={() => setShowFriendsModal(true)}
                                onClose={() => setFriendsSidebarOpen(false)}
                                onToggleOpen={roomKind === 'group' ? undefined : handleToggleOpenRoom}
                                onCall={handleCallFriend}
                                callDisabledReason={callDisabledReason}
                            />
                        </div>
                    </div>
                )}
                </div>
                </ReactionsProvider>
            </LiveKitRoom>
            </KeyManagerProvider>
            )}


            {/* Room Invite Banner */}
            {!mini && <RoomInviteBanner />}

            {/* Leave confirmation modal overlay */}
            <AddAndCallModal
                person={addAndCall?.name ?? null}
                groupName={group?.name ?? ''}
                busy={addingToGroup}
                onCancel={() => setAddAndCall(null)}
                onConfirm={confirmAddAndCall}
            />
            <LeaveConfirmModal
                isOpen={!!pendingTarget}
                onCancel={cancelLeave}
                onConfirm={handleConfirmLeave}
            />

            {/* Toast Notifications are now handled via react-hot-toast (top-center) */}
        </div>
        </>
    );
}
