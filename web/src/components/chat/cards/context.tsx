import React, { createContext, useContext, useEffect, useState } from 'react';

/** What the cards in a chat can do; given by the chat panel. */
export interface CardActions {
    myId: string;
    nameOf: (id: string) => string;
    /** Responds to a card (null: takes the response back). Missing: read only. */
    respond?: (messageId: string, data: Record<string, unknown> | null) => void;
    /** Reminders (group chat only): set or (null) cancel. */
    remind?: (messageId: string, kind: 'event' | 'countdown', at: Date | null) => void;
    reminders?: Record<string, { at: string; sent: boolean }>;
    /** Posts an event with who is going already (group chat only); resolves to whether it was sent. */
    createEvent?: (title: string, at: number, place?: string, going?: string[]) => Promise<boolean>;
    /** Joins the group's voice room (dashboard group chat). */
    onJoinRoom?: () => void;
}

const Ctx = createContext<CardActions>({ myId: '', nameOf: () => 'Someone' });
export const CardActionsProvider = Ctx.Provider;
export const useCardActions = () => useContext(Ctx);

/** "You" or the member's name. */
export const useName = () => {
    const { myId, nameOf } = useCardActions();
    return (id: string) => (id === myId ? 'You' : nameOf(id));
};

/** The current time, updated every `ms` (none: never). */
export function useNow(ms: number | null) {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        if (ms === null) return;
        const t = setInterval(() => setNow(Date.now()), ms);
        return () => clearInterval(t);
    }, [ms]);
    return now;
}

export const formatWhen = (t: number) =>
    new Date(t).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** "in 2 h 5 min", "3 min ago". */
export function relative(t: number, now: number) {
    const d = t - now;
    const m = Math.round(Math.abs(d) / 60000);
    let s: string;
    if (m < 1) s = 'less than a minute';
    else if (m < 60) s = `${m} min`;
    else if (m < 48 * 60) s = `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`;
    else s = `${Math.round(m / 1440)} days`;
    return d >= 0 ? `in ${s}` : `${s} ago`;
}

/** Card colours inside own (red) and other bubbles. */
export function cardStyle(own: boolean) {
    return {
        muted: own ? 'text-white/75' : 'text-text-muted',
        accent: own ? 'text-white' : 'text-primary',
        soft: own ? 'bg-white/15 hover:bg-white/25' : 'bg-tint-strong hover:bg-black/10 dark:hover:bg-white/15',
        chosen: own ? 'bg-white text-bubble-own' : 'bg-primary text-white',
        line: own ? 'border-white/25' : 'border-line-subtle',
    };
}

/** Icon and kind line at the top of a card ("Event", "Checklist · 2/5"). */
export function CardHeader({ icon: Icon, label, title, own }: { icon: React.ComponentType<{ className?: string }>; label: string; title: string; own: boolean }) {
    return (
        <>
            <p className="font-semibold text-[15px] leading-snug break-words">{title}</p>
            <p className={`flex items-center gap-1 text-[11px] mt-1 mb-2.5 ${cardStyle(own).muted}`}>
                <Icon className="w-3 h-3" />
                {label}
            </p>
        </>
    );
}
