/**
 * Thin Preact bindings for livekit-client – replaces @livekit/components-react
 * for exactly the parts Voxely uses. The rendered DOM keeps the original
 * `lk-*` class names and `data-lk-*` attributes so the existing styling
 * (livekit-components.css + our overrides) applies unchanged.
 *
 * Chat and data-channel payloads are end-to-end encrypted with the room key
 * from the RoomKeyManager (see lib/e2ee/room-keys.ts) before they reach
 * LiveKit; anything that does not decrypt is dropped.
 */
import { createContext, type ComponentChildren, type HTMLAttributes } from 'preact';
import { useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'preact/compat';
import {
    ConnectionQuality,
    ConnectionState,
    LocalParticipant,
    Participant,
    ParticipantEvent,
    Room,
    RoomEvent,
    Track,
    type RemoteParticipant,
    type ScreenShareCaptureOptions,
    type TrackPublication,
    type TrackPublishOptions,
} from 'livekit-client';
import type { RoomKeyManager } from './e2ee/room-keys';
import { concreteDeviceId } from './devices';
import { isReactionIndex } from './reactions';

// ── Contexts ─────────────────────────────────────────────────────────────────

const RoomContext = createContext<Room | undefined>(undefined);
const KeyManagerContext = createContext<RoomKeyManager | undefined>(undefined);
export const KeyManagerProvider = KeyManagerContext.Provider;

export function useMaybeRoomContext(): Room | undefined {
    return useContext(RoomContext);
}

export function useRoomContext(): Room {
    const room = useContext(RoomContext);
    if (!room) throw new Error('useRoomContext must be used inside <LiveKitRoom>');
    return room;
}

export function useKeyManager(): RoomKeyManager | undefined {
    return useContext(KeyManagerContext);
}

/** Loosely typed view on livekit's typed event emitters (we only bump a counter). */
type LooseEmitter = { on(event: string, fn: (...args: unknown[]) => void): unknown; off(event: string, fn: (...args: unknown[]) => void): unknown };
const loose = (e: unknown) => e as LooseEmitter;

/** Re-renders whenever one of the given room events fires. */
function useRoomEvents(room: Room | undefined, events: RoomEvent[]): number {
    const [n, setN] = useState(0);
    useEffect(() => {
        if (!room) return;
        const bump = () => setN(x => x + 1);
        events.forEach(e => loose(room).on(e, bump));
        return () => {
            events.forEach(e => loose(room).off(e, bump));
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [room]);
    return n;
}

function useParticipantEvents(p: Participant | undefined, events: ParticipantEvent[]): number {
    const [n, setN] = useState(0);
    useEffect(() => {
        if (!p) return;
        const bump = () => setN(x => x + 1);
        events.forEach(e => loose(p).on(e, bump));
        return () => {
            events.forEach(e => loose(p).off(e, bump));
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [p]);
    return n;
}

// ── <LiveKitRoom> ────────────────────────────────────────────────────────────

type LiveKitRoomProps = Omit<HTMLAttributes<HTMLDivElement>, 'onError'> & {
    room?: Room;
    token?: string;
    serverUrl?: string;
    audio?: boolean;
    video?: boolean;
    connect?: boolean;
    onConnected?: () => void;
    onDisconnected?: () => void;
    onError?: (err: Error) => void;
    children?: ComponentChildren;
};

export function LiveKitRoom({
    room: roomProp,
    token,
    serverUrl,
    audio = false,
    video = false,
    connect = true,
    onConnected,
    onDisconnected,
    onError,
    children,
    ...rest
}: LiveKitRoomProps) {
    const room = useMemo(() => roomProp ?? new Room(), [roomProp]);
    const cb = useRef({ onConnected, onDisconnected, onError });
    cb.current = { onConnected, onDisconnected, onError };

    useEffect(() => {
        const onDisc = () => cb.current.onDisconnected?.();
        room.on(RoomEvent.Disconnected, onDisc);
        return () => {
            room.off(RoomEvent.Disconnected, onDisc);
        };
    }, [room]);

    useEffect(() => {
        if (!connect || !token || !serverUrl) return;
        let cancelled = false;
        room
            .connect(serverUrl, token)
            .then(async () => {
                if (cancelled) return;
                cb.current.onConnected?.();
                try {
                    // Both at once = a single browser permission prompt.
                    if (audio && video) await room.localParticipant.enableCameraAndMicrophone();
                    else if (audio) await room.localParticipant.setMicrophoneEnabled(true);
                    else if (video) await room.localParticipant.setCameraEnabled(true);
                } catch (err) {
                    console.warn('[livekit] could not enable local media', err);
                }
            })
            .catch((err: Error) => {
                if (cancelled) return;
                console.error('[livekit] connect failed', err);
                cb.current.onError?.(err);
            });
        return () => {
            cancelled = true;
        };
        // audio/video are only applied on connect – matches components-react
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [room, token, serverUrl, connect]);

    useEffect(() => {
        return () => {
            void room.disconnect();
        };
    }, [room]);

    return (
        <RoomContext.Provider value={room}>
            <div class="lk-room-container" {...rest}>
                {children}
            </div>
        </RoomContext.Provider>
    );
}

// ── Room-level hooks ─────────────────────────────────────────────────────────

export function useConnectionState(room?: Room): ConnectionState {
    const ctx = useMaybeRoomContext();
    const r = room ?? ctx;
    useRoomEvents(r, [RoomEvent.ConnectionStateChanged]);
    return r?.state ?? ConnectionState.Disconnected;
}

export function useParticipants(): Participant[] {
    const room = useRoomContext();
    const n = useRoomEvents(room, [
        RoomEvent.ParticipantConnected,
        RoomEvent.ParticipantDisconnected,
        RoomEvent.ConnectionStateChanged,
        RoomEvent.ParticipantNameChanged,
        RoomEvent.ParticipantMetadataChanged,
        RoomEvent.ActiveSpeakersChanged,
        RoomEvent.TrackPublished,
        RoomEvent.TrackUnpublished,
        RoomEvent.LocalTrackPublished,
        RoomEvent.LocalTrackUnpublished,
        RoomEvent.TrackMuted,
        RoomEvent.TrackUnmuted,
    ]);
    return useMemo<Participant[]>(
        () => [room.localParticipant, ...Array.from(room.remoteParticipants.values())],
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [room, n],
    );
}

export function useLocalParticipant() {
    const room = useRoomContext();
    const lp = room.localParticipant;
    useParticipantEvents(lp, [
        ParticipantEvent.TrackMuted,
        ParticipantEvent.TrackUnmuted,
        ParticipantEvent.LocalTrackPublished,
        ParticipantEvent.LocalTrackUnpublished,
        ParticipantEvent.ParticipantPermissionsChanged,
        ParticipantEvent.IsSpeakingChanged,
    ]);
    useRoomEvents(room, [RoomEvent.ConnectionStateChanged]);
    return {
        localParticipant: lp as LocalParticipant,
        isMicrophoneEnabled: lp.isMicrophoneEnabled,
        isCameraEnabled: lp.isCameraEnabled,
        isScreenShareEnabled: lp.isScreenShareEnabled,
        microphoneTrack: lp.getTrackPublication(Track.Source.Microphone),
        cameraTrack: lp.getTrackPublication(Track.Source.Camera),
    };
}

// ── Track references ─────────────────────────────────────────────────────────

export interface TrackReference {
    participant: Participant;
    publication: TrackPublication;
    source: Track.Source;
}
export interface TrackReferencePlaceholder {
    participant: Participant;
    publication?: undefined;
    source: Track.Source;
}
export type TrackReferenceOrPlaceholder = TrackReference | TrackReferencePlaceholder;

export function isTrackReference(t: TrackReferenceOrPlaceholder | undefined): t is TrackReference {
    return !!t && t.publication !== undefined;
}

type SourceSpec = Track.Source | { source: Track.Source; withPlaceholder: boolean };

export function useTracks(
    sources: SourceSpec[] = [Track.Source.Camera, Track.Source.Microphone, Track.Source.ScreenShare],
    options: { onlySubscribed?: boolean } = {},
): TrackReferenceOrPlaceholder[] {
    const room = useRoomContext();
    const n = useRoomEvents(room, [
        RoomEvent.ParticipantConnected,
        RoomEvent.ParticipantDisconnected,
        RoomEvent.ConnectionStateChanged,
        RoomEvent.TrackPublished,
        RoomEvent.TrackUnpublished,
        RoomEvent.TrackSubscribed,
        RoomEvent.TrackUnsubscribed,
        RoomEvent.LocalTrackPublished,
        RoomEvent.LocalTrackUnpublished,
        RoomEvent.TrackMuted,
        RoomEvent.TrackUnmuted,
    ]);
    const key = JSON.stringify(sources) + String(options.onlySubscribed);
    return useMemo(() => {
        const specs = sources.map(s => (typeof s === 'string' ? { source: s, withPlaceholder: false } : s));
        const participants: Participant[] = [room.localParticipant, ...room.remoteParticipants.values()];
        const out: TrackReferenceOrPlaceholder[] = [];
        for (const participant of participants) {
            for (const { source, withPlaceholder } of specs) {
                const publication = participant.getTrackPublication(source);
                const usable = publication && (!options.onlySubscribed || participant.isLocal || publication.isSubscribed);
                if (publication && usable) out.push({ participant, publication, source });
                else if (withPlaceholder) out.push({ participant, source });
            }
        }
        return out;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [room, n, key]);
}

export function useIsSpeaking(participant?: Participant): boolean {
    useParticipantEvents(participant, [ParticipantEvent.IsSpeakingChanged]);
    return participant?.isSpeaking ?? false;
}

/** LiveKit's estimate of a participant's connection (packet loss, jitter, RTT). */
export function useConnectionQuality(participant?: Participant): ConnectionQuality {
    useParticipantEvents(participant, [ParticipantEvent.ConnectionQualityChanged]);
    return participant?.connectionQuality ?? ConnectionQuality.Unknown;
}

export function useIsMuted(ref: { participant?: Participant; source: Track.Source; publication?: TrackPublication } | undefined): boolean {
    useParticipantEvents(ref?.participant, [
        ParticipantEvent.TrackMuted,
        ParticipantEvent.TrackUnmuted,
        ParticipantEvent.TrackPublished,
        ParticipantEvent.TrackUnpublished,
        ParticipantEvent.LocalTrackPublished,
        ParticipantEvent.LocalTrackUnpublished,
        ParticipantEvent.TrackSubscribed,
        ParticipantEvent.TrackUnsubscribed,
    ]);
    if (!ref?.participant) return true;
    const pub = ref.participant.getTrackPublication(ref.source) ?? ref.publication;
    return pub ? pub.isMuted : true;
}

export function useTrackToggle({ source, screenShareOptions }: {
    source: Track.Source;
    /** Read when a screen share starts, so the latest settings are used. */
    screenShareOptions?: () => { capture: ScreenShareCaptureOptions; publish?: TrackPublishOptions };
}) {
    const { localParticipant } = useLocalParticipant();
    const [pending, setPending] = useState(false);
    const enabled =
        source === Track.Source.Microphone
            ? localParticipant.isMicrophoneEnabled
            : source === Track.Source.Camera
              ? localParticipant.isCameraEnabled
              : localParticipant.isScreenShareEnabled;
    const toggle = useCallback(
        async (force?: boolean) => {
            const next = typeof force === 'boolean' ? force : !enabled;
            setPending(true);
            try {
                if (source === Track.Source.Microphone) await localParticipant.setMicrophoneEnabled(next);
                else if (source === Track.Source.Camera) await localParticipant.setCameraEnabled(next);
                else if (source === Track.Source.ScreenShare) {
                    const opts = next ? screenShareOptions?.() : undefined;
                    await localParticipant.setScreenShareEnabled(next, opts?.capture ?? { audio: true }, opts?.publish);
                }
            } catch (err) {
                console.warn('[livekit] toggle failed', source, err);
            } finally {
                setPending(false);
            }
        },
        [enabled, localParticipant, source, screenShareOptions],
    );
    return { toggle, enabled, pending };
}

export function useMediaDeviceSelect({ kind, room: roomArg }: { kind: MediaDeviceKind; room?: Room }) {
    const ctx = useMaybeRoomContext();
    const room = roomArg ?? ctx;
    const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
    const [activeDeviceId, setActive] = useState<string>(() => room?.getActiveDevice(kind) ?? 'default');

    useEffect(() => {
        let alive = true;
        const refresh = () => {
            Room.getLocalDevices(kind, false)
                .then(list => {
                    if (alive) setDevices(list.filter(d => d.deviceId !== ''));
                })
                .catch(() => alive && setDevices([]));
        };
        refresh();
        navigator.mediaDevices?.addEventListener('devicechange', refresh);
        const onActive = (k: MediaDeviceKind, id: string) => {
            if (k === kind) setActive(id);
        };
        // After publishing, report the device the track really uses.
        const fromTrack = () => {
            if (!room || kind === 'audiooutput') return;
            const source = kind === 'audioinput' ? Track.Source.Microphone : Track.Source.Camera;
            const id = room.localParticipant.getTrackPublication(source)?.track?.mediaStreamTrack.getSettings().deviceId;
            if (id) setActive(id);
        };
        fromTrack();
        if (room) loose(room).on(RoomEvent.LocalTrackPublished, fromTrack);
        room?.on(RoomEvent.ActiveDeviceChanged, onActive);
        if (room) loose(room).on(RoomEvent.MediaDevicesChanged, refresh);
        if (room) loose(room).on(RoomEvent.LocalTrackPublished, refresh);
        return () => {
            alive = false;
            navigator.mediaDevices?.removeEventListener('devicechange', refresh);
            room?.off(RoomEvent.ActiveDeviceChanged, onActive);
            if (room) loose(room).off(RoomEvent.MediaDevicesChanged, refresh);
            if (room) loose(room).off(RoomEvent.LocalTrackPublished, refresh);
            if (room) loose(room).off(RoomEvent.LocalTrackPublished, fromTrack);
        };
    }, [kind, room]);

    const setActiveMediaDevice = useCallback(
        async (id: string) => {
            setActive(id);
            if (room) await room.switchActiveDevice(kind, id);
        },
        [kind, room],
    );

    // '' / 'default' (system default) → the concrete device behind it, so the
    // menu can show a checkmark on the device that is actually in use.
    return { devices, activeDeviceId: concreteDeviceId(devices, activeDeviceId), setActiveMediaDevice };
}

// ── Media elements ───────────────────────────────────────────────────────────

function useAttach<T extends HTMLMediaElement>(publication: TrackPublication | undefined) {
    const ref = useRef<T>(null);
    const [, setN] = useState(0);
    useEffect(() => {
        // re-render when the underlying track appears (subscription)
        if (!publication) return;
        const bump = () => setN(x => x + 1);
        loose(publication).on('subscribed', bump);
        loose(publication).on('unsubscribed', bump);
        return () => {
            loose(publication).off('subscribed', bump);
            loose(publication).off('unsubscribed', bump);
        };
    }, [publication]);
    const track = publication?.track;
    useEffect(() => {
        const el = ref.current;
        if (!el || !track) return;
        track.attach(el);
        return () => {
            track.detach(el);
        };
    }, [track]);
    return ref;
}

function VideoTrack({ trackRef }: { trackRef: TrackReference }) {
    const ref = useAttach<HTMLVideoElement>(trackRef.publication);
    const local = trackRef.participant.isLocal;
    return (
        <video
            ref={ref}
            class="lk-participant-media-video"
            data-lk-local-participant={local}
            data-lk-source={trackRef.source}
            data-lk-orientation={
                (trackRef.publication.dimensions?.width ?? 0) >= (trackRef.publication.dimensions?.height ?? 0) ? 'landscape' : 'portrait'
            }
            autoPlay
            playsInline
            muted
        />
    );
}

function AudioTrack({ publication }: { publication: TrackPublication }) {
    const ref = useAttach<HTMLAudioElement>(publication);
    return <audio ref={ref} autoPlay />;
}

/** Plays every subscribed remote audio track (microphones and screen-share audio). */
export function RoomAudioRenderer() {
    const tracks = useTracks([Track.Source.Microphone, Track.Source.ScreenShareAudio, Track.Source.Unknown], {
        onlySubscribed: true,
    });
    // One <audio> element per remote MediaStreamTrack – never two for the same
    // track, even if it were briefly listed twice during a reconnect.
    const seen = new Set<string>();
    const remote = tracks.filter(t => {
        if (t.participant.isLocal || !isTrackReference(t) || t.publication.kind !== Track.Kind.Audio) return false;
        const id = t.publication.track?.mediaStreamTrack?.id ?? t.publication.trackSid;
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
    });
    return (
        <div class="lk-room-audio-renderer" hidden>
            {remote.map(t => (
                <AudioTrack key={`${t.participant.identity}-${t.publication!.trackSid}`} publication={t.publication!} />
            ))}
        </div>
    );
}

/** Same DOM shape as components-react's ParticipantTile (styling relies on it). */
export function ParticipantTile({ trackRef }: { trackRef: TrackReferenceOrPlaceholder }) {
    const speaking = useIsSpeaking(trackRef.participant);
    const videoMuted = useIsMuted(trackRef);
    const audioMuted = useIsMuted({ participant: trackRef.participant, source: Track.Source.Microphone });
    useParticipantEvents(trackRef.participant, [ParticipantEvent.TrackSubscribed, ParticipantEvent.TrackUnsubscribed]);
    const isVideo = trackRef.source === Track.Source.Camera || trackRef.source === Track.Source.ScreenShare;
    return (
        <div
            class="lk-participant-tile"
            data-lk-audio-muted={audioMuted}
            data-lk-video-muted={videoMuted}
            data-lk-speaking={speaking}
            data-lk-local-participant={trackRef.participant.isLocal}
            data-lk-source={trackRef.source}
        >
            {isTrackReference(trackRef) && isVideo && <VideoTrack trackRef={trackRef} />}
            <div class="lk-participant-placeholder" />
            <div class="lk-participant-metadata" />
        </div>
    );
}

// ── Encrypted data channel ───────────────────────────────────────────────────

export interface ReceivedDataMessage {
    payload: Uint8Array;
    topic?: string;
    from?: RemoteParticipant | Participant;
}

export function useDataChannel(topic: string, onMessage?: (msg: ReceivedDataMessage) => void) {
    const room = useRoomContext();
    const km = useKeyManager();
    const handler = useRef(onMessage);
    handler.current = onMessage;

    useEffect(() => {
        const onData = (payload: Uint8Array, participant?: RemoteParticipant, _kind?: unknown, t?: string) => {
            if (t !== topic || !participant) return;
            if (!km) return; // never accept unencrypted data
            void km.decrypt(payload).then(plain => {
                if (plain) handler.current?.({ payload: plain, topic: t, from: participant });
            });
        };
        room.on(RoomEvent.DataReceived, onData);
        return () => {
            room.off(RoomEvent.DataReceived, onData);
        };
    }, [room, km, topic]);

    const send = useCallback(
        async (payload: Uint8Array, options: { reliable?: boolean; destinationIdentities?: string[] } = {}) => {
            if (!km) throw new Error('End-to-end encryption is not ready');
            const sealed = await km.encrypt(payload);
            await room.localParticipant.publishData(sealed, {
                reliable: options.reliable ?? true,
                topic,
                destinationIdentities: options.destinationIdentities,
            });
        },
        [room, km, topic],
    );
    return { send };
}

// ── Encrypted, ephemeral chat ────────────────────────────────────────────────

export interface ChatReactor {
    identity: string;
    name: string;
}

export interface ReceivedChatMessage {
    id: string;
    message: string;
    timestamp: number;
    from?: Participant;
    /** Reaction index (see lib/reactions) → who reacted, in order. */
    reactions?: Record<number, ChatReactor[]>;
}

const CHAT_TOPIC = 'voxely-chat';
const MAX_CHAT_LENGTH = 4000;
const MAX_CHAT_HISTORY = 500;

/** Per-room in-memory chat log (cleared when the room component unmounts). */
class ChatLog {
    messages: ReceivedChatMessage[] = [];
    private listeners = new Set<() => void>();
    subscribe = (l: () => void) => {
        this.listeners.add(l);
        return () => this.listeners.delete(l);
    };
    get = () => this.messages;
    private emit() {
        this.listeners.forEach(l => l());
    }
    push(m: ReceivedChatMessage) {
        if (this.messages.some(x => x.id === m.id)) return;
        const next = [...this.messages, m];
        this.messages = next.length > MAX_CHAT_HISTORY ? next.slice(-MAX_CHAT_HISTORY) : next;
        this.emit();
    }
    /** Adds or removes one person's reaction. Unknown messages are ignored. */
    react(target: string, index: number, who: ChatReactor, on: boolean) {
        const i = this.messages.findIndex(x => x.id === target);
        if (i < 0) return;
        const msg = this.messages[i];
        const current = msg.reactions?.[index] ?? [];
        const has = current.some(r => r.identity === who.identity);
        if (has === on) return;
        const nextList = on ? [...current, who] : current.filter(r => r.identity !== who.identity);
        const reactions = { ...msg.reactions, [index]: nextList };
        if (nextList.length === 0) delete reactions[index];
        const next = [...this.messages];
        next[i] = { ...msg, reactions };
        this.messages = next;
        this.emit();
    }
}
const chatLogs = new WeakMap<Room, ChatLog>();

type ChatWire =
    | { id?: unknown; message?: unknown; timestamp?: unknown; kind?: undefined }
    | { kind: 'reaction'; target?: unknown; r?: unknown; on?: unknown };

export function useChat() {
    const room = useRoomContext();
    let log = chatLogs.get(room);
    if (!log) {
        log = new ChatLog();
        chatLogs.set(room, log);
    }
    const chatLog = log;
    const dec = useMemo(() => new TextDecoder(), []);
    const encd = useMemo(() => new TextEncoder(), []);

    const { send: sendRaw } = useDataChannel(
        CHAT_TOPIC,
        useCallback(
            (msg: ReceivedDataMessage) => {
                try {
                    const obj = JSON.parse(dec.decode(msg.payload)) as ChatWire;
                    if (obj.kind === 'reaction') {
                        // Older clients ignore this: it has no `message`.
                        if (!msg.from || typeof obj.target !== 'string' || obj.target.length > 64) return;
                        if (!isReactionIndex(obj.r) || typeof obj.on !== 'boolean') return;
                        chatLog.react(obj.target, obj.r, { identity: msg.from.identity, name: msg.from.name || msg.from.identity }, obj.on);
                        return;
                    }
                    if (typeof obj.id !== 'string' || typeof obj.message !== 'string' || obj.id.length > 64) return;
                    chatLog.push({
                        id: obj.id,
                        message: obj.message.slice(0, MAX_CHAT_LENGTH),
                        // never trust a remote clock blindly
                        timestamp: typeof obj.timestamp === 'number' && Math.abs(obj.timestamp - Date.now()) < 300_000 ? obj.timestamp : Date.now(),
                        from: msg.from,
                    });
                } catch {
                    /* ignore malformed */
                }
            },
            [chatLog, dec],
        ),
    );

    const send = useCallback(
        async (text: string) => {
            const message = text.slice(0, MAX_CHAT_LENGTH);
            const entry = { id: crypto.randomUUID(), message, timestamp: Date.now() };
            await sendRaw(encd.encode(JSON.stringify(entry)), { reliable: true });
            chatLog.push({ ...entry, from: room.localParticipant });
            return entry;
        },
        [sendRaw, encd, chatLog, room],
    );

    /** Toggles the local user's reaction on a chat message. */
    const react = useCallback(
        async (target: string, index: number) => {
            if (!isReactionIndex(index)) return;
            const me = room.localParticipant;
            const msg = chatLog.get().find(m => m.id === target);
            if (!msg) return;
            const on = !(msg.reactions?.[index] ?? []).some(r => r.identity === me.identity);
            chatLog.react(target, index, { identity: me.identity, name: me.name || me.identity }, on);
            try {
                await sendRaw(encd.encode(JSON.stringify({ kind: 'reaction', target, r: index, on })), { reliable: true });
            } catch (e) {
                chatLog.react(target, index, { identity: me.identity, name: me.name || me.identity }, !on);
                throw e;
            }
        },
        [sendRaw, encd, chatLog, room],
    );

    const chatMessages = useSyncExternalStore(chatLog.subscribe, chatLog.get);
    return { send, react, chatMessages, isSending: false };
}
