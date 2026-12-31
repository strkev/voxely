/**
 * The minimised call, shown while the user is in a call but on another page
 * (dashboard, admin, …). Two sizes:
 *   'float' – video window showing whoever is speaking (or a watched screen share)
 *   'bar'   – compact bar: who's in the call, timer, mute, hang up
 * Both can be dragged; they snap to the nearest corner and stay anchored
 * there, so switching size keeps them in place and inside the window.
 */
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { ComponentChildren } from 'preact';
import { RoomEvent, Track, type Participant } from 'livekit-client';
import { navigate } from '@/lib/router';
import { useParticipants, useIsSpeaking, useTrackToggle, useTracks, useRoomContext, type TrackReferenceOrPlaceholder } from '@/lib/livekit-react';
import { useRoomEvents } from '@/lib/livekit/context';
import { Maximize, Mic, MicOff, PhoneOff, Video, VideoOff, GripVertical, ChevronDown, PictureInPicture2 } from '@/lib/icons';
import { create } from '@/lib/store';
import { useCallStore } from '@/store/useCallStore';
import { leaveAsGuest } from '@/lib/guest';
import { useAuthStore } from '@/store/useAuthStore';
import { useUIStore } from '@/store/useUIStore';
import { useFriendsStore } from '@/store/useFriendsStore';
import { useSettingsStore } from '@/store/useSettingsStore';
import { getContrastColor } from '@/lib/colors';
import { playSound } from '@/lib/sounds';
import { SpotlightableTile } from '@/components/room/SpotlightableTile';
import { useCallElapsed } from './CallTimer';
import { useCompactUI } from '@/hooks/useRoomHooks';

// ─── Frame: position and size of the room container ──────────────────────────

const MARGIN = 16;
/** Keep clear of the floating friends button (phones) and of the box one writes a message in. */
const bottomInset = (vw: number, chatOpen = !!openChat(useUIStore.getState())) => (vw < 640 || chatOpen ? 88 : MARGIN);
const openChat = (s: { directChatId: string | null; groupChatId: string | null }) => s.directChatId ?? s.groupChatId;
const headerHeight = () => (document.querySelector('header') as HTMLElement | null)?.offsetHeight ?? 64;

function useViewportWidth() {
    const [w, setW] = useState(window.innerWidth);
    useEffect(() => {
        const on = () => setW(window.innerWidth);
        window.addEventListener('resize', on);
        return () => window.removeEventListener('resize', on);
    }, []);
    return w;
}

/** Window and bar share the width; the bar is just the window folded in. */
function frameSize(mode: 'float' | 'bar', vw: number) {
    const w = vw < 640 ? Math.min(272, vw - 2 * MARGIN) : 320;
    return { w, h: mode === 'bar' ? BAR_HEIGHT : Math.round(w * 9 / 16) };
}
const BAR_HEIGHT = 52;

/** Free position while being dragged (null = anchored to its corner). */
const useDragStore = create<{ pos: { left: number; top: number } | null; set: (pos: { left: number; top: number } | null) => void }>(set => ({
    pos: null,
    set: pos => set({ pos }),
}));

/** Class and style of the room container: full page, or the minimised call. */
export function useMiniFrame(mini: boolean): { className: string; style: CSSProperties } {
    const mode = useCallStore(s => s.mode);
    const corner = useCallStore(s => s.corner);
    const dragPos = useDragStore(s => s.pos);
    const vw = useViewportWidth();
    const chatOpen = useUIStore(s => !!openChat(s));

    if (!mini) return { className: 'fixed inset-0 top-(--header-height) overflow-hidden transition-[padding] duration-300 bg-background', style: {} };

    const { w, h } = frameSize(mode, vw);
    // Anchored to a corner, so it can never end up outside the window
    // (resizing the window or switching float ↔ bar keeps that corner).
    const pos: CSSProperties = dragPos
        ? { left: dragPos.left, top: dragPos.top }
        : { [corner.h]: MARGIN, [corner.v]: corner.v === 'top' ? headerHeight() + MARGIN : bottomInset(vw, chatOpen) };
    return {
        // Height animates when folding window ↔ bar; the anchored corner stays put.
        className: 'fixed z-(--z-call-mini) overflow-hidden rounded-2xl bg-surface border border-line shadow-2xl group/mini touch-none transition-[height] duration-300 ease-out',
        style: { ...pos, width: w, height: h },
    };
}

