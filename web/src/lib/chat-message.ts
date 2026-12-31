/**
 * Rules shared by both chats: the stored group chat (lib/e2ee/group-chat.ts)
 * and the ephemeral room chat (lib/livekit/data.ts).
 */

import { cleanEmoji } from './reactions';

/** Own messages can be edited this long after sending; deleting has no limit. */
export const CHAT_EDIT_WINDOW_MS = 30 * 60 * 1000;

/** A quoted message, as the replying sender saw it. */
export interface ChatReply {
    id: string;
    senderId: string;
    name: string;
    /** Excerpt, at most REPLY_EXCERPT characters. */
    text: string;
}

export const REPLY_EXCERPT = 160;

/** Keeps only a well-formed quote, cut to the excerpt length. */
export function cleanReply(r: unknown): ChatReply | undefined {
    if (!r || typeof r !== 'object') return undefined;
    const { id, senderId, name, text } = r as Record<string, unknown>;
    if (typeof id !== 'string' || id.length > 64 || typeof senderId !== 'string' || senderId.length > 64) return undefined;
    if (typeof name !== 'string' || typeof text !== 'string') return undefined;
    return { id, senderId, name: name.slice(0, 64), text: text.slice(0, REPLY_EXCERPT) };
}

// ── Polls ─────────────────────────────────────────────────────────────────────
// A poll travels as a message: its text is the question, `poll` holds the
// options. Votes are separate (group chat: encrypted on the server; room
// chat: over the data channel). A voter's latest choice counts.

export const POLL_QUESTION_MAX = 200;
export const POLL_OPTION_MAX = 100;
export const POLL_MIN_OPTIONS = 2;
export const POLL_MAX_OPTIONS = 12;

export interface ChatPollOption {
    id: string;
    text: string;
}

export interface ChatPoll {
    options: ChatPollOption[];
    /** More than one answer allowed. */
    multi: boolean;
}

/** Keeps only a well-formed poll. */
export function cleanPoll(p: unknown): ChatPoll | undefined {
    if (!p || typeof p !== 'object') return undefined;
    const { options, multi } = p as Record<string, unknown>;
    if (!Array.isArray(options) || options.length < POLL_MIN_OPTIONS || options.length > POLL_MAX_OPTIONS) return undefined;
    const seen = new Set<string>();
    const out: ChatPollOption[] = [];
    for (const o of options) {
        const { id, text } = (o ?? {}) as Record<string, unknown>;
        if (typeof id !== 'string' || id.length === 0 || id.length > 16 || seen.has(id) || typeof text !== 'string' || !text.trim()) return undefined;
        seen.add(id);
        out.push({ id, text: text.slice(0, POLL_OPTION_MAX) });
    }
    return { options: out, multi: multi === true };
}

/** A voter's choice, limited to the poll's options (one, unless multi). */
export function cleanChoice(choice: unknown, poll: ChatPoll): string[] {
    if (!Array.isArray(choice)) return [];
    const valid = new Set(poll.options.map(o => o.id));
    const picked = [...new Set(choice.filter((c): c is string => typeof c === 'string' && valid.has(c)))];
    return poll.multi ? picked : picked.slice(0, 1);
}

/** Builds a poll from the composer's fields. */
export function newPoll(options: string[], multi: boolean): ChatPoll {
    return {
        options: options.map((text, i) => ({ id: String(i + 1), text: text.trim().slice(0, POLL_OPTION_MAX) })),
        multi,
    };
}



// ── Responses ─────────────────────────────────────────────────────────────────
// What members do with a poll or card – a vote, an RSVP, ticked items, a
// random seed – is one response per member; the latest replaces the earlier.

/** A member's response: its fields depend on the card (poll: { options }). */
export interface CardResponse {
    data: Record<string, unknown>;
    /** When it was given (ms; group chat: server time). */
    at: number;
}

/** Responses of one card: member id → their response. */
export type CardResponses = Record<string, CardResponse>;

// ── Cards ─────────────────────────────────────────────────────────────────────
// Like a poll, a card travels as a message: its text is the title (what
// quotes, pins and older apps show), `card` holds the rest.

