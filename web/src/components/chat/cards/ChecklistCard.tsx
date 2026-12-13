import React, { useState } from 'react';
import { Check, ListChecks, Plus, X } from '@/lib/icons';
import { CHECKLIST_ITEM_MAX, CHECKLIST_MAX_ADDED, CHECKLIST_MAX_ITEMS, cleanItems, newItemId, type CardItem, type CardResponses, type ChatCard } from '@/lib/chat-message';
import { CardHeader, cardStyle, useCardActions, useName } from './context';

interface Props {
    id: string;
    title: string;
    card: Extract<ChatCard, { kind: 'checklist' }>;
    responses: CardResponses;
    own: boolean;
}

/** A member's ticks: item id → [1 done / 0 open, when (ms)]. */
type Ticks = Record<string, [number, number]>;

function ticksOf(data: Record<string, unknown> | undefined): Ticks {
    const out: Ticks = {};
    const raw = data?.ticks;
    if (!raw || typeof raw !== 'object') return out;
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
        if (Array.isArray(v) && (v[0] === 0 || v[0] === 1) && typeof v[1] === 'number') out[k] = [v[0], v[1]];
    }
    return out;
}

/**
 * A shared to-do list. Every member keeps their own ticks and added items (one
 * response each); per item the latest tick or untick of anyone counts.
 */
export function ChecklistCard({ id, title, card, responses, own }: Props) {
    const { myId, respond } = useCardActions();
    const name = useName();
    const st = cardStyle(own);
    const [adding, setAdding] = useState('');

    // Items: the card's, then those members added (in the order they added them).
    const items: (CardItem & { by?: string })[] = [...card.items];
    const seen = new Set(items.map(i => i.id));
    const byTime = Object.entries(responses).sort((a, b) => a[1].at - b[1].at);
    for (const [uid, r] of byTime) {
        for (const it of cleanItems(r.data.added, CHECKLIST_MAX_ADDED)) {
            if (seen.has(it.id) || items.length >= CHECKLIST_MAX_ITEMS) continue;
            seen.add(it.id);
            items.push({ ...it, by: uid });
        }
    }
    // State per item: the latest tick wins.
    const state = new Map<string, { done: boolean; by: string; t: number }>();
    for (const [uid, r] of Object.entries(responses)) {
        for (const [item, [d, t]] of Object.entries(ticksOf(r.data))) {
            const cur = state.get(item);
            if (!cur || t > cur.t) state.set(item, { done: d === 1, by: uid, t });
        }
    }
    const done = items.filter(i => state.get(i.id)?.done).length;

    const mine = responses[myId]?.data;
    const myAdded = cleanItems(mine?.added, CHECKLIST_MAX_ADDED);
    const save = (ticks: Ticks, added: CardItem[]) => {
        const valid = new Set(items.map(i => i.id));
        added.forEach(a => valid.add(a.id));
        const kept = Object.fromEntries(Object.entries(ticks).filter(([k]) => valid.has(k)));
        respond?.(id, Object.keys(kept).length || added.length ? { ticks: kept, added } : null);
    };
    const toggle = (item: string) => {
        const isDone = !!state.get(item)?.done;
        save({ ...ticksOf(mine), [item]: [isDone ? 0 : 1, Date.now()] }, myAdded);
    };
    const add = (e: React.FormEvent) => {
        e.preventDefault();
        const text = adding.trim().slice(0, CHECKLIST_ITEM_MAX);
        if (!text) return;
        save(ticksOf(mine), [...myAdded, { id: newItemId(), text }]);
        setAdding('');
    };
    const removeOwn = (item: string) => save(ticksOf(mine), myAdded.filter(a => a.id !== item));
    const canAdd = !!respond && myAdded.length < CHECKLIST_MAX_ADDED && items.length < CHECKLIST_MAX_ITEMS;

    return (
        <div className="min-w-[14rem] not-italic">
            <CardHeader icon={ListChecks} label={`Checklist · ${done}/${items.length} done`} title={title} own={own} />
            <ul className="space-y-1">
                {items.map(it => {
                    const s = state.get(it.id);
                    const isDone = !!s?.done;
                    return (
                        <li key={it.id} className="group/item flex items-start gap-2.5">
                            <button
                                type="button"
                                onClick={() => toggle(it.id)}
                                disabled={!respond}
                                aria-pressed={isDone}
                                aria-label={`${isDone ? 'Untick' : 'Tick'} ${it.text}`}
                                className={`
                                    mt-0.5 shrink-0 w-[18px] h-[18px] rounded-md border-2 flex items-center justify-center transition-colors disabled:cursor-default
                                    ${isDone ? (own ? 'bg-white border-white text-bubble-own' : 'bg-primary border-primary text-white') : own ? 'border-white/70' : 'border-line hover:border-primary'}
                                `}
                            >
                                {isDone && <Check className="w-3 h-3" strokeWidth={3} />}
                            </button>
                            <span className="flex-1 min-w-0">
                                <span className={`block text-sm break-words ${isDone ? 'line-through opacity-70' : ''}`}>{it.text}</span>
                                {isDone && s && <span className={`block text-[11px] ${st.muted}`}>✓ {name(s.by)}</span>}
                            </span>
                            {it.by === myId && respond && (
                                <button
                                    type="button"
                                    onClick={() => removeOwn(it.id)}
                                    aria-label={`Remove ${it.text}`}
                                    className={`shrink-0 w-5 h-5 flex items-center justify-center rounded-full opacity-0 group-hover/item:opacity-100 focus:opacity-100 ${st.muted}`}
                                >
                                    <X className="w-3 h-3" />
                                </button>
                            )}
                        </li>
                    );
                })}
            </ul>
            {canAdd && (
                <form onSubmit={add} className={`flex items-center gap-2 mt-2.5 pt-2 border-t ${st.line}`}>
                    <Plus className={`w-4 h-4 shrink-0 ${st.muted}`} />
                    <input
                        value={adding}
                        onChange={e => setAdding(e.currentTarget.value.slice(0, CHECKLIST_ITEM_MAX))}
                        onPointerDown={e => e.stopPropagation()}
                        placeholder="Add an item"
                        aria-label="Add an item"
                        className={`flex-1 min-w-0 bg-transparent text-sm outline-none select-text ${own ? 'placeholder:text-white/60' : 'placeholder:text-text-muted'}`}
                    />
                </form>
            )}
        </div>
    );
}