/**
 * Drag handlers for the minimised call. Snaps to the nearest corner on release.
 * `dragged()` tells a click handler whether the pointer actually moved.
 */
function useDrag() {
    const setPos = useDragStore(s => s.set);
    const setCorner = useCallStore(s => s.setCorner);
    const state = useRef<{ x: number; y: number; left: number; top: number; w: number; h: number; moved: boolean } | null>(null);
    const lastMoved = useRef(false);

    const onPointerDown = (e: PointerEvent) => {
        if (e.button !== 0) return;
        const el = (e.currentTarget as HTMLElement).closest('[data-mini-call]') as HTMLElement | null;
        if (!el) return;
        const r = el.getBoundingClientRect();
        state.current = { x: e.clientX, y: e.clientY, left: r.left, top: r.top, w: r.width, h: r.height, moved: false };
        lastMoved.current = false;
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    };
    const onPointerMove = (e: PointerEvent) => {
        const d = state.current;
        if (!d) return;
        const dx = e.clientX - d.x;
        const dy = e.clientY - d.y;
        if (!d.moved && Math.abs(dx) + Math.abs(dy) < 5) return;
        d.moved = true;
        const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi));
        setPos({
            left: clamp(d.left + dx, MARGIN, window.innerWidth - d.w - MARGIN),
            top: clamp(d.top + dy, headerHeight() + MARGIN, window.innerHeight - d.h - bottomInset(window.innerWidth)),
        });
    };
    const onPointerUp = () => {
        const d = state.current;
        state.current = null;
        lastMoved.current = !!d?.moved;
        if (!d?.moved) return;
        const pos = useDragStore.getState().pos;
        if (pos) {
            const cx = pos.left + d.w / 2;
            const cy = pos.top + d.h / 2;
            setCorner({
                h: cx < window.innerWidth / 2 ? 'left' : 'right',
                v: cy < (headerHeight() + window.innerHeight) / 2 ? 'top' : 'bottom',
            });
        }
        setPos(null);
    };
    return {
        handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel: onPointerUp },
        dragged: () => lastMoved.current,
    };
}

// ─── Shared bits ─────────────────────────────────────────────────────────────

/** Touch screens and narrow windows: controls always visible, bigger and fewer. */
const useIsTouch = useCompactUI;

function useHangUp() {
    const soundsEnabled = useSettingsStore(s => s.soundsEnabled);
    const endCall = useCallStore(s => s.endCall);
    return () => {
        if (soundsEnabled) playSound('leave');
        if (useAuthStore.getState().guestRoomId) void leaveAsGuest();
        else endCall();
    };
}

function backToCall() {
    const id = useCallStore.getState().activeRoomId;
    if (id) navigate(`/room/${id}`);
}

/** Same look in the window and the bar (also over video). */
function RoundButton({ onClick, title, danger, active, children }: {
    onClick: () => void; title: string; danger?: boolean; active?: boolean; children: ComponentChildren;
}) {
    const touch = useIsTouch();
    const tone = danger
        ? 'bg-danger-strong text-white hover:bg-danger-strong-hover'
        : active
            ? 'bg-surface-2 text-danger hover:bg-surface-3'
            : 'bg-surface-2 text-text-main hover:bg-surface-3';
    return (
        <button
            onClick={e => { e.stopPropagation(); onClick(); }}
            onPointerDown={e => e.stopPropagation()}
            onDblClick={e => e.stopPropagation()}
            title={title}
            aria-label={title}
            className={`${touch ? 'w-10 h-10' : 'w-8 h-8'} shrink-0 rounded-full flex items-center justify-center transition-colors ${tone}`}
        >
            {children}
        </button>
    );
}

function MicButton() {
    const { toggle, enabled } = useTrackToggle({ source: Track.Source.Microphone });
    return (
        <RoundButton onClick={() => toggle()} title={enabled ? 'Mute' : 'Unmute'} active={!enabled}>
            {enabled ? <Mic className="w-4 h-4" /> : <MicOff className="w-4 h-4" />}
        </RoundButton>
    );
}

