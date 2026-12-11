import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { useRouter } from '@/lib/router';
import { useShallow } from '@/lib/store';
import { useAuthStore } from '@/store/useAuthStore';
import { useSettingsStore, VIDEO_PRESETS } from '@/store/useSettingsStore';
import { useWindowWidth, useThemeBackground, usePreventTabClose, useRightPanelLayout } from '@/hooks/useRoomHooks';
import { useSecureRoom } from '@/hooks/useSecureRoom';
import { useParams } from '@/lib/router';
import {
    LiveKitRoom,
    KeyManagerProvider,
    RoomAudioRenderer,
    useParticipants,
    useMediaDeviceSelect,
} from '@/lib/livekit-react';
import { ChevronUp } from '@/lib/icons';
import { playSound } from '@/lib/sounds';
import { FriendsSidebar } from '@/components/FriendsSidebar';
import { RoomInviteBanner } from '@/components/RoomInviteBanner';
import { useFriends } from '@/components/FriendsProvider';
import { useFriendsStore } from '@/store/useFriendsStore';
import { useLeaveGuardStore } from '@/store/useLeaveGuardStore';
import { AutoStartAudio } from '@/components/room/AutoStartAudio';
import { useUIStore } from '@/store/useUIStore';
import { useGroupsStore } from '@/store/useGroupsStore';
import { toast } from '@/lib/toast';
import { RoomModals } from '@/components/room/RoomModals';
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
import { SecurityCheckOverlay } from '@/components/room/SecurityCheckOverlay';

import { Room } from 'livekit-client';
import { resolvePreferredDevice } from '@/lib/devices';

// ─── Friends Sidebar with Presence Tracking ─────────────────────────────────
function FriendsSidebarWithPresence({
    roomId,
    isRoomOpen,
    onInvite,
    onOpenRequests,
    onClose,
    onToggleOpen,
    onCall,
    callDisabledReason,
}: {
    roomId: string;
    isRoomOpen: boolean;
    onInvite: (friendId: string) => void;
    onOpenRequests: () => void;
    onClose: () => void;
    onToggleOpen?: (isOpen: boolean) => void;
    onCall: (friendId: string) => void;
    callDisabledReason?: (friendId: string) => string | undefined;
}) {
    const participants = useParticipants();
    const inRoomUserIds = useMemo(() => {
        const ids = new Set<string>();
        participants.forEach(p => {
            if (p.identity) ids.add(p.identity);
        });
        return ids;
    }, [participants]);

    return (
        <FriendsSidebar
            currentRoomId={roomId}
            isRoomOpen={isRoomOpen}
            onInvite={onInvite}
            onOpenRequests={onOpenRequests}
            onClose={onClose}
            onToggleOpen={onToggleOpen}
            onCall={onCall}
            callDisabledReason={callDisabledReason}
            inRoomUserIds={inRoomUserIds}
        />
    );
}


