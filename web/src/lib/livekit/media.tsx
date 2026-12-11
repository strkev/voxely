/** Media elements: video/audio tracks and the participant tile. */
import { useEffect, useRef, useState } from 'preact/compat';
import {
    ParticipantEvent,
    Track,
    type TrackPublication,
} from 'livekit-client';
import { loose, useParticipantEvents } from './context';
import { TrackReference, TrackReferenceOrPlaceholder, isTrackReference, useIsMuted, useIsSpeaking, useTracks } from './hooks';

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