function CamButton() {
    const { toggle, enabled } = useTrackToggle({ source: Track.Source.Camera });
    return (
        <RoundButton onClick={() => toggle()} title={enabled ? 'Turn camera off' : 'Turn camera on'} active={!enabled}>
            {enabled ? <Video className="w-4 h-4" /> : <VideoOff className="w-4 h-4" />}
        </RoundButton>
    );
}

function participantColor(p: Participant, selfColor: string | undefined, friends: { id: string; avatarColor?: string }[]): string {
    if (p.isLocal && selfColor) return selfColor;
    const friend = friends.find(f => f.id === p.identity);
    if (friend?.avatarColor) return friend.avatarColor;
    try {
        const meta = p.metadata ? JSON.parse(p.metadata) : null;
        if (meta?.avatarColor) return meta.avatarColor;
    } catch { /* ignore */ }
    return '#FF5A5F';
}

function Avatar({ p }: { p: Participant }) {
    const speaking = useIsSpeaking(p);
    const self = useAuthStore(s => s.user);
    const friends = useFriendsStore(s => s.friends);
    const color = participantColor(p, self?.avatarColor, friends);
    const name = p.name || p.identity || '?';
    return (
        <div
            title={name}
            className={`w-7 h-7 shrink-0 rounded-full flex items-center justify-center text-[11px] font-bold ring-2 transition-shadow ${speaking ? 'ring-status-online' : 'ring-surface'}`}
            style={{ backgroundColor: color, color: getContrastColor(color) }}
        >
            {name.charAt(0).toUpperCase()}
        </div>
    );
}

// ─── Floating window ─────────────────────────────────────────────────────────

/**
 * The track to show in the floating window: a remote screen share the user is
 * watching, otherwise whoever is (or last was) speaking – preferring others
 * over yourself.
 */
function useFocusTrack(): TrackReferenceOrPlaceholder | undefined {
    const room = useRoomContext();
    useRoomEvents(room, [RoomEvent.ActiveSpeakersChanged]);
    const hiddenTracks = useSettingsStore(s => s.hiddenTracks);
    const tracks = useTracks(
        [{ source: Track.Source.Camera, withPlaceholder: true }, { source: Track.Source.ScreenShare, withPlaceholder: false }],
        { onlySubscribed: false },
    );
    const lastSpeaker = useRef<string | null>(null);

    const share = tracks.find(t =>
        t.source === Track.Source.ScreenShare && !t.participant.isLocal
        && !hiddenTracks[`${t.participant.identity}-${t.source}`]);
    if (share) return share;

    const cameras = tracks.filter(t => t.source === Track.Source.Camera);
    const remoteSpeaker = room.activeSpeakers.find(p => !p.isLocal);
    if (remoteSpeaker) lastSpeaker.current = remoteSpeaker.identity;
    return cameras.find(t => t.participant.identity === lastSpeaker.current)
        ?? cameras.find(t => !t.participant.isLocal)
        ?? cameras[0];
}

