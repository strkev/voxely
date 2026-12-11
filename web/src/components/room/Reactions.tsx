import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useDataChannel, type ReceivedDataMessage } from '@/lib/livekit-react';
import { Smile } from '@/lib/icons';
import { REACTIONS } from '@/lib/reactions';

/**
 * Emoji reactions.
 *
 * A reaction is one byte (the index into REACTIONS), sent end-to-end encrypted
 * over the room's data channel like the chat. Nothing is stored: a reaction
 * floats up for a few seconds and is gone. Only emojis from this list are ever
 * shown, so a peer cannot inject text or markup.
 */
const TOPIC = 'reaction';
const VISIBLE_MS = 3200;
const MAX_VISIBLE = 30;
/** Per sender: at most BURST reactions within BURST_WINDOW_MS are shown. */
const BURST = 6;
const BURST_WINDOW_MS = 2000;
/** Local send throttle, so holding a button doesn't flood the room. */
const SEND_GAP_MS = 200;

interface FloatingReaction {
    id: number;
    emoji: string;
    name: string;
    left: number; // percent of the stage width
}

interface ReactionsContextValue {
    react: (index: number) => void;
}

const ReactionsContext = createContext<ReactionsContextValue | null>(null);

export function ReactionsProvider({ children }: { children: React.ReactNode }) {
    const [items, setItems] = useState<FloatingReaction[]>([]);
    const nextId = useRef(0);
    const recentBySender = useRef(new Map<string, number[]>());
    const lastSent = useRef(0);
    const timers = useRef(new Set<ReturnType<typeof setTimeout>>());

    useEffect(() => {
        const pending = timers.current;
        return () => pending.forEach(clearTimeout);
    }, []);

    const show = useCallback((index: number, name: string) => {
        const id = nextId.current++;
        const item: FloatingReaction = { id, emoji: REACTIONS[index], name, left: 8 + Math.random() * 84 };
        setItems(prev => [...prev.slice(-(MAX_VISIBLE - 1)), item]);
        const t = setTimeout(() => {
            timers.current.delete(t);
            setItems(prev => prev.filter(r => r.id !== id));
        }, VISIBLE_MS);
        timers.current.add(t);
    }, []);

    const onMessage = useCallback((msg: ReceivedDataMessage) => {
        if (msg.payload.length !== 1 || !msg.from) return;
        const index = msg.payload[0];
        if (index >= REACTIONS.length) return;

        const sender = msg.from.identity;
        const now = Date.now();
        const recent = (recentBySender.current.get(sender) ?? []).filter(t => now - t < BURST_WINDOW_MS);
        if (recent.length >= BURST) return;
        recent.push(now);
        recentBySender.current.set(sender, recent);

        show(index, msg.from.name || sender);
    }, [show]);

    const { send } = useDataChannel(TOPIC, onMessage);

    const react = useCallback((index: number) => {
        if (index < 0 || index >= REACTIONS.length) return;
        const now = Date.now();
        if (now - lastSent.current < SEND_GAP_MS) return;
        lastSent.current = now;
        show(index, 'You');
        send(new Uint8Array([index])).catch(() => { /* a lost reaction is not worth an error */ });
    }, [send, show]);

    return (
        <ReactionsContext.Provider value={{ react }}>
            {children}
            <div className="reactions-layer" aria-hidden="true">
                {items.map(r => (
                    <div key={r.id} className="reaction-float" style={{ left: `${r.left}%` }}>
                        <span className="reaction-float__emoji">{r.emoji}</span>
                        <span className="reaction-float__name">{r.name}</span>
                    </div>
                ))}
            </div>
        </ReactionsContext.Provider>
    );
}

/** Smile button in the control bar; opens a row of emojis. */
export function ReactionButton({ open, onToggle }: { open: boolean; onToggle: () => void }) {
    const ctx = useContext(ReactionsContext);
    if (!ctx) return null;

    return (
        <div className="relative flex items-stretch border rounded-full transition-colors shadow-sm bg-surface border-line">
            <button
                onClick={onToggle}
                aria-label="Send a reaction"
                aria-expanded={open}
                title="Reactions"
                className="flex items-center gap-2.5 px-4 py-2.5 text-sm font-medium rounded-full transition-colors text-text-main hover:bg-tint"
            >
                <Smile className="w-5 h-5 shrink-0" />
            </button>

            {open && (
                <div
                    role="menu"
                    aria-label="Reactions"
                    className="absolute bottom-full right-0 sm:right-auto sm:left-1/2 sm:-translate-x-1/2 mb-2 z-(--z-dropdown) flex gap-1 p-1.5 rounded-full bg-raised border border-line shadow-xl animate-in fade-in slide-in-from-bottom-2"
                >
                    {REACTIONS.map((emoji, i) => (
                        <button
                            key={emoji}
                            role="menuitem"
                            onClick={() => ctx.react(i)}
                            aria-label={`React with ${emoji}`}
                            className="w-10 h-10 rounded-full text-2xl leading-none flex items-center justify-center hover:bg-tint hover:scale-110 active:scale-95 transition-transform"
                        >
                            {emoji}
                        </button>
                    ))}
                </div>
            )}
        </div>
    );
}
