import { useCallback, useEffect, useState } from 'react';
import { Room, RoomEvent, type BaseKeyProvider } from 'livekit-client';
import { useSettingsStore, VIDEO_PRESETS, type VideoQuality } from '@/store/useSettingsStore';
import { resolvePreferredDevice } from '@/lib/devices';
import { webAudioMix } from '@/lib/audio-playback';

/**
 * Builds the LiveKit Room with Voxely's media settings (end-to-end encryption,
 * capture defaults, codecs). devicesReady turns true once the saved devices
 * have been matched against the ones present right now.
 */
export function useRoomBuilder(hydrated: boolean, videoQuality: VideoQuality, screenShareFps: number) {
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
    const buildRoom = useCallback(({ worker, keyProvider }: { worker: Worker; keyProvider: BaseKeyProvider }) => {
        const mix = webAudioMix();
        const room = new Room({
            encryption: { keyProvider, worker },
            // Each viewer only receives the quality its tile needs (camera and
            // screen share alike); video of tiles that are hidden or in a
            // background tab is paused. 'screen' keeps the full sharpness on
            // high-DPI displays, so a large tile still gets the top layer.
            adaptiveStream: { pixelDensity: 'screen' },
            // Publishers stop encoding layers nobody is subscribed to – saves
            // upload and CPU, especially on laptops and phones.
            dynacast: true,
            // Remote audio plays through a Web Audio gain node instead of the
            // <audio> element's volume, so a person can be turned up above 100 %
            // (per-person volume goes up to 200 %, see VolumeModal).
            webAudioMix: mix,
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
        });
        // LiveKit resumes a context of ours when it connects, but leaves it running afterwards.
        if (typeof mix === 'object') room.on(RoomEvent.Disconnected, () => void mix.audioContext.suspend());
        return room;
    }, [videoDeviceId, audioDeviceId, qPreset, screenShareFps]);

    return { buildRoom, devicesReady: !!startDevices };
}
