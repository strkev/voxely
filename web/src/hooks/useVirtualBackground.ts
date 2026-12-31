import { useEffect, useRef } from 'react';
import { useRoomContext } from '@/lib/livekit-react';
import { RoomEvent, Track, type LocalVideoTrack, type Participant, type Room, type TrackPublication } from 'livekit-client';
import type { BackgroundProcessorWrapper, SwitchBackgroundProcessorOptions } from '@livekit/track-processors';
import { useSettingsStore } from '@/store/useSettingsStore';
import { logger } from '@/lib/log';

const log = logger('virtual-background');

/** The chosen effect; null for none (also "Image" before an image is chosen). */
function chosenEffect(): SwitchBackgroundProcessorOptions | null {
    const { virtualBackground, virtualBackgroundImage, blurRadius } = useSettingsStore.getState();
    if (virtualBackground === 'blur') return { mode: 'background-blur', blurRadius };
    if (virtualBackground === 'image' && virtualBackgroundImage) return { mode: 'virtual-background', imagePath: virtualBackgroundImage };
    return null;
}

/**
 * Brings the camera to the chosen effect. Without one there is no processor
 * at all: the camera goes to the encoder directly, and MediaPipe (9 MB) is
 * only loaded by those who use it.
 */
async function applyBackground(room: Room): Promise<void> {
    const track = room.localParticipant.getTrackPublication(Track.Source.Camera)?.track as LocalVideoTrack | undefined;
    if (!track || track.isMuted || track.mediaStreamTrack.readyState !== 'live') return; // runs again when the camera comes on
    const effect = chosenEffect();
    const processor = track.getProcessor() as BackgroundProcessorWrapper | undefined;
    if (!effect) {
        // Only switching the processor to "disabled" would leave it running.
        if (processor) await track.stopProcessor();
        return;
    }
    if (processor) {
        await processor.switchTo(effect);
        return;
    }
    const { BackgroundProcessor } = await import('@livekit/track-processors');
    let started = () => {};
    const firstFrame = new Promise<void>(resolve => (started = resolve));
    await track.setProcessor(BackgroundProcessor({
        ...effect,
        // Self-hosted MediaPipe assets (no CDN – required by our CSP).
        assetPaths: {
            tasksVisionFileSet: '/vendor/mediapipe-0.10.14/wasm',
            modelAssetPath: '/vendor/mediapipe-0.10.14/models/selfie_segmenter.tflite',
        },
        onFrameProcessed: () => started(),
    }));
    // Removed while it prepares its first frame, the processor would use MediaPipe
    // after closing it, which freezes the page. The next change waits until then
    // (not forever: a camera switched off meanwhile delivers no frames).
    await Promise.race([firstFrame, new Promise(r => setTimeout(r, 3000))]);
}

export function useVirtualBackground() {
    const room = useRoomContext();
    const bgOption = useSettingsStore(s => s.virtualBackground);
    const bgImage = useSettingsStore(s => s.virtualBackgroundImage);
    const blurRadius = useSettingsStore(s => s.blurRadius);

    // One change after the other: each looks at what is chosen by then.
    const change = useRef(Promise.resolve());
    useEffect(() => {
        const apply = () => {
            change.current = change.current
                .then(() => applyBackground(room))
                .catch(err => log.error('Failed to apply:', err));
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
    }, [room, bgOption, bgImage, blurRadius]);
    // LiveKit destroys the processor with its track, when the call ends.
}
