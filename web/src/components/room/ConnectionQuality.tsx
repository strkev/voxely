import React, { useEffect, useState } from 'react';
import { ConnectionQuality, type Participant } from 'livekit-client';
import { useConnectionQuality, useLocalParticipant } from '@/lib/livekit-react';
import { AlertCircle } from '@/lib/icons';

const LABEL: Record<ConnectionQuality, string> = {
    [ConnectionQuality.Excellent]: 'Excellent connection',
    [ConnectionQuality.Good]: 'Good connection',
    [ConnectionQuality.Poor]: 'Weak connection',
    [ConnectionQuality.Lost]: 'Connection lost',
    [ConnectionQuality.Unknown]: '',
};

const BARS: Record<ConnectionQuality, number> = {
    [ConnectionQuality.Excellent]: 3,
    [ConnectionQuality.Good]: 2,
    [ConnectionQuality.Poor]: 1,
    [ConnectionQuality.Lost]: 0,
    [ConnectionQuality.Unknown]: 0,
};

/** Three signal bars for a participant tile. Hidden until LiveKit has a measurement. */
export function ConnectionQualityBars({ participant }: { participant?: Participant }) {
    const quality = useConnectionQuality(participant);
    if (quality === ConnectionQuality.Unknown) return null;

    const filled = BARS[quality];
    const tone =
        quality === ConnectionQuality.Lost ? 'text-danger'
        : quality === ConnectionQuality.Poor ? 'text-amber-500'
        : 'text-success';

    return (
        <span className={`flex items-end gap-[2px] h-3.5 ${tone}`} title={LABEL[quality]} role="img" aria-label={LABEL[quality]}>
            {[1, 2, 3].map(i => (
                <span
                    key={i}
                    className={`w-[3px] rounded-sm ${i <= filled ? 'bg-current' : 'bg-current opacity-25'}`}
                    style={{ height: `${i * 33}%` }}
                />
            ))}
        </span>
    );
}

/** How long the own connection must stay weak (or good again) before the hint changes. */
const SHOW_AFTER_MS = 4000;
const HIDE_AFTER_MS = 3000;

/**
 * A small notice at the top of the room while the own connection is weak.
 * LiveKit lowers the video layers it sends and receives on its own; this only
 * tells the user why the picture got worse.
 */
export function WeakConnectionNotice() {
    const { localParticipant } = useLocalParticipant();
    const quality = useConnectionQuality(localParticipant);
    const weak = quality === ConnectionQuality.Poor || quality === ConnectionQuality.Lost;
    const [visible, setVisible] = useState(false);

    useEffect(() => {
        if (weak === visible) return;
        const t = setTimeout(() => setVisible(weak), weak ? SHOW_AFTER_MS : HIDE_AFTER_MS);
        return () => clearTimeout(t);
    }, [weak, visible]);

    if (!visible) return null;

    return (
        <div
            role="status"
            className="pointer-events-auto flex items-center gap-2 max-w-[calc(100vw-2rem)] px-4 py-2 rounded-full bg-raised border border-line shadow-lg text-sm text-text-main animate-in"
        >
            <AlertCircle className="w-4 h-4 shrink-0 text-amber-500" />
            <span>
                {quality === ConnectionQuality.Lost
                    ? 'Your connection dropped out. Audio and video may freeze.'
                    : 'Your connection is weak. Video quality is lowered automatically.'}
            </span>
        </div>
    );
}
