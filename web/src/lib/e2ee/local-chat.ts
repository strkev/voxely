/**
 * Chat history on this device, for zero knowledge chats.
 *
 * The server holds a message of such a chat only until every member's browser
 * has stored it here. What is stored is what the server had: the ciphertext.
 * Reading it takes the account keys, so after signing out nobody can read it
 * on this device.
 *
 * collect() fetches what is held, stores it and only then tells the server.
 * If storing fails (private window, disk full) the server is not told, and
 * the messages stay there.
 */
import { api } from '@/lib/api';
import { logger } from '@/lib/log';
import { openDatabase } from '@/lib/open-db';
import type { AccountKeys } from './account';
import type { StoredChatMessage, StoredChatResponse } from './group-chat';

const log = logger('local-chat');

const DB_NAME = 'voxely-chats';
const STORES = ['messages', 'responses', 'positions', 'imports'] as const;
type StoreName = (typeof STORES)[number];

/** Runs fn in one transaction; resolves once it is safely written. */
async function run<T>(stores: StoreName[], mode: IDBTransactionMode, fn: (store: (s: StoreName) => IDBObjectStore) => IDBRequest | void): Promise<T> {
    const db = await openDatabase(DB_NAME, STORES);
    try {
        return await new Promise<T>((resolve, reject) => {
            const tx = db.transaction(stores, mode);
            const req = fn(s => tx.objectStore(s));
            tx.oncomplete = () => resolve(req?.result as T);
            tx.onerror = () => reject(tx.error ?? new Error('Storage failed'));
            tx.onabort = () => reject(tx.error ?? new Error('Storage failed'));
        });
    } finally {
        db.close();
    }
}

// Keys are strings that sort by chat, then by sequence.
const chatKey = (userId: string, roomId: string) => `${userId}|${roomId}|`;
const messageKey = (userId: string, roomId: string, seq: number) => chatKey(userId, roomId) + String(seq).padStart(16, '0');
const within = (prefix: string, from = '') => IDBKeyRange.bound(prefix + from, prefix + '\uffff');

// ── Reading and writing ──────────────────────────────────────────────────────

/** Stores messages as the server sent them. */
export function storeMessages(userId: string, roomId: string, messages: StoredChatMessage[], responses: StoredChatResponse[] = [], position?: Position): Promise<void> {
    return run(['messages', 'responses', 'positions'], 'readwrite', store => {
        for (const m of messages) store('messages').put({ ...m, held: true }, messageKey(userId, roomId, m.seq));
        for (const r of responses) store('responses').put(r, `${chatKey(userId, roomId)}${r.messageId}|${r.userId}${r.reaction ? '|reaction' : ''}`);
        if (position) store('positions').put(position, chatKey(userId, roomId));
    });
}

export async function readLocalChat(userId: string, roomId: string): Promise<{ messages: StoredChatMessage[]; responses: StoredChatResponse[] }> {
    const range = () => within(chatKey(userId, roomId));
    return {
        messages: await run<StoredChatMessage[]>(['messages'], 'readonly', s => s('messages').getAll(range())),
        responses: await run<StoredChatResponse[]>(['responses'], 'readonly', s => s('responses').getAll(range())),
    };
}

/** Erases deleted and disappeared messages here too: text and responses (keep: the message stays as "deleted"), and changes to them. */
export function eraseLocal(userId: string, roomId: string, list: { id: string; seq: number; keep: boolean }[]): Promise<void> {
    return run(['messages', 'responses'], 'readwrite', store => {
        for (const { id, seq, keep } of list) {
            const key = messageKey(userId, roomId, seq);
            store('responses').delete(within(`${chatKey(userId, roomId)}${id}|`));
            if (!keep) {
                store('messages').delete(key);
                continue;
            }
            const req = store('messages').get(key) as IDBRequest<StoredChatMessage | undefined>;
            req.onsuccess = () => {
                if (req.result) store('messages').put({ ...req.result, ciphertext: null, deletedAt: req.result.deletedAt ?? new Date().toISOString() }, key);
            };
        }
    });
}

/** Erases every message on this device whose time is up, also of chats that are not open. */
export async function sweepLocal(userId: string, now = Date.now()): Promise<void> {
    const prefix = `${userId}|`;
    await run(['messages', 'responses'], 'readwrite', store => {
        const req = store('messages').openCursor(within(prefix));
        req.onsuccess = () => {
            const cursor = req.result as IDBCursorWithValue | null;
            if (!cursor) return;
            const m = cursor.value as StoredChatMessage;
            if (m.expiresAt && new Date(m.expiresAt).getTime() <= now) {
                const roomId = String(cursor.key).slice(prefix.length).split('|')[0];
                store('responses').delete(within(`${chatKey(userId, roomId)}${m.id}|`));
                cursor.delete();
            }
            cursor.continue();
        };
    });
}

/** Unread messages from others in this device's copy. */
export async function countLocalUnread(userId: string, roomId: string, readSeq: number): Promise<number> {
    try {
        const prefix = chatKey(userId, roomId);
        const after = await run<StoredChatMessage[]>(['messages'], 'readonly', s => s('messages').getAll(within(prefix, String(readSeq + 1).padStart(16, '0'))));
        const now = Date.now();
        return after.filter(m => m.senderId !== userId && !m.silent && m.ciphertext && !(m.expiresAt && new Date(m.expiresAt).getTime() <= now)).length;
    } catch {
        return 0;
    }
}

