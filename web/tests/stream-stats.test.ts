import './setup';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeStream, streamStats } from '@/lib/stream-stats';

const report = (...stats: Record<string, unknown>[]) => new Map(stats.map(s => [s.id as string, s])) as never;

test('your own share: captured and sent frames, codec, encoder and limit', () => {
    const s = streamStats(report(
        { id: 'S', type: 'media-source', kind: 'video', framesPerSecond: 25.4 },
        { id: 'C', type: 'codec', mimeType: 'video/H264' },
        { id: 'O', type: 'outbound-rtp', kind: 'video', codecId: 'C', framesPerSecond: 24, frameWidth: 1920, frameHeight: 1080, powerEfficientEncoder: true, qualityLimitationReason: 'bandwidth' },
    ))!;
    assert.deepEqual(s, { captured: 25, fps: 24, width: 1920, height: 1080, codec: 'H264', hardware: true, limitedBy: 'bandwidth' });
    assert.equal(describeStream(s), '1920×1080 H264 (graphics card) · 25 fps captured, 24 sent · limited by upload');
});

test('a watched share: no captured frames, nothing a browser does not tell', () => {
    const s = streamStats(report(
        { id: 'C', type: 'codec', mimeType: 'video/VP9' },
        { id: 'small', type: 'inbound-rtp', kind: 'video', codecId: 'C', framesPerSecond: 60, frameWidth: 320, frameHeight: 180 },
        { id: 'I', type: 'inbound-rtp', kind: 'video', codecId: 'C', framesPerSecond: 59.6, frameWidth: 2560, frameHeight: 1440, qualityLimitationReason: 'none' },
    ))!;
    assert.equal(describeStream(s), '2560×1440 VP9 · 60 fps');
});

test('nothing sent yet', () => {
    assert.equal(streamStats(undefined), undefined);
    assert.equal(streamStats(report({ id: 'O', type: 'outbound-rtp', kind: 'video' })), undefined);
});