export const CARD_TITLE_MAX = 120;
export const CHECKLIST_ITEM_MAX = 100;
export const CHECKLIST_MAX_ITEMS = 50;
export const CHECKLIST_MAX_ADDED = 20;
export const RANDOM_MAX_NAMES = 30;
export const RANDOM_NAME_MAX = 40;
export const DICE_LIMIT = 1_000_000;
export const WHEN_MIN_OPTIONS = 2;
export const WHEN_MAX_OPTIONS = 10;

export interface CardItem {
    id: string;
    text: string;
}

export interface WhenOption {
    id: string;
    at: number;
}

export type ChatCard =
    /**
     * A date with RSVPs (yes / maybe / no); members can be reminded. `going`:
     * who ticked the date in the date search it was made from.
     */
    | { kind: 'event'; at: number; place?: string; going?: string[] }
    /** A shared to-do list: anyone ticks items or adds new ones. */
    | { kind: 'checklist'; items: CardItem[] }
    /** A fair draw: coin, dice from min to max, or who of some names. */
    | { kind: 'random'; mode: 'coin' | 'dice' | 'pick'; min?: number; max?: number; names?: string[]; commit: string }
    /** Counts down to a time; members can be reminded. */
    | { kind: 'countdown'; at: number }
    /** Finding a date: members tick what works, the sender makes one an event. */
    | { kind: 'when'; options: WhenOption[]; place?: string };

export type CardKind = ChatCard['kind'];

const isTime = (t: unknown): t is number => typeof t === 'number' && Number.isFinite(t) && t > 1e12 && t < 1e13;
const isId = (id: unknown): id is string => typeof id === 'string' && id.length > 0 && id.length <= 24;

/** Keeps only well-formed items (unique ids, text cut to length). */
export function cleanItems(items: unknown, max: number): CardItem[] {
    if (!Array.isArray(items)) return [];
    const seen = new Set<string>();
    const out: CardItem[] = [];
    for (const it of items) {
        const { id, text } = (it ?? {}) as Record<string, unknown>;
        if (!isId(id) || seen.has(id) || typeof text !== 'string' || !text.trim()) continue;
        seen.add(id);
        out.push({ id, text: text.slice(0, CHECKLIST_ITEM_MAX) });
        if (out.length >= max) break;
    }
    return out;
}

const cleanPlace = (p: unknown) => (typeof p === 'string' && p.trim() ? { place: p.slice(0, CARD_TITLE_MAX) } : {});

/** At most a full group (store.MaxGroupMembers on the server). */
const cleanGoing = (v: unknown) => {
    const going = Array.isArray(v) ? [...new Set(v.filter((id): id is string => typeof id === 'string' && !!id && id.length <= 64))].slice(0, 100) : [];
    return going.length ? { going } : {};
};

/** Keeps only a well-formed card. */
export function cleanCard(c: unknown): ChatCard | undefined {
    if (!c || typeof c !== 'object') return undefined;
    const o = c as Record<string, unknown>;
    switch (o.kind) {
        case 'event':
            if (!isTime(o.at)) return undefined;
            return { kind: 'event', at: o.at, ...cleanPlace(o.place), ...cleanGoing(o.going) };
        case 'countdown':
            return isTime(o.at) ? { kind: 'countdown', at: o.at } : undefined;
        case 'when': {
            if (!Array.isArray(o.options) || o.options.length < WHEN_MIN_OPTIONS || o.options.length > WHEN_MAX_OPTIONS) return undefined;
            const seen = new Set<string>();
            const options: WhenOption[] = [];
            for (const opt of o.options) {
                const { id, at } = (opt ?? {}) as Record<string, unknown>;
                if (!isId(id) || seen.has(id) || !isTime(at)) return undefined;
                seen.add(id);
                options.push({ id, at });
            }
            return { kind: 'when', options, ...cleanPlace(o.place) };
        }
        case 'checklist': {
            const items = cleanItems(o.items, CHECKLIST_MAX_ITEMS);
            return items.length ? { kind: 'checklist', items } : undefined;
        }
        case 'random': {
            if (typeof o.commit !== 'string' || !/^[0-9a-f]{64}$/.test(o.commit)) return undefined;
            if (o.mode === 'coin') return { kind: 'random', mode: 'coin', commit: o.commit };
            if (o.mode === 'dice') {
                const { min, max } = o;
                if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max)) return undefined;
                if ((min as number) >= (max as number) || Math.abs(min as number) > DICE_LIMIT || Math.abs(max as number) > DICE_LIMIT) return undefined;
                return { kind: 'random', mode: 'dice', min: min as number, max: max as number, commit: o.commit };
            }
            if (o.mode === 'pick') {
                if (!Array.isArray(o.names)) return undefined;
                const names = o.names.filter((n): n is string => typeof n === 'string' && !!n.trim()).map(n => n.slice(0, RANDOM_NAME_MAX)).slice(0, RANDOM_MAX_NAMES);
                return names.length >= 2 ? { kind: 'random', mode: 'pick', names, commit: o.commit } : undefined;
            }
            return undefined;
        }
    }
    return undefined;
}

