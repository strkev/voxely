import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useRoomContext } from '@/lib/livekit-react';
import { X, ArrowUp, ArrowDown } from '@/lib/icons';
import { useSettingsStore } from '@/store/useSettingsStore';
import { Track } from 'livekit-client';
import { describeStream, streamStats } from '@/lib/stream-stats';

interface StatsState {
    sentBytes: number;
    receivedBytes: number;
    sentRate: string;
    receivedRate: string;
    /** Shared screens: your own first, then the ones you watch. */
    streams: { id: string; text: string }[];
}

/** Bits per second in the fitting unit: bps, kbps, Mbps, Gbps. */
function formatRate(bps: number): string {
    const units = ['bps', 'kbps', 'Mbps', 'Gbps'];
    let i = 0;
    while (bps >= 1000 && i < units.length - 1) {
        bps /= 1000;
        i++;
    }
    return `${i === 0 ? Math.round(bps) : bps.toFixed(1)} ${units[i]}`;
}

/** Bytes in the fitting unit (KB, MB, GB, TB); empty below 1 KB. */
function formatBytes(bytes: number): string {
    const units = ['KB', 'MB', 'GB', 'TB'];
    let v = bytes / 1024;
    if (v < 1) return '';
    let i = 0;
    while (v >= 1024 && i < units.length - 1) {
        v /= 1024;
        i++;
    }
    return `${parseFloat(v.toFixed(1))} ${units[i]}`;
}

const POS_KEY = 'dev-overlay-pos';
const MARGIN = 8;

type Pos = { x: number; y: number };

function loadPos(): Pos | null {
    try {
        const p = JSON.parse(localStorage.getItem(POS_KEY) || 'null');
        return p && typeof p.x === 'number' && typeof p.y === 'number' ? p : null;
    } catch {
        return null;
    }
}

/** Keeps the overlay fully on screen. */
function clamp(pos: Pos, el: HTMLElement | null): Pos {
    const w = el?.offsetWidth ?? 0;
    const h = el?.offsetHeight ?? 0;
    return {
        x: Math.min(Math.max(MARGIN, pos.x), Math.max(MARGIN, window.innerWidth - w - MARGIN)),
        y: Math.min(Math.max(MARGIN, pos.y), Math.max(MARGIN, window.innerHeight - h - MARGIN)),
    };
}

/**
 * Upload / download bitrate of this connection and how shared screens run (Settings → Interface →
 * Developer Overlay). Floats above everything and can be dragged anywhere;
 * the position is remembered.
 */
