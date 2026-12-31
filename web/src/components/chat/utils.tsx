import React from 'react';
import type { ChatMessage } from '@/components/room/RoomTopbar';
import type { TimelineMessage } from '@/lib/e2ee/chat-timeline';
import type { GroupMember } from '@/store/useGroupsStore';
import { groupReactions, type Reactions } from '@/lib/reactions';
import { CARD_LABEL, cleanChoice, mentionSpans, type CardResponses, type ChatCard, type ChatMention, type ChatPoll } from '@/lib/chat-message';

/** A poll with its votes counted, as the poll card shows it. */
export interface PollView {
    options: { id: string; text: string; voters: { id: string; name: string }[] }[];
    multi: boolean;
    /** What this user chose. */
    mine: string[];
    /** How many people voted. */
    voters: number;
}

/** Counts the votes of a poll; only valid choices of each voter count. */
export function pollView(poll: ChatPoll, responses: CardResponses | undefined, myId: string, nameOf: (id: string) => string): PollView {
    const options = poll.options.map(o => ({ ...o, voters: [] as { id: string; name: string }[] }));
    let voters = 0;
    let mine: string[] = [];
    for (const [userId, r] of Object.entries(responses ?? {})) {
        const picked = cleanChoice(r.data.options, poll);
        if (picked.length === 0) continue;
        voters++;
        if (userId === myId) mine = picked;
        for (const o of options) if (picked.includes(o.id)) o.voters.push({ id: userId, name: userId === myId ? 'You' : nameOf(userId) });
    }
    return { options, multi: poll.multi, mine, voters };
}

/** A card with everyone's responses, as its bubble shows it. */
export interface CardView {
    card: ChatCard;
    responses: CardResponses;
}

/** A short line for quotes, pins and toasts: polls and cards say what they are. */
export function previewText(m: { text: string; poll?: unknown; card?: { card: ChatCard } | ChatCard }): string {
    if (m.poll) return `Poll: ${m.text}`;
    const kind = m.card && ('card' in m.card ? m.card.card.kind : m.card.kind);
    return kind ? `${CARD_LABEL[kind]}: ${m.text}` : m.text;
}

/** Responses to polls and cards, and who is who, for the bubbles. */
export interface CardContext {
    responses: Record<string, CardResponses>;
    reactions: Record<string, Reactions>;
    myId: string;
    nameOf: (id: string) => string;
    /** Who has read how far (GroupMember.readSeq). */
    members?: GroupMember[];
}

/**
 * Whether the others have read an own message: everyone who was in the chat
 * when it was sent and shares it. undefined: not our message.
 */
function receiptOf(m: TimelineMessage, { myId, members }: CardContext): ChatMessage['receipt'] {
    if (m.senderId !== myId || m.imported || !members) return undefined;
    const sent = new Date(m.createdAt).getTime();
    const sharing = members.filter(x => x.id !== myId && x.readSeq !== undefined && new Date(x.addedAt).getTime() <= sent);
    const readBy = sharing.filter(x => x.readSeq! >= m.seq).map(x => x.name);
    return { readBy, all: sharing.length > 0 && readBy.length === sharing.length };
}

/** A stored group chat message as the chat panel shows it. */
export function fromGroupMessage(m: TimelineMessage, cards?: CardContext): ChatMessage {
    const undecryptable = m.text === null && !m.deleted;
    return {
        id: m.id,
        text: m.deleted ? '' : (m.text ?? 'This message could not be decrypted.'),
        undecryptable,
        timestamp: m.createdAt,
        userId: m.senderId,
        name: m.senderName,
        history: m.history,
        reply: m.deleted || undecryptable ? undefined : m.reply,
        edited: !!m.editedAt && !m.deleted,
        deleted: m.deleted,
        poll: m.poll && !m.deleted && !undecryptable
            ? pollView(m.poll, cards?.responses[m.id], cards?.myId ?? '', cards?.nameOf ?? (() => 'Someone'))
            : undefined,
        card: m.card && !m.deleted && !undecryptable ? { card: m.card, responses: cards?.responses[m.id] ?? {} } : undefined,
        mentions: m.deleted || undecryptable ? undefined : m.mentions,
        reactions: cards && !m.deleted ? groupReactions(cards.reactions[m.id], cards.myId, cards.nameOf) : undefined,
        receipt: cards && !m.deleted ? receiptOf(m, cards) : undefined,
        expiresAt: m.expiresAt,
        notice: m.notice,
        imported: m.imported,
    };
}

