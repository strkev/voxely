import React from 'react';
import type { ChatMessage } from '@/components/room/RoomTopbar';
import type { DecryptedChatMessage } from '@/lib/e2ee/group-chat';
import { CARD_LABEL, cleanChoice, type CardResponses, type ChatCard, type ChatPoll } from '@/lib/chat-message';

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
    myId: string;
    nameOf: (id: string) => string;
}

/** A stored group chat message as the chat panel shows it. */
export function fromGroupMessage(m: DecryptedChatMessage & { history?: boolean }, cards?: CardContext): ChatMessage {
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
    };
}

// ── URL parser: splits text into plain segments and URL segments ───────────────
const URL_RE = /(https?:\/\/[^\s]+)/g;

export function parseLinks(text: string): React.ReactNode[] {
    const parts = text.split(URL_RE);
    return parts.map((part, i) => {
        if (URL_RE.test(part)) {
            // Reset lastIndex after test()
            URL_RE.lastIndex = 0;
            return (
                <a
                    key={i}
                    href={part}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="underline underline-offset-2 hover:opacity-80 break-all"
                    onClick={e => e.stopPropagation()}
                >
                    {part}
                </a>
            );
        }
        return part;
    });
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