// ─── Page ─────────────────────────────────────────────────────────────────────
export default function RoomPage() {
    const router = useRouter();
    const { user, isLoading: authLoading } = useAuthStore(
        useShallow(s => ({
            user: s.user,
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
    const soundVolume = useSettingsStore(s => s.soundVolume);
    const videoQuality = useSettingsStore(s => s.videoQuality);
    const showDevInfo = useSettingsStore(s => s.showDevInfo);
    const controlBarVisible = useSettingsStore(s => s.controlBarVisible);
    const autoHideControlBar = useSettingsStore(s => s.autoHideControlBar);
    const screenShareFps = useSettingsStore(s => s.screenShareFps);
    const theme = useSettingsStore(s => s.theme);
    const hydrated = useSettingsStore(s => s.hydrated);
    const joinUnmuted = useSettingsStore(s => s.joinUnmuted);
    const setControlBarVisible = useSettingsStore(s => s.setControlBarVisible);

    // UI Store access
    const {
        chatOpen, setChatOpen, chatSidebarWidth,
        e2eeOpen, setE2eeOpen,
        groupSettingsOpen, setGroupSettingsOpen,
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
        setUnread: s.setUnread,
        friendsSidebarOpen: s.friendsSidebarOpen,
        setFriendsSidebarOpen: s.setFriendsSidebarOpen,
        isRoomOpen: s.isRoomOpen,
        setIsRoomOpen: s.setIsRoomOpen,
        setShowFriendsModal: s.setShowFriendsModal,
        setShowSettings: s.setShowSettings
    })));

    // Custom Toast implementation using react-hot-toast for top-center design
    const handleShowToast = useCallback((msg: { id?: string, name: string, text: string }) => {
        // Remove all current toasts so only the newest one is visible instantly
        toast.remove();
        
        toast.custom((t) => (
            <div
                className={`${t.visible ? 'animate-in slide-in-from-top-4 fade-in' : 'animate-out fade-out zoom-out-95'
                    } duration-300 max-w-[300px] w-full bg-surface backdrop-blur-xl border border-line shadow-2xl rounded-2xl p-4 pointer-events-auto flex items-start flex-col gap-1 transition-all text-left cursor-pointer hover:border-primary/40`}
                onClick={() => {
                    toast.dismiss(t.id);
                    if (msg.name === 'System') {
                        setShowSettings(true);
                    } else {
                        setChatOpen(true);
                    }
                }}
            >
                <div className="flex items-center gap-2">
                    <span className="flex h-2 w-2 rounded-full bg-primary animate-pulse" />
                    <span className="text-xs font-bold text-text-main truncate">{msg.name}</span>
                </div>
                <p className="text-sm text-text-muted line-clamp-2 leading-relaxed break-words w-full">
                    {msg.text}
                </p>
            </div>
        ), { id: msg.id || Date.now().toString(), duration: 1500, position: 'top-center' });
    }, [setChatOpen, setShowSettings]);

    // Friends state & socket
    const incomingRequests = useFriendsStore(s => s.incomingRequests);
    const { sendRoomInvite, toggleRoomOpen, initiateCall } = useFriends();
    const isDark = mounted ? (theme === 'dark' || (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)) : (theme === 'dark');

    // Not signed in → login, then come back.
    useEffect(() => {
        if (mounted && !authLoading && !user) {
            router.push('/login?redirect=' + encodeURIComponent(window.location.pathname));
        }
    }, [mounted, authLoading, user, router]);

    useThemeBackground(theme);
    const qPreset = VIDEO_PRESETS[videoQuality];

    // Resolve the saved microphone/camera against the devices present right now
    // (ids may have changed since the last visit). Unknown → system default.
    const [startDevices, setStartDevices] = useState<{ audio?: string; video?: string } | null>(null);
    useEffect(() => {
        if (!hydrated) return;
        let alive = true;
        const s = useSettingsStore.getState();
        Promise.all([
            resolvePreferredDevice('audioinput', s.audioDeviceId, s.audioDeviceLabel),
            resolvePreferredDevice('videoinput', s.videoDeviceId, s.videoDeviceLabel),
        ]).then(([audio, video]) => alive && setStartDevices({ audio, video }));
        return () => {
            alive = false;
        };
    }, [hydrated]);
    const audioDeviceId = startDevices?.audio;
    const videoDeviceId = startDevices?.video;
    const buildRoom = useCallback(({ worker, keyProvider }: { worker: Worker; keyProvider: import('livekit-client').BaseKeyProvider }) => new Room({
        encryption: { keyProvider, worker },
        // Each viewer only receives the quality its tile needs (camera and
        // screen share alike); video of tiles that are hidden or in a
        // background tab is paused. 'screen' keeps the full sharpness on
        // high-DPI displays, so a large tile still gets the top layer.
        adaptiveStream: { pixelDensity: 'screen' },
        // Publishers stop encoding layers nobody is subscribed to – saves
        // upload and CPU, especially on laptops and phones.
        dynacast: true,
        videoCaptureDefaults: {
            deviceId: videoDeviceId || undefined,
            resolution: { width: qPreset.width, height: qPreset.height, frameRate: qPreset.frameRate },
        },
        audioCaptureDefaults: {
            deviceId: audioDeviceId || undefined,
            // Explicit, so that no device switch can drop them: without echo
            // cancellation a participant on speakers feeds everyone's voice
            // back into the call (heard twice, slightly delayed).
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
        },
        publishDefaults: {
            videoCodec: 'vp9' as const,
            videoEncoding: {
                maxBitrate: qPreset.maxBitrate,
                maxFramerate: qPreset.frameRate,
            },
            screenShareEncoding: {
                maxBitrate: 50_000_000,
                maxFramerate: screenShareFps,
            },
            screenShareSimulcastLayers: [],
        },
    }), [videoDeviceId, audioDeviceId, qPreset, screenShareFps]);

    const { room, keyManager, livekitToken, serverUrl, roomName, error: roomError, retry } =
        useSecureRoom(roomId, mounted && hydrated && !!startDevices && !!user, buildRoom);
    usePreventTabClose(!!livekitToken);
    const humanReadableRoomName = roomName || 'Room';

    const handleToggleOpenRoom = useCallback((isOpen: boolean) => {
        setUiIsRoomOpen(isOpen);
        toggleRoomOpen(roomId, isOpen);
    }, [toggleRoomOpen, roomId, setUiIsRoomOpen]);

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

    // Group rooms only let members in: admins add someone before calling them,
    // plain members can only call people already in the group.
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

    const controlBarTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    useEffect(() => {
        setControlBarVisible(true);
        activateGuard();
        setUnread(0);
        return () => { 
            deactivateGuard(); 
            setUnread(0);
            setGroupSettingsOpen(false); // belongs to this room's group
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
                text: `📁 Datei gesendet: ${fileName}`
            });
        }
    }, [chatOpen, setUnread, handleShowToast]);

    useEffect(() => { setMounted(true); }, []);
    useEffect(() => {
        const isSecure = typeof window !== 'undefined' && (window.isSecureContext || !!navigator.mediaDevices);
        setIsSecureContext(isSecure);
    }, []);

    // Chat, encryption details and group settings share the right-hand panel
    // (one at a time). If the room would get too narrow next to it, the panel
    // covers the whole width and the room keeps its full size behind it.
    const rightPanelOpen = chatOpen || e2eeOpen || groupSettingsOpen;
    const rightPanel = useRightPanelLayout(chatSidebarWidth);
    const roomPadding = rightPanelOpen && !rightPanel.full ? rightPanel.width : 0;
    const isCompact = windowWidth - roomPadding < 700;

    // ── Missing Mic Indication ──────────────────────────────────────────────
    const { devices: micDevices } = useMediaDeviceSelect({ kind: 'audioinput' });
    const hasNoMic = micDevices.length === 0;

    useEffect(() => {
        if (!hasNoMic) return;

        let micBtn: HTMLButtonElement | null = null;

        const handleClick = (e: MouseEvent) => {
            e.stopPropagation();
            e.preventDefault();
            handleShowToast({
                id: Date.now().toString(),
                name: 'System',
                text: 'No microphone found. Please check your settings or permissions.'
            });
        };

        const setup = () => {
            micBtn = document.querySelector('.lk-button-group > button:first-child') as HTMLButtonElement | null;
            if (micBtn && !micBtn.hasAttribute('data-mic-disabled')) {
                micBtn.setAttribute('data-mic-disabled', 'true');
                micBtn.style.opacity = '0.4';
                micBtn.style.filter = 'grayscale(100%)';
                micBtn.title = 'Kein Mikrofon gefunden';
                micBtn.addEventListener('click', handleClick, true);
            }
        };

        const interval = setInterval(setup, 500);
        setup();

        return () => {
            clearInterval(interval);
            if (micBtn) {
                micBtn.removeAttribute('data-mic-disabled');
                micBtn.style.opacity = '';
                micBtn.style.filter = '';
                micBtn.title = '';
                micBtn.removeEventListener('click', handleClick, true);
            }
        };
    }, [hasNoMic, handleShowToast]);



    const handleConfirmLeave = useCallback(() => {
        if (soundsEnabled) {
            playSound('leave', soundVolume);
        }

        const target = storeConfirmLeave();
        if (target) {
            // Delay the actual navigation by 400ms to allow the LiveKit disconnected 
            // 'leave' sound effect to finish playing before the page unmounts
            setTimeout(() => {
                router.push(target);
            }, 400);
        }
    }, [storeConfirmLeave, router, soundsEnabled, soundVolume]);



    // Escape key closes the right-hand panel (chat or encryption details)
    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key !== 'Escape') return;
            const ui = useUIStore.getState(); // current state, not the last render's
            if (ui.chatOpen) setChatOpen(false);
            if (ui.e2eeOpen) setE2eeOpen(false);
            if (ui.groupSettingsOpen) setGroupSettingsOpen(false);
        };
        document.addEventListener('keydown', handleKeyDown);
        return () => document.removeEventListener('keydown', handleKeyDown);
    }, [setChatOpen, setE2eeOpen, setGroupSettingsOpen]);

    if (roomError) {
        return <ConnectionError reason={roomError} onRetry={retry} />;
    }

    if (isSecureContext === null || authLoading || !mounted || !hydrated) {
        return (
            <div className="flex-1 flex items-center justify-center min-h-[50vh]">
                <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary"></div>
            </div>
        );
    }

    if (!user) return null;

    if (isSecureContext === false) {
        return <SecureContextWarning />;
    }

    return (
        <div
            className={`fixed inset-0 top-(--header-height) overflow-hidden transition-[padding-right] duration-300 bg-background`}
            style={{ paddingRight: `${roomPadding}px` }}
        >
            {room && keyManager && (
            <KeyManagerProvider value={keyManager}>
            <LiveKitRoom
                room={room}
                video={false}
                audio={joinUnmuted}
                token={livekitToken || undefined}
                serverUrl={serverUrl}
                data-lk-theme="default"
                style={{ height: '100%', width: '100%', background: 'transparent', position: 'relative' }}
                onDisconnected={() => router.push('/dashboard')}
            >
                <ReactionsProvider>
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
                <AutoStartAudio />
                <SecurityCheckOverlay />
                {/* Notices below the room's button row (centred on the room, not the window) */}
                <div className="absolute top-12 left-1/2 -translate-x-1/2 z-(--z-room-notice) flex flex-col items-center gap-2 pointer-events-none">
                    <KeyChangeWarning />
                    <WeakConnectionNotice />
                </div>
                <RoomEffects />
                <VideoConferenceView />
                <RoomAudioRenderer />
                {showDevInfo && <DevInfoOverlay />}

                <RoomModals />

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
                        <CustomControlBar />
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

                {/* Friends Sidebar — toggle overlay (moved inside LiveKitRoom for context) */}
                {friendsSidebarOpen && (
                    <>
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
                    </>
                )}
                </ReactionsProvider>
            </LiveKitRoom>
            </KeyManagerProvider>
            )}



            {/* Room Invite Banner */}
            <RoomInviteBanner />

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
    );
}
