/**
 * The camera quality chosen by the user, in a running call. LiveKit reads
 * capture size and bitrate when a camera is published; later changes have to
 * reach the running camera, one that is switched off, and one that has not
 * been switched on yet.
 */
import { Track, type LocalVideoTrack, type Room } from 'livekit-client';
import { useSettingsStore, VIDEO_PRESETS } from '@/store/useSettingsStore';

/**
 * Brings the call's camera to the quality in the settings. Does nothing if it
 * is there already, so it can be called whenever something changed.
 */
export async function applyCameraQuality(room: Room): Promise<void> {
    const { width, height, frameRate, maxBitrate } = VIDEO_PRESETS[useSettingsStore.getState().videoQuality];
    const videoEncoding = { maxBitrate, maxFramerate: frameRate };

    // For a camera that is switched on for the first time later.
    room.options.videoCaptureDefaults = { ...room.options.videoCaptureDefaults, resolution: { width, height, frameRate } };
    room.options.publishDefaults = { ...room.options.publishDefaults, videoEncoding };

    const track = room.localParticipant.getTrackPublication(Track.Source.Camera)?.track as LocalVideoTrack | undefined;
    // Restarting a camera that is off would switch it on: it gets the quality when it is unmuted.
    if (!track?.publishOptions || track.isMuted) return;
    const now = track.publishOptions.videoEncoding;
    if (now?.maxBitrate === maxBitrate && now.maxFramerate === frameRate && track.constraints.width === width) return;

    const before = track.publishOptions;
    track.publishOptions = { ...before, videoEncoding };
    // LiveKit only sets a new bitrate when the size changed. A camera that cannot
    // do more than before keeps its size, but is to get the new bitrate.
    track.lastEncodedDimensions = undefined;
    try {
        // Without a device LiveKit would open the default camera. The track's own
        // constraints lack it for a moment while a camera is being changed.
        const deviceId = room.options.videoCaptureDefaults.deviceId ?? (await track.getDeviceId(false));
        await track.restartTrack({ deviceId, resolution: { width, height, frameRate } });
    } catch (err) {
        track.publishOptions = before;
        throw err;
    }
    // Switched off meanwhile: LiveKit has opened the camera again nevertheless.
    if (track.isMuted) track.mediaStreamTrack.stop();
}