/** What a card is called in previews ("Event: Gaming night"). */
export const CARD_LABEL: Record<CardKind, string> = {
    event: 'Event',
    checklist: 'Checklist',
    random: 'Random',
    countdown: 'Countdown',
    when: 'Find a date',
};

/** Builds a date search from times: in order, each once. */
export const whenOptions = (times: number[]): WhenOption[] =>
    [...new Set(times)].sort((a, b) => a - b).map((at, i) => ({ id: String(i + 1), at }));

/**
 * Who can when. A member's response is { can: [option ids] }, empty if no date
 * works; the sender's may also hold { picked }, the date that became the event.
 */
export function whenAnswers(card: Extract<ChatCard, { kind: 'when' }>, senderId: string, responses: CardResponses) {
    const can: Record<string, string[]> = Object.fromEntries(card.options.map(o => [o.id, []]));
    const isOption = (id: unknown): id is string => typeof id === 'string' && Object.hasOwn(can, id);
    const none: string[] = [];
    let answered = 0;
    for (const [uid, r] of Object.entries(responses)) {
        if (!Array.isArray(r.data.can)) continue;
        const ids = new Set(r.data.can.filter(isOption));
        const pick = uid === senderId && isOption(r.data.picked);
        if (!ids.size && pick) continue; // chose a date without ticking any
        answered++;
        if (!ids.size) none.push(uid);
        ids.forEach(id => can[id].push(uid));
    }
    const p = responses[senderId]?.data.picked;
    return { can, none, answered, picked: isOption(p) ? p : undefined };
}

/** A short unique id for a new checklist item. */
export const newItemId = () => {
    const b = crypto.getRandomValues(new Uint8Array(6));
    return Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
};

// ── Fair random ───────────────────────────────────────────────────────────────
// Commit and reveal: the sender commits to a secret seed in the card, members
// mix in seeds of their own (responses), then the sender reveals the seed
// together with the seeds that were mixed in. Nobody can steer the result: the
// sender fixed theirs before seeing the others, the others never see the
// sender's. The sender can only refuse to reveal (then there is no result).

const hex = (b: ArrayBuffer | Uint8Array) => Array.from(new Uint8Array(b), x => x.toString(16).padStart(2, '0')).join('');
const sha256 = async (s: string) => crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));

export const newSeed = () => hex(crypto.getRandomValues(new Uint8Array(16)));
export const isSeed = (s: unknown): s is string => typeof s === 'string' && /^[0-9a-f]{32}$/.test(s);
export const commitOf = async (seed: string) => hex(await sha256(`voxely/v1/random-commit|${seed}`));

// The sender's seed stays on this device until it is revealed.
const SEED_STORE = 'voxely.random-seeds';
export function keepSeed(commit: string, seed: string) {
    try {
        const all = JSON.parse(localStorage.getItem(SEED_STORE) || '{}') as Record<string, string>;
        all[commit] = seed;
        localStorage.setItem(SEED_STORE, JSON.stringify(all));
    } catch { /* private mode: no reveal from a reload */ }
}
export function keptSeed(commit: string): string | undefined {
    try {
        const s = (JSON.parse(localStorage.getItem(SEED_STORE) || '{}') as Record<string, string>)[commit];
        return isSeed(s) ? s : undefined;
    } catch {
        return undefined;
    }
}

export type RandomOutcome =
    | { state: 'open'; joined: string[] }
    | { state: 'done'; value: string; index: number; mixed: string[]; verified: boolean; at: number }
    | { state: 'invalid'; reason: string };

