/** Room-level hooks: connection, participants, tracks, toggles, devices. */
import { useCallback, useEffect, useMemo, useState } from 'preact/compat';
import {
    ConnectionQuality,
    ConnectionState,
    LocalParticipant,
    Participant,
    ParticipantEvent,
    Room,
    RoomEvent,
    Track,
    type ScreenShareCaptureOptions,
    type TrackPublication,
    type TrackPublishOptions,
} from 'livekit-client';
import { concreteDeviceId } from '@/lib/devices';
import { loose, useMaybeRoomContext, useParticipantEvents, useRoomContext, useRoomEvents } from './context';
import { logger } from '@/lib/log';

const log = logger('livekit');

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
                log.warn('toggle failed', source, err);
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
