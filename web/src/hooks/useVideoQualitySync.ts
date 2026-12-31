import { useEffect, useRef } from 'react';
import { useRoomContext } from '@/lib/livekit-react';
import { RoomEvent, Track, type LocalTrackPublication, type LocalVideoTrack, type Participant, type TrackPublication } from 'livekit-client';
import { useSettingsStore, SCREEN_SHARE_RESOLUTIONS } from '@/store/useSettingsStore';
import { applyCameraQuality } from '@/lib/camera-quality';
import { screenShareOptions, screenShareSettings } from '@/lib/screen-share';
import { logger } from '@/lib/log';

const log = logger('video-quality');

/**
 * Applies frame rate and resolution to a running screen share without asking
 * for the screen again: the capture track gets new constraints and the RTP
 * sender a new frame-rate cap. Also used right after a share starts, because
 * Safari ignores the frame rate passed to getDisplayMedia when no size is set.
 */
async function applyScreenShareSettings(pub: LocalTrackPublication) {
    const track = pub.track;
    if (!track) return;
    const { resolution: res, fps } = screenShareSettings();
    const constraints: MediaTrackConstraints = { frameRate: fps };
    if (res !== 'Source') {
        const { width, height } = SCREEN_SHARE_RESOLUTIONS[res];
        constraints.width = { ideal: width };
        constraints.height = { ideal: height };
    }
    try {
        await track.mediaStreamTrack.applyConstraints(constraints);
    } catch (err) {
        log.warn('screen share constraints not applied:', err);
    }
    const sender = track.sender;
    if (!sender) return;
    try {
        const params = sender.getParameters();
        if (!params.encodings?.length) return;
        params.encodings.forEach(e => { e.maxFramerate = fps; });
        await sender.setParameters(params);
    } catch (err) {
        log.warn('screen share frame rate cap not applied:', err);
    }
}

function screenSharePublications(room: ReturnType<typeof useRoomContext>) {
    return Array.from(room.localParticipant.videoTrackPublications.values()).filter(
        p => p.source === Track.Source.ScreenShare && p.track,
    );
}

/**
 * The codec is fixed once a track is published. Another mode therefore means
 * publishing the running capture again (viewers see a short gap, nobody is
 * asked for the screen again).
 */
async function republishInCurrentMode(room: ReturnType<typeof useRoomContext>) {
    for (const pub of screenSharePublications(room)) {
        const track = pub.track as LocalVideoTrack;
        const { publish } = screenShareOptions();
        if (track.publishOptions?.degradationPreference === publish.degradationPreference) continue; // in this mode already
        await room.localParticipant.unpublishTrack(track, false);
        if (track.mediaStreamTrack.readyState !== 'live') continue; // sharing was stopped meanwhile
        track.mediaStreamTrack.contentHint = 'motion'; // see screenShareOptions
        try {
            await room.localParticipant.publishTrack(track, publish);
        } catch (err) {
            // Nobody sees it any more: do not keep capturing.
            track.stop();
            await room.localParticipant.setScreenShareEnabled(false);
            throw err;
        }
    }
}

export function useVideoQualitySync() {
    const room = useRoomContext();
    const videoQuality = useSettingsStore(s => s.videoQuality);
    const screenShareMode = useSettingsStore(s => s.screenShareMode);
    const screenShareResolution = useSettingsStore(s => s.screenShareResolution);
    const screenShareFps = useSettingsStore(s => s.screenShareFps);
    const screenShareAudio = useSettingsStore(s => s.screenShareAudio);

    // One change after the other: each brings the camera to the setting of that moment.
    // Also when the camera comes on, for changes made while it was off or being published.
    const cameraChange = useRef(Promise.resolve());
    useEffect(() => {
        const apply = () => {
            cameraChange.current = cameraChange.current
                .then(() => applyCameraQuality(room))
                .catch(err => log.warn('camera quality not applied:', err));
        };
        const onCamera = (pub: TrackPublication, participant: Participant) => {
            if (participant === room.localParticipant && pub.source === Track.Source.Camera) apply();
        };
        apply();
        room.on(RoomEvent.LocalTrackPublished, onCamera);
        room.on(RoomEvent.TrackUnmuted, onCamera);
        return () => {
            room.off(RoomEvent.LocalTrackPublished, onCamera);
            room.off(RoomEvent.TrackUnmuted, onCamera);
        };
    }, [room, videoQuality]);

    // A share that is already running follows changes immediately.
    useEffect(() => {
        for (const pub of screenSharePublications(room)) void applyScreenShareSettings(pub);
    }, [room, screenShareResolution, screenShareFps]);

    // One change of mode after the other: each looks at what is published by then.
    const modeChange = useRef(Promise.resolve());
    useEffect(() => {
        modeChange.current = modeChange.current
            .then(() => republishInCurrentMode(room))
            .catch(err => log.warn('screen share mode not applied:', err));
    }, [room, screenShareMode]);

    // Screen share audio is always captured (if the user ticks it in the
    // browser's picker) and only muted, so it can be switched on and off live.
    useEffect(() => {
        const pub = room.localParticipant.getTrackPublication(Track.Source.ScreenShareAudio);
        if (pub?.track) void (screenShareAudio ? pub.unmute() : pub.mute());
    }, [room, screenShareAudio]);

    // A newly started share gets the frame-rate cap and the audio setting.
    useEffect(() => {
        const onPublished = (pub: LocalTrackPublication) => {
            if (pub.source === Track.Source.ScreenShare) void applyScreenShareSettings(pub);
            if (pub.source === Track.Source.ScreenShareAudio && !useSettingsStore.getState().screenShareAudio) void pub.mute();
        };
        room.on(RoomEvent.LocalTrackPublished, onPublished);
        return () => {
            room.off(RoomEvent.LocalTrackPublished, onPublished);
        };
    }, [room]);

    return null;
}