function FloatView({ roomName }: { roomName: string }) {
    const hangUp = useHangUp();
    const setMode = useCallStore(s => s.setMode);
    const focus = useFocusTrack();
    const { handlers, dragged } = useDrag();
    const touch = useIsTouch();
    // Desktop: controls on hover. Touch: always visible, tap the video to go back.
    const reveal = touch ? '' : 'opacity-0 group-hover/mini:opacity-100 focus-within:opacity-100 transition-opacity duration-300 ease-out';

    return (
        <>
            {/* Tile buttons (pin, fullscreen, volume) belong to the full room view. */}
            <div className={`absolute inset-0 mini-call-fade [&_[data-tile-actions]]:!hidden ${touch ? '[&_[data-tile-name]]:hidden' : '[&_[data-tile-name]]:transition-opacity group-hover/mini:[&_[data-tile-name]]:opacity-0'}`}>
                {focus && (
                    <SpotlightableTile
                        key={`${focus.participant.identity}-${focus.source}`}
                        trackRef={focus}
                    />
                )}
            </div>
            <div
                className="absolute inset-0 z-(--z-room-ui) flex flex-col justify-between cursor-grab active:cursor-grabbing select-none"
                {...handlers}
                onClick={() => { if (touch && !dragged()) backToCall(); }}
                onDblClick={() => { if (!touch && !dragged()) backToCall(); }}
            >
                {/* Touch: controls stay visible, so no dark fade over the video –
                    the room name sits on its own label instead (theme colours). */}
                <div className={`flex items-center gap-1 pl-2 pr-1.5 py-1.5 ${touch ? '' : 'bg-gradient-to-b from-surface/80 to-transparent text-text-main'} ${reveal}`}>
                    {!touch && <GripVertical className="w-3.5 h-3.5 opacity-70 shrink-0" />}
                    <span className="min-w-0 flex-1 flex">
                        <span className={`text-xs font-semibold truncate ${touch ? 'px-2 py-1 rounded-lg bg-surface/90 text-text-main shadow-sm' : ''}`}>{roomName}</span>
                    </span>
                    <RoundButton onClick={() => setMode('bar')} title="Collapse to call bar">
                        <ChevronDown className="w-4 h-4" />
                    </RoundButton>
                    {!touch && (
                        <RoundButton onClick={backToCall} title="Back to the call">
                            <Maximize className="w-4 h-4" />
                        </RoundButton>
                    )}
                </div>
                <div className={`flex items-center justify-center gap-3 pb-2 pt-6 ${touch ? '' : 'bg-gradient-to-t from-surface/70 to-transparent'} ${reveal}`}>
                    <MicButton />
                    {!touch && <CamButton />}
                    <RoundButton danger onClick={hangUp} title="Leave call"><PhoneOff className="w-4 h-4" /></RoundButton>
                </div>
            </div>
        </>
    );
}

// ─── Call bar ────────────────────────────────────────────────────────────────

function BarView({ roomName }: { roomName: string }) {
    const hangUp = useHangUp();
    const setMode = useCallStore(s => s.setMode);
    const participants = useParticipants();
    const elapsed = useCallElapsed();
    const { handlers, dragged } = useDrag();
    const touch = useIsTouch();
    const shown = participants.slice(0, touch ? 1 : 3);
    const more = participants.length - shown.length;

    return (
        <div
            className="absolute inset-x-0 top-0 h-[52px] z-(--z-room-ui) flex items-center gap-1 pl-2.5 pr-2 bg-surface cursor-pointer active:cursor-grabbing select-none mini-call-fade"
            {...handlers}
            onClick={() => { if (!dragged()) backToCall(); }}
            title={`${roomName} – back to the call`}
        >
            <div className="flex items-center gap-2.5 min-w-0 flex-1 mr-1">
                <div className="flex -space-x-2 shrink-0">
                    {shown.map(p => <Avatar key={p.identity} p={p} />)}
                    {more > 0 && (
                        <div className="w-7 h-7 rounded-full bg-surface-3 ring-2 ring-surface flex items-center justify-center text-[10px] font-semibold text-text-muted">
                            +{more}
                        </div>
                    )}
                </div>
                <div className="min-w-0 leading-tight">
                    <div className="flex items-center gap-1.5 text-[11px] font-semibold text-status-online tabular-nums whitespace-nowrap">
                        <span className="w-1.5 h-1.5 rounded-full bg-status-online animate-pulse shrink-0" />
                        {!touch && 'In call · '}{elapsed}
                    </div>
                    <div className="text-sm font-semibold text-text-main truncate">{roomName}</div>
                </div>
            </div>
            <MicButton />
            <RoundButton onClick={() => setMode('float')} title="Show video (floating window)">
                <PictureInPicture2 className="w-4 h-4" />
            </RoundButton>
            <RoundButton danger onClick={hangUp} title="Leave call"><PhoneOff className="w-4 h-4" /></RoundButton>
        </div>
    );
}

/** The minimised call's content. Must be inside <LiveKitRoom>. */
export function MiniCallChrome({ roomName }: { roomName: string }) {
    const mode = useCallStore(s => s.mode);
    return mode === 'bar' ? <BarView roomName={roomName} /> : <FloatView roomName={roomName} />;
}
