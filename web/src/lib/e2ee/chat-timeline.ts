/**
 * What a chat shows, put together from everything this browser has: pages
 * from the server, this device's copy (zero knowledge) and imported messages.
 * Changes that were sent as messages (ChatOp) are applied here.
 *
 * Plain data, no React and no network.
 */
import { CHAT_EDIT_WINDOW_MS, isNotice, type CardResponses, type ChatNotice, type ChatOp } from '@/lib/chat-message';
import type { Reactions } from '@/lib/reactions';
import type { DecryptedChatMessage, DecryptedChatResponse } from './group-chat';

/** Messages shown per step when scrolling up. */
export const PAGE = 50;

export interface TimelineMessage extends DecryptedChatMessage {
    /** Loaded with the history (no toast / unread count for these). */
    history: boolean;
    /** From a backup file on this device: nobody vouches for it. */
    imported?: boolean;
    /** In this device's copy (else it comes from the server). */
    local?: boolean;
    /** Something about the chat ("zero knowledge was switched on") instead of a message. */
    notice?: ChatNotice;
}

export interface TimelineView {
    messages: TimelineMessage[];
    /** Most recently pinned first. */
    pins: TimelineMessage[];
    responses: Record<string, CardResponses>;
    /** Message id → emoji reactions to it. */
    reactions: Record<string, Reactions>;
    /** Older messages exist, here or on the server. */
    hasMore: boolean;
    /** Deleted messages this device still stores, and changes to them. */
    erase: Erase[];
}

/** keep: the message stays as "deleted". */
export type Erase = { id: string; seq: number; keep: boolean };

/** A message or a notice, not a change to one. */
const isShown = (m: TimelineMessage) => !m.op || isNotice(m.op);
const time = (iso: string) => new Date(iso).getTime();

export class Timeline {
    private records = new Map<string, TimelineMessage>();
    private base: Record<string, CardResponses> = {};
    private baseReactions: Record<string, Reactions> = {};
    private serverPins = new Map<string, TimelineMessage>();
    /** Oldest message loaded from the server, and whether it has older ones. */
    private oldest = Infinity;
    private serverMore = false;
    /** Messages before this are not shown yet. */
    private floor: number | null = null;

    has(id: string): boolean {
        return this.records.has(id);
    }

    get(id: string): TimelineMessage | undefined {
        return this.records.get(id);
    }

    /**
     * Adds or replaces messages, one per id. A known message keeps its
     * history flag, so an update never counts as a new message; an imported
     * one never replaces a real one.
     */
    add(list: TimelineMessage[]) {
        for (const m of list) {
            const known = this.records.get(m.id);
            if (known && m.imported && !known.imported) continue;
            // What the server had must not undo what this device erased.
            if (known?.deleted && !m.deleted && !known.imported) continue;
            this.records.set(m.id, known ? { ...m, history: known.history, local: m.local || known.local } : m);
        }
    }

    /** A page of the server's history. */
    addPage(list: TimelineMessage[], hasMore: boolean) {
        this.add(list);
        this.oldest = Math.min(this.oldest, ...list.map(m => m.seq));
        this.serverMore = hasMore;
    }

    /** The newest page again (after a reconnect): older ones stay as they are. */
    addNewest(list: TimelineMessage[], hasMore: boolean) {
        const gap = hasMore && list.every(m => !this.records.has(m.id));
        this.add(list);
        if (!gap) return;
        // So much was missed that this page does not reach what was loaded.
        this.oldest = Math.min(...list.map(m => m.seq));
        this.serverMore = true;
        this.floor = null;
    }

    removeImported() {
        for (const [id, m] of this.records) if (m.imported) this.records.delete(id);
    }

    setPins(list: TimelineMessage[]) {
        this.serverPins = new Map(list.map(m => [m.id, m]));
    }