/** The draw's state from its responses (joiners: { seed }; sender: { reveal: seed, mixed: { id: seed } }). */
export async function randomOutcome(card: Extract<ChatCard, { kind: 'random' }>, senderId: string, responses: CardResponses | undefined): Promise<RandomOutcome> {
    const joined = Object.entries(responses ?? {})
        .filter(([id, r]) => id !== senderId && isSeed(r.data.seed))
        .sort((a, b) => a[1].at - b[1].at);
    const reveal = responses?.[senderId];
    if (!reveal || !isSeed(reveal.data.reveal)) return { state: 'open', joined: joined.map(([id]) => id) };

    const seed = reveal.data.reveal;
    if ((await commitOf(seed)) !== card.commit) return { state: 'invalid', reason: 'The revealed seed does not match the card.' };
    const raw = reveal.data.mixed && typeof reveal.data.mixed === 'object' ? (reveal.data.mixed as Record<string, unknown>) : {};
    const mixed = Object.entries(raw).filter((e): e is [string, string] => e[0] !== senderId && isSeed(e[1])).sort((a, b) => (a[0] < b[0] ? -1 : 1));
    // Verified: every mixed-in seed is that member's own, and nobody who had
    // joined before the reveal was left out.
    const mixedIds = new Set(mixed.map(([id]) => id));
    const verified = mixed.every(([id, s]) => responses?.[id]?.data.seed === s)
        && joined.every(([id, r]) => r.at > reveal.at || mixedIds.has(id));

    const digest = new Uint8Array(await sha256(`voxely/v1/random-result|${seed}|${mixed.map(([id, s]) => `${id}:${s}`).join(',')}`));
    let n = 0n;
    for (let i = 0; i < 8; i++) n = (n << 8n) | BigInt(digest[i]);
    const count = card.mode === 'coin' ? 2 : card.mode === 'dice' ? card.max! - card.min! + 1 : card.names!.length;
    const index = Number(n % BigInt(count));
    const value = card.mode === 'coin' ? (index ? 'Tails' : 'Heads') : card.mode === 'dice' ? String(card.min! + index) : card.names![index];
    return { state: 'done', value, index, mixed: mixed.map(([id]) => id), verified, at: reveal.at };
}

// ── Mentions ──────────────────────────────────────────────────────────────────
// "@Name" in the text; the message also lists who (id + name as written), so
// it can be highlighted and the server can notify them (group chat: it learns
// the ids, never the text). Names may contain spaces, so they are found by
// comparing with the members' names, longest first.

export const MAX_MENTIONS = 20;

export interface ChatMention {
    id: string;
    name: string;
}

export function cleanMentions(v: unknown): ChatMention[] | undefined {
    if (!Array.isArray(v)) return undefined;
    const out: ChatMention[] = [];
    for (const m of v.slice(0, MAX_MENTIONS)) {
        if (!m || typeof m !== 'object') continue;
        const { id, name } = m as Record<string, unknown>;
        if (typeof id !== 'string' || id.length > 64 || typeof name !== 'string' || !name || name.length > 64) continue;
        out.push({ id, name });
    }
    return out.length ? out : undefined;
}

const isNameChar = (c: string | undefined) => !!c && /[\p{L}\p{N}_.-]/u.test(c);

/** Where "@name" stands in text: [start, end) of each, for the given names. */
export function mentionSpans(text: string, names: string[]): { start: number; end: number; name: string }[] {
    if (!names.length || !text.includes('@')) return [];
    const sorted = [...new Set(names)].sort((a, b) => b.length - a.length);
    const lower = text.toLowerCase();
    const spans: { start: number; end: number; name: string }[] = [];
    for (let i = lower.indexOf('@'); i !== -1; i = lower.indexOf('@', i + 1)) {
        if (isNameChar(text[i - 1])) continue; // e.g. an e-mail address
        const name = sorted.find(n => lower.startsWith(n.toLowerCase(), i + 1) && !isNameChar(text[i + 1 + n.length]));
        if (!name) continue;
        spans.push({ start: i, end: i + 1 + name.length, name });
        i += name.length;
    }
    return spans;
}

