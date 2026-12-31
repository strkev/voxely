/**
 * Chat export and import, all in this browser.
 *
 * Export: a backup file (JSON, optionally encrypted with a password) or a
 * readable text file. The server has no part in it, so it works the same with
 * zero knowledge.
 *
 * Import: reads a backup back into the same chat, on this device only.
 * Nothing in the file proves who wrote a message (it was decrypted, anyone
 * could have edited it), so imported messages are marked, cannot be changed,
 * never replace a real message and are never sent to anyone. Everything in
 * the file goes through the same checks as a received message.
 */
import { CARD_LABEL, cleanCard, cleanMentions, cleanPoll, cleanReply, type CardResponses } from '@/lib/chat-message';
import { filePasswordKey, newKdf, type KdfParams } from './account';
import type { TimelineMessage, TimelineView } from './chat-timeline';
import type { DecryptedChatResponse } from './group-chat';
import { b64, unb64 } from './identity';

export const IMPORT_MAX_BYTES = 50 * 1024 * 1024;
const IMPORT_MAX_MESSAGES = 200_000;
const TEXT_MAX = 2000;
const AAD = new TextEncoder().encode('voxely/v1/chat-export');

export interface ArchiveChat {
    id: string;
    kind: 'group' | 'direct';
    name: string;
    members: { id: string; name: string }[];
}

interface ArchiveMessage {
    id: string;
    seq: number;
    senderId: string;
    senderName: string;
    createdAt: string;
    editedAt?: string;
    pinnedAt?: string;
    text?: string;
    reply?: unknown;
    poll?: unknown;
    card?: unknown;
    mentions?: unknown;
    deleted?: boolean;
    notice?: { on: boolean };
}

export interface Archive {
    format: 'voxely-chat';
    version: 1;
    exportedAt: string;
    chat: ArchiveChat;
    messages: ArchiveMessage[];
    responses: Record<string, CardResponses>;
}

interface SealedArchive {
    format: 'voxely-chat-encrypted';
    version: 1;
    kdf: KdfParams;
    data: string;
}

export class ArchiveError extends Error {
    constructor(message: string, readonly code?: 'password') {
        super(message);
    }
}

// ── Export ───────────────────────────────────────────────────────────────────

export function makeArchive(chat: ArchiveChat, view: TimelineView): Archive {
    const pinned = new Map(view.pins.map((m, i) => [m.id, i]));
    const now = Date.now();
    return {
        format: 'voxely-chat',
        version: 1,
        exportedAt: new Date(now).toISOString(),
        chat,
        messages: view.messages.filter(m => m.deleted || m.notice || m.text !== null).map(m => ({
            id: m.id, seq: m.seq, senderId: m.senderId, senderName: m.senderName, createdAt: m.createdAt,
            ...(m.editedAt ? { editedAt: m.editedAt } : {}),
            // Only their order counts.
            ...(pinned.has(m.id) ? { pinnedAt: m.pinnedAt ?? new Date(now - pinned.get(m.id)! * 1000).toISOString() } : {}),
            ...(m.notice ? { notice: m.notice } : m.deleted ? { deleted: true } : {
                text: m.text!,
                ...(m.reply ? { reply: m.reply } : {}), ...(m.poll ? { poll: m.poll } : {}),
                ...(m.card ? { card: m.card } : {}), ...(m.mentions ? { mentions: m.mentions } : {}),
            }),
        })),
        responses: view.responses,
    };
}

/** The backup file's content; with a password only readable with it. */
export async function sealArchive(archive: Archive, password: string): Promise<string> {
    const json = JSON.stringify(archive);
    if (!password) return json;
    const kdf = newKdf();
    const key = await filePasswordKey(password, kdf);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: AAD }, key, new TextEncoder().encode(json)));
    const blob = new Uint8Array(12 + ct.length);
    blob.set(iv);
    blob.set(ct, 12);
    return JSON.stringify({ format: 'voxely-chat-encrypted', version: 1, kdf, data: b64(blob) } satisfies SealedArchive);
}

/** The chat as plain text, one message per line. */
export function archiveText(archive: Archive): string {
    const names = new Map(archive.chat.members.map(m => [m.id, m.name]));
    const at = (iso: string) => {
        const d = new Date(iso);
        const p = (n: number) => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
    };
    const lines = [
        `Voxely chat: ${archive.chat.name}`,
        `Members: ${archive.chat.members.map(m => m.name).join(', ')}`,
        `Exported: ${at(archive.exportedAt)}`,
        '',
    ];
    for (const m of archive.messages) {
        const head = `[${at(m.createdAt)}] `;
        if (m.notice) {
            lines.push(`${head}* ${m.senderName} turned zero knowledge ${m.notice.on ? 'on' : 'off'}`);
            continue;
        }
        if (m.deleted) {
            lines.push(`${head}${m.senderName}: (deleted)`);
            continue;
        }
        const reply = cleanReply(m.reply);
        const poll = cleanPoll(m.poll);
        const card = cleanCard(m.card);
        const label = poll ? 'Poll: ' : card ? `${CARD_LABEL[card.kind]}: ` : '';
        lines.push(`${head}${m.senderName}: ${reply ? `(to ${reply.name}: "${reply.text}") ` : ''}${label}${(m.text ?? '').replace(/\n/g, '\n    ')}${m.editedAt ? ' (edited)' : ''}`);
        for (const o of poll?.options ?? []) {
            const voters = Object.entries(archive.responses[m.id] ?? {})
                .filter(([, r]) => Array.isArray(r.data.options) && r.data.options.includes(o.id))
                .map(([id]) => names.get(id) ?? 'Former member');
            lines.push(`    - ${o.text}: ${voters.length}${voters.length ? ` (${voters.join(', ')})` : ''}`);
        }
    }
    return lines.join('\n') + '\n';
}

