/**
 * What WebRTC reports about a shared screen, for the developer overlay: where
 * a stream loses frames is visible in which of the numbers drops.
 */

export interface StreamStats {
    /** Frames per second taken from the screen (only for your own share). */
    captured?: number;
    /** Frames per second sent, or shown when watching someone else's share. */
    fps: number;
    width: number;
    height: number;
    /** 'VP9', 'H264', … */
    codec: string;
    /** Encoded or decoded by the graphics card (true) or the processor; not every browser tells. */
    hardware?: boolean;
    /** What holds the encoder back, if anything does. */
    limitedBy?: 'cpu' | 'bandwidth' | 'other';
}

type Stat = Record<string, unknown> & { id: string; type: string };
/** The part of RTCStatsReport used here (a Map in the tests). */
export type StatsReport = { forEach(fn: (stat: Stat) => void): void };

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** Reads one video track's report; undefined while nothing is sent or received. */
export function streamStats(report: StatsReport | undefined): StreamStats | undefined {
    if (!report) return undefined;
    const byId = new Map<string, Stat>();
    report.forEach(s => byId.set(s.id, s));
    let rtp: Stat | undefined;
    let source: Stat | undefined;
    for (const s of byId.values()) {
        if (s.type === 'media-source' && s.kind === 'video') source = s;
        // Several layers of one track: the largest is what people see in a big tile.
        if ((s.type === 'outbound-rtp' || s.type === 'inbound-rtp') && s.kind === 'video' && num(s.frameWidth) > num(rtp?.frameWidth)) rtp = s;
    }
    if (!rtp) return undefined;
    const sent = rtp.type === 'outbound-rtp';
    const mime = byId.get(String(rtp.codecId))?.mimeType;
    const hardware = sent ? rtp.powerEfficientEncoder : rtp.powerEfficientDecoder;
    const reason = rtp.qualityLimitationReason;
    return {
        captured: sent && source ? Math.round(num(source.framesPerSecond)) : undefined,
        fps: Math.round(num(rtp.framesPerSecond)),
        width: num(rtp.frameWidth),
        height: num(rtp.frameHeight),
        codec: typeof mime === 'string' ? mime.replace(/^video\//i, '') : '',
        hardware: typeof hardware === 'boolean' ? hardware : undefined,
        limitedBy: reason === 'cpu' || reason === 'bandwidth' || reason === 'other' ? reason : undefined,
    };
}

const LIMITS = { cpu: 'limited by processor', bandwidth: 'limited by upload', other: 'limited' };

/** One line for the overlay, e.g. "1920×1080 H264 (graphics card) · 60 fps captured, 58 sent". */
export function describeStream(s: StreamStats): string {
    const how = s.hardware === undefined ? '' : s.hardware ? ' (graphics card)' : ' (processor)';
    const fps = s.captured === undefined ? `${s.fps} fps` : `${s.captured} fps captured, ${s.fps} sent`;
    return [`${s.width}×${s.height} ${s.codec}${how}`.trim(), fps, s.limitedBy && LIMITS[s.limitedBy]].filter(Boolean).join(' · ');
}