    addResponses(list: DecryptedChatResponse[]) {
        for (const r of list) {
            if (r.reaction !== undefined) {
                const all = { ...(this.baseReactions[r.messageId] ?? {}) };
                if (r.reaction) all[r.userId] = r.reaction;
                else delete all[r.userId];
                this.baseReactions = { ...this.baseReactions, [r.messageId]: all };
                continue;
            }
            const card = { ...(this.base[r.messageId] ?? {}) };
            if (r.response) card[r.userId] = r.response;
            else delete card[r.userId];
            this.base = { ...this.base, [r.messageId]: card };
        }
    }

    /** All responses to some messages again, from the server: what is missing was taken back. */
    replaceResponses(messageIds: string[], list: DecryptedChatResponse[]) {
        this.base = without(this.base, messageIds);
        this.baseReactions = without(this.baseReactions, messageIds);
        this.addResponses(list);
    }

    /** Removes what the server deleted: stored messages from before a time (ms). */
    purge(before: number) {
        const gone = (m: TimelineMessage) => !m.held && !m.local && !m.imported && time(m.createdAt) <= before;
        const ids = [...this.records.values()].filter(gone).map(m => m.id);
        ids.forEach(id => this.records.delete(id));
        this.base = without(this.base, ids);
        this.baseReactions = without(this.baseReactions, ids);
        for (const [id, m] of this.serverPins) if (gone(m)) this.serverPins.delete(id);
    }

    /** Removes messages whose time is up; returns those this device still stores. */
    expire(now = Date.now()): Erase[] {
        const up = (m: TimelineMessage) => !!m.expiresAt && time(m.expiresAt) <= now;
        const gone = [...this.records.values()].filter(up);
        gone.forEach(m => this.records.delete(m.id));
        for (const [id, m] of this.serverPins) if (up(m)) this.serverPins.delete(id);
        return gone.filter(m => m.local || m.held).map(m => ({ id: m.id, seq: m.seq, keep: false }));
    }

    /** When the next message disappears (ms), or null. */
    get nextExpiry(): number | null {
        let next = Infinity;
        for (const m of this.records.values()) if (m.expiresAt) next = Math.min(next, time(m.expiresAt));
        return next === Infinity ? null : next;
    }

    /** For the server's next older page; null when it has none. */
    get cursor(): number | null {
        return this.serverMore ? this.oldest : null;
    }

    /** Messages (not changes) that may be shown: nothing beyond a gap the server still has to fill. */
    private reachable(list: TimelineMessage[]): TimelineMessage[] {
        return this.serverMore ? list.filter(m => m.seq >= this.oldest) : list;
    }

    private sorted(): TimelineMessage[] {
        return [...this.records.values()].sort((a, b) => a.seq - b.seq);
    }

    private shownFrom(list: TimelineMessage[]): number {
        // Decided once there is something to show, so new messages don't push old ones out.
        if (this.floor === null && list.length > 0) this.floor = list[Math.max(0, list.length - PAGE)].seq;
        return this.floor ?? 0;
    }

    /** Whether an older step needs a page from the server first. */
    get needsPage(): boolean {
        if (!this.serverMore) return false;
        const list = this.reachable(this.sorted().filter(isShown));
        const from = this.shownFrom(list);
        return list.filter(m => m.seq < from).length < PAGE;
    }

    /** Shows one more step of older messages. */
    showOlder() {
        const list = this.reachable(this.sorted().filter(isShown));
        const from = this.shownFrom(list);
        const older = list.filter(m => m.seq < from);
        if (older.length > 0) this.floor = older[Math.max(0, older.length - PAGE)].seq;
    }

    showAll() {
        this.floor = 0;
    }