export function archiveFileName(archive: Archive, ext: 'json' | 'txt'): string {
    const name = archive.chat.name.normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'chat';
    return `voxely-${name}-${archive.exportedAt.slice(0, 10)}.${ext}`;
}

// ── Import ───────────────────────────────────────────────────────────────────

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isId = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-zA-Z-]{1,64}$/.test(v);
const isTime = (v: unknown): v is string => typeof v === 'string' && v.length <= 40 && Number.isFinite(new Date(v).getTime());

/** Whether a file needs a password. Throws if it is no chat backup. */
export function isSealed(json: string): boolean {
    let v: unknown;
    try {
        v = JSON.parse(json);
    } catch {
        throw new ArchiveError('This is not a Voxely chat backup');
    }
    if (isRecord(v) && v.format === 'voxely-chat-encrypted' && v.version === 1) return true;
    if (isRecord(v) && v.format === 'voxely-chat' && v.version === 1) return false;
    throw new ArchiveError(isRecord(v) && typeof v.format === 'string' && v.format.startsWith('voxely-chat')
        ? 'This backup is from a newer version of Voxely'
        : 'This is not a Voxely chat backup');
}

/** Opens a backup file for a chat; refuses one of another chat. */
export async function openArchive(json: string, password: string, chat: ArchiveChat): Promise<Archive> {
    let v: unknown;
    if (isSealed(json)) {
        const sealed = JSON.parse(json) as Partial<SealedArchive>;
        const k = sealed.kdf;
        if (!isRecord(k) || typeof k.salt !== 'string' || ![k.memory, k.time, k.threads].every(Number.isInteger) || typeof sealed.data !== 'string') {
            throw new ArchiveError('This backup is damaged');
        }
        try {
            const key = await filePasswordKey(password, k as unknown as KdfParams);
            const blob = unb64(sealed.data);
            const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: blob.slice(0, 12), additionalData: AAD }, key, blob.slice(12));
            v = JSON.parse(new TextDecoder().decode(pt));
        } catch {
            throw new ArchiveError('Wrong password, or the file is damaged', 'password');
        }
    } else {
        v = JSON.parse(json);
    }
    const from = isRecord(v) && isRecord(v.chat) ? v.chat : null;
    if (!isRecord(v) || !from || !Array.isArray(v.messages)) throw new ArchiveError('This backup is damaged');
    // The same chat; or a new 1:1 chat of the same two people (they were not friends for a while).
    const ids = (list: unknown) => (Array.isArray(list) ? list.map(m => (isRecord(m) ? String(m.id) : '')).sort().join() : '');
    const samePair = chat.kind === 'direct' && from.kind === 'direct' && ids(from.members) === ids(chat.members);
    if (from.id !== chat.id && !samePair) throw new ArchiveError('This backup is of another chat');
    if (v.messages.length > IMPORT_MAX_MESSAGES) throw new ArchiveError('This backup has too many messages');
    return v as unknown as Archive;
}

/** Joins two imports of one chat; the later file wins. */
export function mergeArchives(old: unknown, next: Archive): Archive {
    if (!isRecord(old) || !Array.isArray(old.messages)) return next;
    const messages = new Map([...(old.messages as ArchiveMessage[]), ...next.messages].map(m => [m.id, m]));
    if (messages.size > IMPORT_MAX_MESSAGES) throw new ArchiveError('Too many imported messages');
    return { ...next, messages: [...messages.values()], responses: { ...(isRecord(old.responses) ? (old.responses as Archive['responses']) : {}), ...next.responses } };
}

/** The messages and responses of an opened backup, each checked like a received one. */
export function readArchive(data: unknown): { messages: TimelineMessage[]; responses: DecryptedChatResponse[] } {
    const out: { messages: TimelineMessage[]; responses: DecryptedChatResponse[] } = { messages: [], responses: [] };
    if (!isRecord(data) || !Array.isArray(data.messages)) return out;
    for (const m of data.messages as unknown[]) {
        if (!isRecord(m) || !isId(m.id) || !isId(m.senderId) || !Number.isSafeInteger(m.seq) || (m.seq as number) < 1 || !isTime(m.createdAt)) continue;
        const notice = isRecord(m.notice) && typeof m.notice.on === 'boolean' ? { on: m.notice.on } : undefined;
        const deleted = !notice && m.deleted === true;
        if (!notice && !deleted && typeof m.text !== 'string') continue;
        out.messages.push({
            id: m.id,
            seq: m.seq as number,
            epoch: 0,
            senderId: m.senderId,
            senderName: typeof m.senderName === 'string' ? m.senderName.slice(0, 64) : 'Unknown',
            createdAt: m.createdAt,
            editedAt: isTime(m.editedAt) ? m.editedAt : undefined,
            pinnedAt: isTime(m.pinnedAt) ? m.pinnedAt : undefined,
            text: deleted ? null : notice ? '' : (m.text as string).slice(0, TEXT_MAX),
            deleted,
            history: true,
            imported: true,
            ...(notice ? { op: { type: 'mode' as const, on: notice.on } } : deleted ? {} : {
                reply: cleanReply(m.reply), poll: cleanPoll(m.poll), card: cleanCard(m.card), mentions: cleanMentions(m.mentions),
            }),
        });
    }
    if (isRecord(data.responses)) {
        for (const [messageId, byUser] of Object.entries(data.responses)) {
            if (!isId(messageId) || !isRecord(byUser)) continue;
            for (const [userId, r] of Object.entries(byUser)) {
                if (isId(userId) && isRecord(r) && isRecord(r.data) && typeof r.at === 'number') {
                    out.responses.push({ messageId, userId, response: { data: r.data, at: r.at } });
                }
            }
        }
    }
    return out;
}