/** The members mentioned in text (each once, not the sender). */
export function findMentions(text: string, members: ChatMention[], myId?: string): ChatMention[] {
    const byName = new Map(members.filter(m => m.id !== myId).map(m => [m.name.toLowerCase(), m]));
    const out = new Map<string, ChatMention>();
    for (const s of mentionSpans(text, [...byName.values()].map(m => m.name))) {
        const m = byName.get(s.name.toLowerCase());
        if (m) out.set(m.id, m);
    }
    return [...out.values()].slice(0, MAX_MENTIONS);
}

// ── Changes sent as messages ──────────────────────────────────────────────────
// A message of a zero knowledge chat leaves the server once every member's
// device has it. After that there is nothing on the server to edit, pin or
// vote on, so the change itself is sent as an encrypted message and each
// device applies it to its copy (see lib/e2ee/chat-timeline.ts).

/** Something about the chat itself, shown between the messages. */
export type ChatNotice =
    /** Zero knowledge was switched on or off. */
    | { type: 'mode'; on: boolean }
    /** New messages disappear after this time (0: they stay). */
    | { type: 'expiry'; seconds: number }
    /** What was stored from more than so many days ago was deleted (0: everything). */
    | { type: 'purge'; days: number };

export const isNotice = (op: ChatOp): op is ChatNotice => op.type === 'mode' || op.type === 'expiry' || op.type === 'purge';

const DAY = 86_400;
const days = (n: number) => `${n} day${n === 1 ? '' : 's'}`;
/** "24 hours", "7 days" */
export const expiryLabel = (seconds: number) => (seconds < 2 * DAY ? `${Math.round(seconds / 3600)} hours` : days(Math.round(seconds / DAY)));

/** What someone did, for "Kim …". */
export function noticeText(n: ChatNotice): string {
    if (n.type === 'mode') return `turned zero knowledge ${n.on ? 'on' : 'off'}`;
    if (n.type === 'expiry') return n.seconds ? `set new messages to disappear after ${expiryLabel(n.seconds)}` : 'turned disappearing messages off';
    return n.days ? `deleted messages older than ${days(n.days)}` : 'deleted all earlier messages';
}

export type ChatOp =
    | { type: 'edit'; target: string; text: string; mentions?: ChatMention[] }
    | { type: 'delete'; target: string }
    | { type: 'pin'; target: string; pinned: boolean }
    /** null: the response is taken back. */
    | { type: 'response'; target: string; data: Record<string, unknown> | null }
    /** null: the reaction is taken back. */
    | { type: 'reaction'; target: string; emoji: string | null }
    | ChatNotice
    /** From a newer version, or malformed: ignored. */
    | { type: 'unknown' };

const UNKNOWN_OP: ChatOp = { type: 'unknown' };
const isCount = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0 && (n as number) < 1e9;

/** Keeps only a well-formed change ("unknown" otherwise). */
export function cleanOp(o: unknown): ChatOp {
    if (!o || typeof o !== 'object') return UNKNOWN_OP;
    const { type, target, text, mentions, pinned, data, emoji, on, seconds, days } = o as Record<string, unknown>;
    if (type === 'mode') return typeof on === 'boolean' ? { type, on } : UNKNOWN_OP;
    if (type === 'expiry') return isCount(seconds) ? { type, seconds } : UNKNOWN_OP;
    if (type === 'purge') return isCount(days) ? { type, days } : UNKNOWN_OP;
    if (typeof target !== 'string' || !target || target.length > 64) return UNKNOWN_OP;
    switch (type) {
        case 'edit': {
            if (typeof text !== 'string' || !text.trim()) return UNKNOWN_OP;
            const named = cleanMentions(mentions);
            return { type, target, text, ...(named ? { mentions: named } : {}) };
        }
        case 'delete':
            return { type, target };
        case 'pin':
            return typeof pinned === 'boolean' ? { type, target, pinned } : UNKNOWN_OP;
        case 'response':
            if (data === null) return { type, target, data };
            return data && typeof data === 'object' && !Array.isArray(data) ? { type, target, data: data as Record<string, unknown> } : UNKNOWN_OP;
        case 'reaction': {
            const one = emoji === null ? null : cleanEmoji(emoji);
            return one === undefined ? UNKNOWN_OP : { type, target, emoji: one };
        }
        default:
            return UNKNOWN_OP;
    }
}
