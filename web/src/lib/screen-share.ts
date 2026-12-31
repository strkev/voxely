/**
 * How a screen is captured and sent. Two modes:
 *
 *  - detail: every pixel counts (text, code, slides). Frame rate and size as
 *    chosen by the user; if the connection or the computer cannot keep up,
 *    frames are dropped and the picture stays sharp.
 *  - games: movement counts. 1080p at 60 fps in H.264, which graphics cards
 *    encode themselves (hardly any can encode VP9, so that takes processor
 *    time away from the game). If something cannot keep up, the picture gets
 *    softer and stays smooth.
 */
import type { ScreenShareCaptureOptions, TrackPublishOptions } from 'livekit-client';
import {
    screenShareCaptureResolution, useSettingsStore,
    type ScreenShareFps, type ScreenShareResolution,
} from '@/store/useSettingsStore';

export const GAMES: { resolution: ScreenShareResolution; fps: ScreenShareFps; maxBitrate: number } = {
    resolution: '1080p',
    fps: 60,
    maxBitrate: 12_000_000,
};

function canSend(mimeType: string): boolean {
    const codecs = typeof RTCRtpSender === 'undefined' ? undefined : RTCRtpSender.getCapabilities?.('video')?.codecs;
    return !!codecs?.some(c => c.mimeType.toLowerCase() === mimeType);
}

/** Frame rate and size to capture with, from the current settings. */
export function screenShareSettings(): { resolution: ScreenShareResolution; fps: ScreenShareFps } {
    const { screenShareMode, screenShareResolution, screenShareFps } = useSettingsStore.getState();
    return screenShareMode === 'games' ? GAMES : { resolution: screenShareResolution, fps: screenShareFps };
}

/** Capture and publish options for a screen share, from the current settings. */
export function screenShareOptions() {
    const games = useSettingsStore.getState().screenShareMode === 'games';
    const { resolution, fps } = screenShareSettings();
    const capture: ScreenShareCaptureOptions = { audio: true, resolution: screenShareCaptureResolution(resolution, fps) };
    const publish: TrackPublishOptions = games
        ? {
            // A browser built without H.264: VP8 is the cheapest one left.
            videoCodec: canSend('video/h264') ? 'h264' : 'vp8',
            screenShareEncoding: { maxBitrate: GAMES.maxBitrate, maxFramerate: fps },
            degradationPreference: 'maintain-framerate',
        }
        : {
            videoCodec: 'vp9',
            screenShareEncoding: { maxBitrate: 50_000_000, maxFramerate: fps },
            degradationPreference: 'maintain-resolution',
        };
    // Without it browsers treat H.264 and VP8 screen shares as slides (few frames);
    // for VP9 LiveKit sets the same.
    if (games) capture.contentHint = 'motion';
    return { capture, publish };
}