    view(): TimelineView {
        const all = this.sorted();
        const byId = new Map<string, TimelineMessage>();
        const responses: Record<string, CardResponses> = { ...this.base };
        const reactions: Record<string, Reactions> = { ...this.baseReactions };
        const pinnedAt = new Map<string, number>();
        const changes: { id: string; seq: number; target: string }[] = [];
        for (const m of this.serverPins.values()) if (m.pinnedAt) pinnedAt.set(m.id, time(m.pinnedAt));
        for (const m of all) {
            if (!m.op) {
                byId.set(m.id, m);
                if (m.pinnedAt && !m.deleted) pinnedAt.set(m.id, time(m.pinnedAt));
            } else if (isNotice(m.op)) {
                byId.set(m.id, { ...m, notice: m.op });
            }
        }
        for (const m of all) {
            if (!m.op || m.op.type === 'unknown' || isNotice(m.op)) continue;
            if (m.local && ['edit', 'response', 'reaction'].includes(m.op.type)) changes.push({ id: m.id, seq: m.seq, target: m.op.target });
            applyOp(m, m.op, byId, responses, reactions, pinnedAt);
        }

        const list = [...byId.values()].sort((a, b) => a.seq - b.seq);
        const reachable = this.reachable(list);
        const from = this.shownFrom(reachable);
        const messages = reachable.filter(m => m.seq >= from);
        const pins = [...pinnedAt.entries()]
            .sort((a, b) => b[1] - a[1])
            .map(([id]) => byId.get(id) ?? this.serverPins.get(id))
            .filter((m): m is TimelineMessage => !!m && !m.deleted);
        const erase = [
            ...list.filter(m => m.deleted && m.local && !this.records.get(m.id)?.deleted).map(m => ({ id: m.id, seq: m.seq, keep: true })),
            ...changes.filter(c => byId.get(c.target)?.deleted).map(c => ({ id: c.id, seq: c.seq, keep: false })),
        ];
        return { messages, pins, responses, reactions, hasMore: this.serverMore || reachable.length > messages.length, erase };
    }

    /** Takes over what eraseLocal() did on this device. */
    erased(list: { id: string; keep: boolean }[]) {
        for (const { id, keep } of list) {
            const m = this.records.get(id);
            if (!m) continue;
            if (keep) this.records.set(id, asDeleted(m));
            else this.records.delete(id);
        }
    }
}

function without<T>(all: Record<string, T>, ids: string[]): Record<string, T> {
    const next = { ...all };
    for (const id of ids) delete next[id];
    return next;
}

function asDeleted(m: TimelineMessage): TimelineMessage {
    const { reply: _r, poll: _p, card: _c, mentions: _m, ...rest } = m;
    return { ...rest, text: null, deleted: true };
}

/** The same rules the server applies to messages it has. */
function applyOp(
    m: TimelineMessage,
    op: Exclude<ChatOp, ChatNotice | { type: 'unknown' }>,
    byId: Map<string, TimelineMessage>,
    responses: Record<string, CardResponses>,
    reactions: Record<string, Reactions>,
    pinnedAt: Map<string, number>,
) {
    const target = byId.get(op.target);
    if (!target || target.notice || target.deleted) return;
    switch (op.type) {
        case 'edit':
            if (m.senderId !== target.senderId || time(m.createdAt) - time(target.createdAt) > CHAT_EDIT_WINDOW_MS) return;
            byId.set(target.id, { ...target, text: op.text, mentions: op.mentions, editedAt: m.createdAt });
            return;
        case 'delete':
            if (m.senderId !== target.senderId) return;
            byId.set(target.id, asDeleted(target));
            pinnedAt.delete(target.id);
            delete responses[target.id];
            delete reactions[target.id];
            return;
        case 'pin':
            if (op.pinned) pinnedAt.set(target.id, time(m.createdAt));
            else pinnedAt.delete(target.id);
            return;
        case 'response': {
            const card = { ...(responses[target.id] ?? {}) };
            if (op.data) card[m.senderId] = { data: op.data, at: time(m.createdAt) };
            else delete card[m.senderId];
            responses[target.id] = card;
            return;
        }
        case 'reaction': {
            const all = { ...(reactions[target.id] ?? {}) };
            if (op.emoji) all[m.senderId] = { emoji: op.emoji, at: time(m.createdAt) };
            else delete all[m.senderId];
            reactions[target.id] = all;
        }
    }
}
