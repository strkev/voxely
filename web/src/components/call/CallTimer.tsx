import { useEffect, useState } from 'react';
import { useCallStore } from '@/store/useCallStore';

/** Time since the current call started, as mm:ss (h:mm:ss after an hour). */
export function useCallElapsed(): string {
    const startedAt = useCallStore(s => s.startedAt);
    const [now, setNow] = useState(Date.now());
    useEffect(() => {
        const t = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(t);
    }, []);
    const s = Math.max(0, Math.floor((now - (startedAt ?? now)) / 1000));
    const mm = String(Math.floor(s / 60) % 60).padStart(2, '0');
    const ss = String(s % 60).padStart(2, '0');
    return s >= 3600 ? `${Math.floor(s / 3600)}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** "● In call · 12:34" pill for the room's top bar; `compact` (phones): only the time. */
export function CallTimer({ compact = false }: { compact?: boolean }) {
    const elapsed = useCallElapsed();
    return (
        <div
            className={`shrink-0 flex items-center gap-1.5 h-[42px] ${compact ? 'px-3' : 'px-3.5'} rounded-2xl text-xs font-semibold tabular-nums backdrop-blur-md shadow-sm border bg-glass border-glass-line text-status-online`}
            title="Time in this call"
        >
            <span className="w-1.5 h-1.5 rounded-full bg-status-online animate-pulse" />
            {compact ? elapsed : `In call · ${elapsed}`}
        </div>
    );
}