export function DevInfoOverlay() {
    const room = useRoomContext();
    const setShowDevInfo = useSettingsStore(s => s.setShowDevInfo);
    const elRef = useRef<HTMLDivElement>(null);
    // null until placed: then top centre, below the room's topbar.
    const [pos, setPos] = useState<Pos | null>(loadPos);
    const dragRef = useRef<{ dx: number; dy: number; id: number } | null>(null);
    const [dragging, setDragging] = useState(false);
    const posRef = useRef(pos);
    posRef.current = pos;

    const [stats, setStats] = useState<StatsState>({
        sentBytes: 0,
        receivedBytes: 0,
        sentRate: formatRate(0),
        receivedRate: formatRate(0),
        streams: [],
    });

    const [mounted, setMounted] = useState(false);
    useEffect(() => {
        const t = setTimeout(() => setMounted(true), 0);
        return () => clearTimeout(t);
    }, []);

    const lastStatsRef = useRef<{ sent: number; received: number; time: number } | null>(null);

    useEffect(() => {
        const update = async () => {
            let totalSent = 0;
            let totalReceived = 0;
            const streams: StatsState['streams'] = [];
            const addStream = (pub: { source: Track.Source; trackSid: string }, report: RTCStatsReport | undefined) => {
                const s = pub.source === Track.Source.ScreenShare ? streamStats(report) : undefined;
                if (s) streams.push({ id: pub.trackSid, text: describeStream(s) });
            };

            const localTracks = Array.from(room.localParticipant.trackPublications.values());
            for (const pub of localTracks) {
                if (pub.track) {
                    try {
                        const report = await pub.track.getRTCStatsReport();
                        addStream(pub, report);
                        report?.forEach(stat => {
                            if (stat.type === 'outbound-rtp' && stat.bytesSent) {
                                totalSent += stat.bytesSent;
                            }
                        });
                    } catch { /* ignore */ }
                }
            }

            const remoteParticipants = Array.from(room.remoteParticipants.values());
            for (const p of remoteParticipants) {
                const tracks = Array.from(p.trackPublications.values());
                for (const pub of tracks) {
                    if (pub.track) {
                        try {
                            const report = await pub.track.getRTCStatsReport();
                            addStream(pub, report);
                            report?.forEach(stat => {
                                if (stat.type === 'inbound-rtp' && stat.bytesReceived) {
                                    totalReceived += stat.bytesReceived;
                                }
                            });
                        } catch { /* ignore */ }
                    }
                }
            }

            const now = Date.now();

            if (lastStatsRef.current) {
                const elapsedSeconds = (now - lastStatsRef.current.time) / 1000;
                if (elapsedSeconds > 0) {
                    const sentDiff = Math.max(0, totalSent - lastStatsRef.current.sent);
                    const receivedDiff = Math.max(0, totalReceived - lastStatsRef.current.received);

                    const sentBitrate = (sentDiff * 8) / elapsedSeconds;
                    const receivedBitrate = (receivedDiff * 8) / elapsedSeconds;

                    setStats({
                        sentBytes: totalSent,
                        receivedBytes: totalReceived,
                        sentRate: formatRate(sentBitrate),
                        receivedRate: formatRate(receivedBitrate),
                        streams,
                    });
                }
            } else {
                setStats(prev => ({ ...prev, sentBytes: totalSent, receivedBytes: totalReceived, streams }));
            }

            lastStatsRef.current = { sent: totalSent, received: totalReceived, time: now };
        };

        const interval = setInterval(update, 2000);
        update();
        return () => clearInterval(interval);
    }, [room]);


    // First placement, and back on screen when the window shrinks or the overlay grows.
    useEffect(() => {
        if (!mounted) return;
        const place = () => setPos(p => {
            const el = elRef.current;
            if (p) return clamp(p, el);
            const headerH = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--header-height')) || 64;
            return clamp({ x: (window.innerWidth - (el?.offsetWidth ?? 0)) / 2, y: headerH + 70 }, el);
        });
        place();
        window.addEventListener('resize', place);
        return () => window.removeEventListener('resize', place);
    }, [mounted, stats.streams.length]);

    const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
        if (e.button !== 0 || (e.target as HTMLElement).closest('button') || !pos) return;
        dragRef.current = { dx: e.clientX - pos.x, dy: e.clientY - pos.y, id: e.pointerId };
        e.currentTarget.setPointerCapture(e.pointerId);
        setDragging(true);
    };
    const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
        const d = dragRef.current;
        if (!d || d.id !== e.pointerId) return;
        const next = clamp({ x: e.clientX - d.dx, y: e.clientY - d.dy }, elRef.current);
        posRef.current = next;
        setPos(next);
    };
    const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
        if (!dragRef.current || dragRef.current.id !== e.pointerId) return;
        dragRef.current = null;
        setDragging(false);
        if (posRef.current) localStorage.setItem(POS_KEY, JSON.stringify(posRef.current));
    };

    if (!mounted || typeof document === 'undefined') return null;

    return createPortal(
        <div
            ref={elRef}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            className={`fixed z-(--z-dev) flex items-center gap-3 min-h-[42px] max-w-[calc(100vw-1rem)] pl-4 pr-1.5 rounded-2xl bg-glass backdrop-blur-md border border-glass-line text-text-main select-none touch-none transition-shadow ${dragging ? 'cursor-grabbing shadow-xl' : 'cursor-grab shadow-lg'}`}
            style={{ left: pos?.x ?? 0, top: pos?.y ?? 0, visibility: pos ? 'visible' : 'hidden' }}
            aria-label="Connection stats"
            title="Drag to move"
        >
            <div className="py-2 text-xs font-medium tabular-nums">
                <div className="flex items-center gap-3">
                    <div className="flex items-center gap-1.5" title="Sending">
                        <ArrowUp className="w-3.5 h-3.5 text-status-online" />
                        <span>{stats.sentRate}</span>
                        {formatBytes(stats.sentBytes) && <span className="text-text-faint hidden sm:inline">{formatBytes(stats.sentBytes)}</span>}
                    </div>
                    <div className="w-px h-4 bg-line" />
                    <div className="flex items-center gap-1.5" title="Receiving">
                        <ArrowDown className="w-3.5 h-3.5 text-chart-blue" />
                        <span>{stats.receivedRate}</span>
                        {formatBytes(stats.receivedBytes) && <span className="text-text-faint hidden sm:inline">{formatBytes(stats.receivedBytes)}</span>}
                    </div>
                </div>
                {stats.streams.map(s => (
                    <div key={s.id} data-stream-stats className="pt-1 text-text-muted" title="Shared screen">{s.text}</div>
                ))}
            </div>
            <button
                onClick={() => setShowDevInfo(false)}
                className="p-1.5 rounded-xl text-text-muted hover:text-text-main hover:bg-tint transition-colors cursor-pointer"
                title="Close stats"
                aria-label="Close stats"
            >
                <X className="w-3.5 h-3.5" />
            </button>
        </div>,
        document.body,
    );
}
