import './setup';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GAMES, screenShareOptions, screenShareSettings } from '@/lib/screen-share';
import { useSettingsStore } from '@/store/useSettingsStore';

const codecs = (...mimeTypes: string[]) => {
    (globalThis as Record<string, unknown>).RTCRtpSender = { getCapabilities: () => ({ codecs: mimeTypes.map(mimeType => ({ mimeType })) }) };
};

test('text and details is the default and sends what it always did', () => {
    useSettingsStore.setState({ screenShareResolution: 'Source', screenShareFps: 60 });
    const { capture, publish } = screenShareOptions();
    assert.deepEqual(capture.resolution, { width: 7680, height: 4320, frameRate: 60 });
    assert.deepEqual(publish, { videoCodec: 'vp9', screenShareEncoding: { maxBitrate: 50_000_000, maxFramerate: 60 }, degradationPreference: 'maintain-resolution' });
});

test('games: 1080p at 60 fps in H.264, whatever is chosen for details', () => {
    codecs('video/VP8', 'video/H264');
    useSettingsStore.setState({ screenShareMode: 'games', screenShareResolution: '4K', screenShareFps: 5 });
    assert.equal(screenShareSettings(), GAMES);
    const { capture, publish } = screenShareOptions();
    assert.deepEqual(capture, { audio: true, contentHint: 'motion', resolution: { width: 1920, height: 1080, frameRate: 60 } });
    assert.deepEqual(publish, { videoCodec: 'h264', screenShareEncoding: { maxBitrate: 12_000_000, maxFramerate: 60 }, degradationPreference: 'maintain-framerate' });
    codecs('video/VP8', 'video/VP9');
    assert.equal(screenShareOptions().publish.videoCodec, 'vp8');
    useSettingsStore.setState({ screenShareMode: 'detail' });
    assert.deepEqual(screenShareSettings(), { resolution: '4K', fps: 5 });
});