// ── Links ─────────────────────────────────────────────────────────────────────
const URL_RE = /(https?:\/\/[^\s]+)/g;

/**
 * Punctuation after a link belongs to the sentence, not to the link: "(see
 * https://a.b/c)." links to https://a.b/c. A closing bracket stays if the link
 * opened it (https://de.wikipedia.org/wiki/Go_(Programmiersprache)).
 */
function trimUrl(url: string): string {
    const opening: Record<string, string> = { ')': '(', ']': '[', '}': '{' };
    let end = url.length;
    for (; end > 0; end--) {
        const last = url[end - 1];
        if (/[.,;:!?'"…“”‘’«»>*]/.test(last)) continue;
        const open = opening[last];
        if (!open) break;
        const body = url.slice(0, end);
        if (body.split(open).length >= body.split(last).length) break;
    }
    return url.slice(0, end);
}

/**
 * Message text with links, "@Name" mentions (bold; the reader's own name
 * marked) and the current search term highlighted.
 */
export function renderText(
    text: string,
    opts: { mentions?: ChatMention[]; myId?: string; own?: boolean; query?: string },
): React.ReactNode[] {
    const { mentions, myId, own, query } = opts;
    const names = mentions?.map(m => m.name) ?? [];
    const mine = new Set(mentions?.filter(m => m.id === myId).map(m => m.name.toLowerCase()));
    const q = query?.trim().toLowerCase() ?? '';
    const out: React.ReactNode[] = [];
    let key = 0;
    // Search hits inside a plain piece of text.
    const marked = (piece: string): React.ReactNode[] => {
        if (!q) return [piece];
        const parts: React.ReactNode[] = [];
        const lower = piece.toLowerCase();
        let at = 0;
        for (let i = lower.indexOf(q); i !== -1; i = lower.indexOf(q, i + q.length)) {
            if (i > at) parts.push(piece.slice(at, i));
            parts.push(<mark key={`q${key++}`} className="rounded-sm bg-warning/70 text-inherit px-0.5 -mx-0.5">{piece.slice(i, i + q.length)}</mark>);
            at = i + q.length;
        }
        if (at < piece.length) parts.push(piece.slice(at));
        return parts;
    };
    for (const part of text.split(URL_RE)) {
        if (!part) continue;
        if (URL_RE.test(part)) {
            URL_RE.lastIndex = 0;
            const url = trimUrl(part);
            out.push(
                <a key={`l${key++}`} href={url} target="_blank" rel="noopener noreferrer"
                    className="underline underline-offset-2 hover:opacity-80 break-all" onClick={e => e.stopPropagation()}>
                    {marked(url)}
                </a>,
            );
            if (url.length < part.length) out.push(...marked(part.slice(url.length)));
            continue;
        }
        let at = 0;
        for (const span of mentionSpans(part, names)) {
            if (span.start > at) out.push(...marked(part.slice(at, span.start)));
            const me = mine.has(span.name.toLowerCase());
            out.push(
                <span key={`m${key++}`} className={`font-semibold ${me ? (own ? 'bg-white/25' : 'bg-primary/20 text-primary') + ' rounded px-0.5 -mx-0.5' : own ? '' : 'text-primary'}`}>
                    {marked(part.slice(span.start, span.end))}
                </span>,
            );
            at = span.end;
        }
        if (at < part.length) out.push(...marked(part.slice(at)));
    }
    return out;
}

// ── Timestamp formatter ───────────────────────────────────────────────────────
export function formatTime(iso: string): string {
    const d = new Date(iso);
    const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    // Group chats keep their history: older messages show the day as well.
    if (d.toDateString() === new Date().toDateString()) return time;
    const sameYear = d.getFullYear() === new Date().getFullYear();
    return `${d.toLocaleDateString([], sameYear ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' })}, ${time}`;
}

// ── Human-readable file size ──────────────────────────────────────────────────
export function formatFileSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// ── Image detection ───────────────────────────────────────────────────────────
export function isImageFile(fileName: string): boolean {
    const ext = fileName.split('.').pop()?.toLowerCase();
    return !!ext && ['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg'].includes(ext);
}