/** Removes a chat from this device (left or deleted groups). */
export async function forgetLocalChat(userId: string, roomId?: string): Promise<void> {
    const prefix = roomId ? chatKey(userId, roomId) : `${userId}|`;
    try {
        await run([...STORES], 'readwrite', store => {
            for (const s of STORES) store(s).delete(within(prefix));
        });
    } catch (err) {
        log.warn('forget', err);
    }
}

// ── Collecting held messages ─────────────────────────────────────────────────

/** How far this device has stored a chat, and told the server. */
interface Position {
    round: number;
    seq: number;
    told: number;
}

type HeldPage = { messages: StoredChatMessage[]; responses: StoredChatResponse[]; hasMore: boolean; round: number };

const listeners = new Set<(roomId: string) => void>();
/** Called when messages of a chat were added to this device's copy. */
export function onCollected(fn: (roomId: string) => void): () => void {
    listeners.add(fn);
    return () => void listeners.delete(fn);
}

async function collectNow(userId: string, roomId: string): Promise<void> {
    const key = chatKey(userId, roomId);
    let at = (await run<Position | undefined>(['positions'], 'readonly', s => s('positions').get(key))) ?? { round: 0, seq: 0, told: 0 };
    const path = `/api/groups/${roomId}/chat`;
    let stored = false;
    for (;;) {
        const r = await api<HeldPage>(`${path}/held?after=${at.seq}`);
        if (!r.ok) throw new Error(r.data.error || 'Could not load held messages');
        const page = r.data;
        if (page.round !== at.round) {
            // Switched on (again) since: older messages may be held now.
            const again = at.seq > 0;
            at = { round: page.round, seq: 0, told: 0 };
            if (again) continue;
        }
        if (page.messages.length > 0) {
            at = { ...at, seq: Math.max(...page.messages.map(m => m.seq)) };
            await storeMessages(userId, roomId, page.messages, page.responses, at);
            stored = true;
        }
        if (at.seq > at.told) {
            const ack = await api(`${path}/stored`, { method: 'PUT', body: { seq: at.seq, round: at.round } });
            if (!ack.ok) throw new Error(ack.data.error || 'Could not confirm stored messages');
            at = { ...at, told: at.seq };
            await run(['positions'], 'readwrite', s => s('positions').put(at, key));
        }
        if (!page.hasMore) break;
    }
    if (stored) {
        // Ask the browser not to clear this under storage pressure.
        void navigator.storage?.persist?.().catch(() => {});
        listeners.forEach(fn => fn(roomId));
    }
}

const running = new Map<string, { promise: Promise<void>; again: boolean }>();

/** Moves held messages of a chat to this device. One run at a time per chat; a call during a run adds one more. */
export function collect(userId: string, roomId: string): Promise<void> {
    const key = chatKey(userId, roomId);
    const busy = running.get(key);
    if (busy) {
        busy.again = true;
        return busy.promise;
    }
    const job = { again: false, promise: Promise.resolve() };
    job.promise = (async () => {
        try {
            do {
                job.again = false;
                await collectNow(userId, roomId);
            } while (job.again);
        } finally {
            running.delete(key);
        }
    })();
    running.set(key, job);
    return job.promise;
}

const timers = new Map<string, ReturnType<typeof setTimeout>>();
/** collect() shortly after the last of several messages. */
export function collectSoon(userId: string, roomId: string) {
    clearTimeout(timers.get(roomId));
    timers.set(roomId, setTimeout(() => {
        timers.delete(roomId);
        collect(userId, roomId).catch(err => log.warn('collect', err));
    }, 400));
}

// ── Imported messages ────────────────────────────────────────────────────────
// Read from a backup file (chat-archive.ts). Stored as one blob per chat,
// encrypted with the account's vault key; it never leaves this device.

const importAad = (userId: string, roomId: string) => new TextEncoder().encode(`voxely/v1/chat-import|${userId}|${roomId}`);

const importListeners = new Set<(roomId: string) => void>();
/** Called when imported messages were added or removed. */
export function onImported(fn: (roomId: string) => void): () => void {
    importListeners.add(fn);
    return () => void importListeners.delete(fn);
}

export async function writeImport(me: AccountKeys, roomId: string, data: unknown | null): Promise<void> {
    const key = chatKey(me.userId, roomId);
    if (data === null) {
        await run(['imports'], 'readwrite', s => s('imports').delete(key));
        importListeners.forEach(fn => fn(roomId));
        return;
    }
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: importAad(me.userId, roomId) }, me.vault, new TextEncoder().encode(JSON.stringify(data)));
    await run(['imports'], 'readwrite', s => s('imports').put({ iv, ct }, key));
    importListeners.forEach(fn => fn(roomId));
}

export async function readImport(me: AccountKeys, roomId: string): Promise<unknown | null> {
    try {
        const blob = await run<{ iv: Uint8Array<ArrayBuffer>; ct: ArrayBuffer } | undefined>(['imports'], 'readonly', s => s('imports').get(chatKey(me.userId, roomId)));
        if (!blob) return null;
        const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: blob.iv, additionalData: importAad(me.userId, roomId) }, me.vault, blob.ct);
        return JSON.parse(new TextDecoder().decode(pt));
    } catch (err) {
        log.warn('import unreadable', err);
        return null;
    }
}
