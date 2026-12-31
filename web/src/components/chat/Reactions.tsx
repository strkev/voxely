import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Plus } from '@/lib/icons';
import { MORE_REACTIONS, REACTIONS, type ReactionGroup } from '@/lib/reactions';
import { keepInView } from './cards/keepInView';

const MARGIN = 8;
const GAP = 6;
/** More different emojis than this are summed up as "+3". */
const MAX_CHIPS = 6;

/** Who reacted, as a tooltip: "👍 You, Kim". */
const names = (g: ReactionGroup) => `${g.emoji} ${g.people.map(p => p.name).join(', ')}`;

/**
 * The reactions to a message: a row of its own below the bubble, tucked under
 * its edge. It is never wider than a bubble and never changes the bubble's size.
 */
export function ReactionChips({ groups, isOwn, onReact }: { groups: ReactionGroup[]; isOwn: boolean; onReact?: (emoji: string | null) => void }) {
    const ref = useRef<HTMLDivElement>(null);
    const [all, setAll] = useState(false);
    const shown = all ? groups : groups.slice(0, MAX_CHIPS);
    const rest = groups.length - shown.length;
    // A new row pushes the end of the chat down: stay on it.
    useEffect(() => {
        if (ref.current) keepInView(ref.current);
    }, [shown.length]);
    const chip = 'inline-flex items-center gap-1 h-6 px-2 rounded-full border text-xs font-medium leading-none shadow-sm transition-colors';
    return (
        <div ref={ref} role="group" aria-label="Reactions" className={`relative z-[1] -mt-2 flex flex-wrap gap-1 max-w-[85%] px-3 ${isOwn ? 'self-end justify-end' : 'self-start'}`}>
            {shown.map(g => (
                <button
                    key={g.emoji}
                    type="button"
                    disabled={!onReact}
                    onClick={() => onReact?.(g.mine ? null : g.emoji)}
                    aria-pressed={g.mine}
                    aria-label={`${names(g)}${onReact ? (g.mine ? ' – take back' : ' – react too') : ''}`}
                    title={names(g)}
                    className={`${chip} ${g.mine ? 'chat-reaction--mine border-primary text-primary' : 'bg-raised border-line text-text-muted'} ${onReact ? 'hover:border-primary/60' : 'cursor-default'}`}
                >
                    {/* Opaque: a see-through text colour fades emojis too. */}
                    <span className="text-sm leading-none text-black">{g.emoji}</span>
                    {g.people.length > 1 && <span>{g.people.length}</span>}
                </button>
            ))}
            {rest > 0 && (
                <button type="button" onClick={() => setAll(true)} title={groups.slice(MAX_CHIPS).map(names).join('\n')} aria-label={`${rest} more reactions`} className={`${chip} bg-raised border-line text-text-muted hover:border-primary/60`}>
                    +{rest}
                </button>
            )}
        </div>
    );
}

/** The emojis to choose from: the usual ones, or with "more" a grid. */
export function ReactionBar({ mine, onPick, more, onMore }: {
    /** The emoji this user reacted with: choosing it again takes it back. */
    mine?: string;
    onPick: (emoji: string | null) => void;
    more: boolean;
    onMore: () => void;
}) {
    const button = (emoji: string) => (
        <button
            key={emoji}
            type="button"
            onClick={() => onPick(emoji === mine ? null : emoji)}
            aria-label={emoji === mine ? `Take back ${emoji}` : `React with ${emoji}`}
            aria-pressed={emoji === mine}
            className={`w-9 h-9 shrink-0 rounded-full text-xl leading-none flex items-center justify-center transition-transform active:scale-95 ${emoji === mine ? 'bg-primary/20' : 'hover:bg-tint-strong'}`}
        >
            {emoji}
        </button>
    );
    const quick = mine && !(REACTIONS as readonly string[]).includes(mine) ? [mine, ...REACTIONS.slice(0, -1)] : [...REACTIONS];
    return (
        <div className={`w-max bg-raised border border-line shadow-xl p-1 ${more ? 'rounded-2xl' : 'rounded-full'}`}>
            {more ? (
                <div className="grid grid-cols-7 max-h-[13.75rem] overflow-y-auto overscroll-contain scrollbar-hide">
                    {[...new Set([...quick, ...REACTIONS, ...MORE_REACTIONS])].map(button)}
                </div>
            ) : (
                <div className="flex">
                    {quick.map(button)}
                    <button
                        type="button"
                        onClick={onMore}
                        aria-label="More emojis"
                        title="More emojis"
                        className="w-9 h-9 shrink-0 rounded-full flex items-center justify-center text-text-muted hover:bg-tint-strong hover:text-text-main"
                    >
                        <Plus className="w-4 h-4" />
                    </button>
                </div>
            )}
        </div>
    );
}

/** The bar on its own next to a message, always inside the chat panel. Closes on a click elsewhere, Escape and scrolling. */
export function ReactionPicker({ anchor, container, mine, onPick, onClose }: {
    /** The bubble. */
    anchor: HTMLElement;
    container: HTMLElement;
    mine?: string;
    onPick: (emoji: string | null) => void;
    onClose: () => void;
}) {
    const ref = useRef<HTMLDivElement>(null);
    const [more, setMore] = useState(false);
    const [at, setAt] = useState<{ left: number; top: number } | null>(null);
    useLayoutEffect(() => {
        const el = ref.current;
        if (!el) return;
        const box = container.getBoundingClientRect();
        // Not over the header, nor over the box one writes in.
        const list = (container.querySelector('[data-chat-scroll]') ?? container).getBoundingClientRect();
        const r = anchor.getBoundingClientRect();
        const { offsetWidth: w, offsetHeight: h } = el;
        const above = r.top - GAP - h;
        const below = r.bottom + GAP;
        const top = above >= list.top + MARGIN ? above : below + h <= list.bottom - MARGIN ? below : Math.max(list.top, r.top) + MARGIN;
        const left = r.left + r.width / 2 > box.left + box.width / 2 ? r.right - w : r.left;
        setAt({
            left: Math.max(MARGIN, Math.min(left - box.left, box.width - w - MARGIN)),
            top: Math.max(list.top + MARGIN, Math.min(top, list.bottom - h - MARGIN)) - box.top,
        });
    }, [anchor, container, more]);
    const close = useRef(onClose);
    close.current = onClose;
    useEffect(() => {
        const away = (e: Event) => {
            if (!ref.current?.contains(e.target as Node)) close.current();
        };
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== 'Escape') return;
            e.preventDefault();
            e.stopImmediatePropagation();
            close.current();
        };
        const onResize = () => close.current();
        document.addEventListener('pointerdown', away, true);
        document.addEventListener('scroll', away, true);
        window.addEventListener('keydown', onKey, true);
        window.addEventListener('resize', onResize);
        return () => {
            document.removeEventListener('pointerdown', away, true);
            document.removeEventListener('scroll', away, true);
            window.removeEventListener('keydown', onKey, true);
            window.removeEventListener('resize', onResize);
        };
    }, []);
    return (
        <div
            ref={ref}
            role="dialog"
            aria-label="Choose a reaction"
            className="absolute z-20 animate-in fade-in zoom-in duration-150"
            style={{ left: at?.left ?? 0, top: at?.top ?? 0, visibility: at ? 'visible' : 'hidden' }}
        >
            <ReactionBar mine={mine} onPick={e => { onPick(e); onClose(); }} more={more} onMore={() => setMore(true)} />
        </div>
    );
}
