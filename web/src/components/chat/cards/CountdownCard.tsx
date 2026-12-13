import React, { useEffect, useRef, useState } from 'react';
import { Bell, BellOff, Timer } from '@/lib/icons';
import type { ChatCard } from '@/lib/chat-message';
import { CardHeader, cardStyle, formatWhen, useCardActions, useNow } from './context';

interface Props {
    id: string;
    title: string;
    card: Extract<ChatCard, { kind: 'countdown' }>;
    own: boolean;
}

const pad = (n: number) => String(n).padStart(2, '0');

function remaining(ms: number) {
    const s = Math.max(0, Math.ceil(ms / 1000));
    const d = Math.floor(s / 86400);
    const clock = `${pad(Math.floor((s % 86400) / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
    return d ? `${d}d ${clock}` : clock;
}

/** Ticks down to a time; members can ask for a push when it ends (group chat). */
export function CountdownCard({ id, title, card, own }: Props) {
    const { remind, reminders } = useCardActions();
    const st = cardStyle(own);
    const [ended, setEnded] = useState(() => Date.now() >= card.at);
    const now = useNow(ended ? null : 1000);
    // Ended while on screen: a short pop.
    const wasRunning = useRef(!ended);
    useEffect(() => {
        if (!ended && now >= card.at) setEnded(true);
    }, [now, card.at, ended]);

    const reminder = reminders?.[id];
    const on = !!reminder && !reminder.sent;

    return (
        <div className="min-w-[14rem] not-italic">
            <CardHeader icon={Timer} label="Countdown" title={title} own={own} />
            {ended ? (
                <p className={`text-2xl font-bold ${wasRunning.current ? 'animate-card-pop' : ''}`}>Time&apos;s up!</p>
            ) : (
                <p className="text-3xl font-bold tabular-nums tracking-tight" aria-live="off">{remaining(card.at - now)}</p>
            )}
            <p className={`text-xs mt-0.5 ${st.muted}`}>{ended ? 'Ended' : 'Ends'} {formatWhen(card.at)}</p>

            {remind && !ended && (
                <button
                    type="button"
                    onClick={() => remind(id, 'countdown', on ? null : new Date(card.at))}
                    className={`flex items-center gap-1.5 mt-3 text-xs font-semibold hover:underline ${st.accent}`}
                >
                    {on ? <><Bell className="w-3.5 h-3.5" /> You get notified</> : <><BellOff className="w-3.5 h-3.5" /> Notify me</>}
                </button>
            )}
        </div>
    );
}
