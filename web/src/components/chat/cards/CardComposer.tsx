import React, { useEffect, useRef, useState } from 'react';
import { CalendarDays, CalendarSearch, Dices, ListChecks, Plus, Timer, X } from '@/lib/icons';
import {
    CARD_TITLE_MAX, CHECKLIST_ITEM_MAX, CHECKLIST_MAX_ITEMS, DICE_LIMIT, RANDOM_MAX_NAMES, RANDOM_NAME_MAX,
    WHEN_MAX_OPTIONS, WHEN_MIN_OPTIONS,
    commitOf, keepSeed, newItemId, newSeed, whenOptions, type CardKind, type ChatCard,
} from '@/lib/chat-message';

export type RandomMode = 'pick' | 'coin' | 'dice';

export interface CardDraft {
    kind: CardKind;
    title?: string;
    mode?: RandomMode;
}

interface Props {
    draft: CardDraft;
    /** Names to draw from, filled in for "Who?" (who is in the call). */
    memberNames: string[];
    onSend: (title: string, card: ChatCard) => void;
    onClose: () => void;
}

const META: Record<CardKind, { icon: React.ComponentType<{ className?: string }>; heading: string; send: string; placeholder: string }> = {
    event: { icon: CalendarDays, heading: 'New event', send: 'Send event', placeholder: 'Gaming night' },
    when: { icon: CalendarSearch, heading: 'Find a date', send: 'Send dates', placeholder: 'Gaming night' },
    checklist: { icon: ListChecks, heading: 'New checklist', send: 'Send checklist', placeholder: 'What everyone brings' },
    random: { icon: Dices, heading: 'Random draw', send: 'Send draw', placeholder: '' },
    countdown: { icon: Timer, heading: 'New countdown', send: 'Send countdown', placeholder: 'Server reset' },
};
const RANDOM_TITLE: Record<RandomMode, string> = { pick: 'Who has to do it?', coin: 'Coin flip', dice: 'Roll the dice' };

const field = 'w-full rounded-xl bg-background border border-line px-3 py-2 text-sm text-text-main outline-none focus:border-primary/50 placeholder:text-text-muted';
const label = 'block text-xs font-medium text-text-muted mb-1.5';
const pad = (n: number) => String(n).padStart(2, '0');
const dateValue = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const timeValue = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** Auto-growing list of text fields: always one empty field at the end. */
function useGrowingList(initial: string[], min: number, max: number, maxLen: number) {
    const [list, setList] = useState<string[]>(initial.length ? [...initial, ''] : ['']);
    const set = (i: number, value: string) => setList(prev => {
        const next = [...prev];
        next[i] = value.slice(0, maxLen);
        if (next[next.length - 1].trim() && next.length < max) next.push('');
        while (next.length > min && !next[next.length - 1].trim() && !next[next.length - 2].trim()) next.pop();
        return next;
    });
    const remove = (i: number) => setList(prev => (prev.length > 1 ? prev.filter((_, j) => j !== i) : prev));
    return [list, set, remove] as const;
}

/**
 * Creating an event, date search, checklist, random draw or countdown, over the blurred
 * chat (like the poll composer).
 */
export function CardComposer({ draft, memberNames, onSend, onClose }: Props) {
    const { kind } = draft;
    const meta = META[kind];
    const Icon = meta.icon;
    const [shown, setShown] = useState(false);
    const titleRef = useRef<HTMLInputElement>(null);
    const [title, setTitle] = useState((draft.title ?? '').slice(0, CARD_TITLE_MAX));

    // Event / countdown: date and time (default: the next full hour).
    const start = new Date(Date.now() + 60 * 60 * 1000);
    start.setMinutes(0, 0, 0);
    const [date, setDate] = useState(dateValue(start));
    const [time, setTime] = useState(timeValue(start));
    const [place, setPlace] = useState('');
    // Find a date: suggestions, first the next two evenings.
    const [dates, setDates] = useState(() => [1, 2].map(days => {
        const d = new Date();
        d.setDate(d.getDate() + days);
        return { key: days, date: dateValue(d), time: '20:00' };
    }));
    const changeDate = (key: number, part: { date?: string; time?: string }) => setDates(prev => prev.map(d => (d.key === key ? { ...d, ...part } : d)));
    /** One more suggestion: a day after the last, at the same time. */
    const addDate = () => setDates(prev => {
        const last = prev[prev.length - 1];
        const d = new Date(`${last.date}T12:00`);
        d.setDate(d.getDate() + 1);
        return [...prev, { key: Math.max(...prev.map(x => x.key)) + 1, date: Number.isNaN(d.getTime()) ? last.date : dateValue(d), time: last.time }];
    });
    // Checklist items.
    const [items, setItem, removeItem] = useGrowingList([], 1, CHECKLIST_MAX_ITEMS, CHECKLIST_ITEM_MAX);
    // Random.
    const [mode, setMode] = useState<RandomMode>(draft.mode ?? 'pick');
    const [min, setMin] = useState('1');
    const [max, setMax] = useState('6');
    const [names, setName, removeName] = useGrowingList(memberNames.slice(0, RANDOM_MAX_NAMES - 1), 1, RANDOM_MAX_NAMES, RANDOM_NAME_MAX);
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        titleRef.current?.focus();
        const raf = requestAnimationFrame(() => setShown(true));
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== 'Escape') return;
            e.preventDefault();
            e.stopImmediatePropagation();
            onClose();
        };
        window.addEventListener('keydown', onKey, true);
        return () => {
            cancelAnimationFrame(raf);
            window.removeEventListener('keydown', onKey, true);
        };
    }, [onClose]);

    const at = new Date(`${date}T${time}`).getTime();
    const times = dates.map(d => new Date(`${d.date}T${d.time}`).getTime());
    const filledItems = items.map(i => i.trim()).filter(Boolean);
    const filledNames = names.map(n => n.trim()).filter(Boolean);
    const lo = Number(min);
    const hi = Number(max);
    const diceOk = Number.isSafeInteger(lo) && Number.isSafeInteger(hi) && lo < hi && Math.abs(lo) <= DICE_LIMIT && Math.abs(hi) <= DICE_LIMIT;

    let problem: string | null = null;
    if ((kind === 'event' || kind === 'countdown') && !(at > Date.now())) problem = 'Pick a time in the future.';
    if (kind === 'when' && new Set(times).size < times.length) problem = 'Two of the dates are the same.';
    if (kind === 'when' && !times.every(t => t > Date.now())) problem = 'Pick dates in the future.';
    if (kind === 'random' && mode === 'dice' && !diceOk) problem = 'The lowest number must be below the highest.';
    if (kind === 'random' && mode === 'pick' && filledNames.length < 2) problem = 'Add at least two names.';
    const finalTitle = (title.trim() || (kind === 'random' ? RANDOM_TITLE[mode] : '')).slice(0, CARD_TITLE_MAX);
    const valid = !problem && !!finalTitle && (kind !== 'checklist' || filledItems.length > 0);

    const quick = (minutes: number) => {
        const d = new Date(Date.now() + minutes * 60_000);
        setDate(dateValue(d));
        setTime(timeValue(d));
    };

    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!valid || busy) return;
        let card: ChatCard;
        const where = place.trim() ? { place: place.trim().slice(0, CARD_TITLE_MAX) } : {};
        if (kind === 'event') card = { kind, at, ...where };
        else if (kind === 'when') card = { kind, options: whenOptions(times), ...where };
        else if (kind === 'countdown') card = { kind, at };
        else if (kind === 'checklist') card = { kind, items: filledItems.map(text => ({ id: newItemId(), text })) };
        else {
            setBusy(true);
            // The seed stays here until the sender rolls; the card only commits to it.
            const seed = newSeed();
            const commit = await commitOf(seed);
            keepSeed(commit, seed);
            card = mode === 'coin' ? { kind, mode, commit }
                : mode === 'dice' ? { kind, mode, min: lo, max: hi, commit }
                : { kind, mode, names: filledNames, commit };
        }
        onSend(finalTitle, card);
        onClose();
    };

    const listInput = (list: string[], set: (i: number, v: string) => void, remove: (i: number) => void, placeholder: (i: number) => string) => (
        <div className="space-y-2">
            {list.map((v, i) => (
                <div key={i} className="flex items-center gap-2">
                    <input value={v} onChange={e => set(i, e.currentTarget.value)} placeholder={placeholder(i)} className={`${field} flex-1 min-w-0`} />
                    {list.length > 1 && v.trim() && (
                        <button type="button" onClick={() => remove(i)} aria-label="Remove" className="w-7 h-7 shrink-0 flex items-center justify-center rounded-full text-text-muted hover:text-danger hover:bg-tint">
                            <X className="w-3.5 h-3.5" />
                        </button>
                    )}
                </div>
            ))}
        </div>
    );

    return (
        <div className="absolute inset-0 z-30 flex items-end sm:items-center justify-center p-3" role="dialog" aria-label={meta.heading}>
            <div onClick={onClose} className={`absolute inset-0 bg-black/30 backdrop-blur-md transition-opacity duration-200 ${shown ? 'opacity-100' : 'opacity-0'}`} />
            <form
                onSubmit={submit}
                className={`relative w-full max-w-sm max-h-full flex flex-col rounded-3xl bg-surface border border-line-subtle shadow-2xl transition-all duration-200 ${shown ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-3'}`}
            >
                <div className="flex items-center gap-2 px-5 pt-4 pb-3">
                    <Icon className="w-4 h-4 text-primary" />
                    <h2 className="flex-1 text-sm font-semibold text-text-main">{meta.heading}</h2>
                    <button type="button" onClick={onClose} aria-label="Close" className="w-7 h-7 -mr-1 flex items-center justify-center rounded-full text-text-muted hover:text-text-main hover:bg-tint">
                        <X className="w-4 h-4" />
                    </button>
                </div>

                <div className="px-5 pb-4 overflow-y-auto space-y-4">
                    {kind === 'random' && (
                        <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-tint" role="radiogroup" aria-label="Kind of draw">
                            {(['pick', 'coin', 'dice'] as RandomMode[]).map(m => (
                                <button
                                    key={m}
                                    type="button"
                                    role="radio"
                                    aria-checked={mode === m}
                                    onClick={() => setMode(m)}
                                    className={`rounded-lg py-1.5 text-xs font-semibold transition-colors ${mode === m ? 'bg-surface text-text-main shadow-sm' : 'text-text-muted hover:text-text-main'}`}
                                >
                                    {m === 'pick' ? 'Who?' : m === 'coin' ? 'Coin' : 'Dice'}
                                </button>
                            ))}
                        </div>
                    )}

                    <label className="block">
                        <span className={label}>{kind === 'random' ? 'Title (optional)' : 'Title'}</span>
                        <input
                            ref={titleRef}
                            value={title}
                            onChange={e => setTitle(e.currentTarget.value.slice(0, CARD_TITLE_MAX))}
                            placeholder={kind === 'random' ? RANDOM_TITLE[mode] : meta.placeholder}
                            className={field}
                        />
                    </label>

                    {(kind === 'event' || kind === 'countdown') && (
                        <div>
                            <span className={label}>{kind === 'event' ? 'When' : 'Ends at'}</span>
                            <div className="grid grid-cols-[3fr_2fr] gap-2">
                                <input type="date" value={date} onChange={e => setDate(e.currentTarget.value)} className={`${field} min-w-0`} aria-label="Date" />
                                <input type="time" value={time} onChange={e => setTime(e.currentTarget.value)} className={`${field} min-w-0`} aria-label="Time" />
                            </div>
                            {kind === 'countdown' && (
                                <div className="flex flex-wrap gap-1.5 mt-2">
                                    {[[5, '5 min'], [15, '15 min'], [60, '1 h'], [120, '2 h'], [24 * 60, '1 day']].map(([m, l]) => (
                                        <button key={l} type="button" onClick={() => quick(m as number)} className="rounded-full px-2.5 py-1 text-xs font-medium bg-tint hover:bg-tint-strong text-text-main">
                                            in {l}
                                        </button>
                                    ))}
                                </div>
                            )}
                        </div>
                    )}

                    {kind === 'when' && (
                        <div>
                            <span className={label}>Possible dates</span>
                            <div className="space-y-2">
                                {dates.map((d, i) => (
                                    <div key={d.key} className="flex items-center gap-2">
                                        <div className="flex-1 min-w-0 grid grid-cols-[3fr_2fr] gap-2">
                                            <input type="date" value={d.date} onChange={e => changeDate(d.key, { date: e.currentTarget.value })} className={`${field} min-w-0`} aria-label={`Date ${i + 1}`} />
                                            <input type="time" value={d.time} onChange={e => changeDate(d.key, { time: e.currentTarget.value })} className={`${field} min-w-0`} aria-label={`Time ${i + 1}`} />
                                        </div>
                                        {dates.length > WHEN_MIN_OPTIONS && (
                                            <button type="button" onClick={() => setDates(prev => prev.filter(x => x.key !== d.key))} aria-label={`Remove date ${i + 1}`} className="w-7 h-7 shrink-0 flex items-center justify-center rounded-full text-text-muted hover:text-danger hover:bg-tint">
                                                <X className="w-3.5 h-3.5" />
                                            </button>
                                        )}
                                    </div>
                                ))}
                            </div>
                            {dates.length < WHEN_MAX_OPTIONS && (
                                <button type="button" onClick={addDate} className="flex items-center gap-1 mt-2 rounded-full px-2.5 py-1 text-xs font-medium bg-tint hover:bg-tint-strong text-text-main">
                                    <Plus className="w-3 h-3" /> Add a date
                                </button>
                            )}
                            <p className="text-xs text-text-muted mt-2">Everyone ticks what works for them. Then you turn one date into an event, and they are in.</p>
                        </div>
                    )}

                    {(kind === 'event' || kind === 'when') && (
                        <label className="block">
                            <span className={label}>Where (optional)</span>
                            <input value={place} onChange={e => setPlace(e.currentTarget.value.slice(0, CARD_TITLE_MAX))} placeholder="Group room, a game server, someone's place …" className={field} />
                        </label>
                    )}

                    {kind === 'checklist' && (
                        <div>
                            <span className={label}>Items</span>
                            {listInput(items, setItem, removeItem, i => `Item ${i + 1}`)}
                            <p className="text-xs text-text-muted mt-1.5">Everyone can tick items and add new ones.</p>
                        </div>
                    )}

                    {kind === 'random' && mode === 'dice' && (
                        <div>
                            <span className={label}>Numbers from … to</span>
                            <div className="flex items-center gap-2">
                                <input type="number" value={min} onChange={e => setMin(e.currentTarget.value)} className={`${field} flex-1 min-w-0`} aria-label="Lowest number" />
                                <span className="text-text-muted">–</span>
                                <input type="number" value={max} onChange={e => setMax(e.currentTarget.value)} className={`${field} flex-1 min-w-0`} aria-label="Highest number" />
                            </div>
                        </div>
                    )}

                    {kind === 'random' && mode === 'pick' && (
                        <div>
                            <span className={label}>Names</span>
                            {listInput(names, setName, removeName, i => `Name ${i + 1}`)}
                        </div>
                    )}

                    {kind === 'random' && (
                        <p className="text-xs text-text-muted">
                            Fair for everyone: others mix in their own luck before you roll, so nobody can steer the result.
                        </p>
                    )}
                    {problem && <p className="text-xs text-danger">{problem}</p>}
                </div>

                <div className="flex gap-2 px-5 py-4 border-t border-line-subtle">
                    <button type="button" onClick={onClose} className="flex-1 rounded-xl px-4 py-2.5 text-sm font-medium text-text-main bg-tint hover:bg-tint-strong transition-colors">
                        Cancel
                    </button>
                    <button type="submit" disabled={!valid || busy} className="flex-1 rounded-xl px-4 py-2.5 text-sm font-semibold text-white bg-primary hover:brightness-95 disabled:opacity-40 disabled:cursor-not-allowed transition-all">
                        {meta.send}
                    </button>
                </div>
            </form>
        </div>
    );
}
