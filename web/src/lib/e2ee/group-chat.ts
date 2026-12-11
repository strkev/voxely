/**
 * Persistent, end-to-end encrypted group chat (KONZEPT_GRUPPENCHAT.md).
 *
 * Every group has numbered *epochs*. An epoch key K_e (random AES-256) is made
 * in a member's browser and wrapped for each member's account ECDH key:
 *
 *   info    = "voxely/v1/chat-epoch|<group>|<e>|<creator>|<member>"
 *   kek     = HKDF-SHA256(ECDH(creator, member), salt = group, info)
 *   wrapped = IV ‖ AES-256-GCM(kek, K_e, aad = info)
 *   sig     = ECDSA-P256-SHA256(creator's account signing key, info ‖ wrapped)
 *
 * Messages are AES-256-GCM under K_e with
 *
 *   aad = "voxely/v1/chat-msg|<group>|<e>|<sender>|<message id>"
 *
 * The server sets the sender from the session; because the sender is part of
 * the AAD, it cannot pass a message off as someone else's.
 *
 * Any membership change makes the current epoch stale and the server refuses
 * messages until a member's browser creates the next one (wrapped only for the
 * members of that moment). New members therefore cannot read older epochs, and
 * removed members get no new keys. The account keys come back on any device
 * with the password (see account.ts), so the whole history since joining is
 * readable everywhere.
 */
import { api } from '@/lib/api';
import { getAccountKeys, type AccountKeys } from './account';
import { b64, unb64 } from './identity';
import { logger } from '@/lib/log';

const log = logger('group-chat');

const enc = new TextEncoder();
const dec = new TextDecoder();
const MAX_TEXT = 2000; // worst case (all \uXXXX escapes) still fits the 16 KiB server limit

export interface ChatMember {
    id: string;
    ecdhPublic: string | null;
    signPublic: string | null;
}

interface WrappedEpochKey {
    epoch: number;
    wrapped: string;
    signature: string;
    creatorId: string;
    creatorEcdhPublic: string;
    creatorSignPublic: string;
}

export interface ChatKeysResponse {
    epoch: number;
    current: boolean;
    keys: WrappedEpochKey[];
    members: ChatMember[];
}

/** A message as stored by the server (ciphertext only). */
export interface StoredChatMessage {
    id: string;
    seq: number;
    epoch: number;
    senderId: string;
    senderName: string;
    createdAt: string;
    ciphertext: string;
}

export interface DecryptedChatMessage {
    id: string;
    seq: number;
    senderId: string;
    senderName: string;
    createdAt: string;
    /** null when it could not be decrypted (missing key, tampered). */
    text: string | null;
}

export class ChatError extends Error {
    constructor(
        message: string,
        readonly code?: string,
    ) {
        super(message);
    }
}

const epochInfo = (group: string, epoch: number, from: string, to: string) => `voxely/v1/chat-epoch|${group}|${epoch}|${from}|${to}`;
const messageAad = (group: string, epoch: number, sender: string, id: string) => `voxely/v1/chat-msg|${group}|${epoch}|${sender}|${id}`;

function concat(a: Uint8Array, b: Uint8Array): Uint8Array<ArrayBuffer> {
    const out = new Uint8Array(a.length + b.length);
    out.set(a);
    out.set(b, a.length);
    return out;
}

/** AES key for wrapping an epoch key between two accounts. */
async function wrappingKey(own: CryptoKey, peerEcdhPublic: string, group: string, info: string): Promise<CryptoKey> {
    const peer = await crypto.subtle.importKey('raw', unb64(peerEcdhPublic), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const bits = await crypto.subtle.deriveBits({ name: 'ECDH', public: peer }, own, 256);
    const ikm = await crypto.subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
        { name: 'HKDF', hash: 'SHA-256', salt: enc.encode(group), info: enc.encode(info) },
        ikm,
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt', 'decrypt'],
    );
}

async function unwrapEpochKey(group: string, me: AccountKeys, k: WrappedEpochKey): Promise<CryptoKey> {
    const info = epochInfo(group, k.epoch, k.creatorId, me.userId);
    const wrapped = unb64(k.wrapped);
    const verifier = await crypto.subtle.importKey('raw', unb64(k.creatorSignPublic), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    const valid = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, verifier, unb64(k.signature), concat(enc.encode(info), wrapped));
    if (!valid) throw new ChatError('Invalid signature on a chat key');
    const kek = await wrappingKey(me.ecdh, k.creatorEcdhPublic, group, info);
    const raw = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: wrapped.slice(0, 12), additionalData: enc.encode(info) }, kek, wrapped.slice(12));
    return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

/**
 * Chat state of one group in this tab: epoch keys (never leave the browser),
 * the current epoch and the members' public keys.
 */
export class GroupChatKeys {
    private keys = new Map<number, Promise<CryptoKey | null>>();
    epoch = 0;
    current = false;
    members: ChatMember[] = [];

    constructor(
        readonly groupId: string,
        readonly me: AccountKeys,
    ) {}

    /** Loads the state and unwraps keys not seen before. */
    async refresh(): Promise<void> {
        const r = await api<ChatKeysResponse>(`/api/groups/${this.groupId}/chat/keys`);
        if (!r.ok) throw new ChatError(r.data.error || 'Could not load the chat keys', r.status === 404 ? 'not_member' : undefined);
        this.epoch = r.data.epoch;
        this.current = r.data.current;
        this.members = r.data.members ?? [];
        for (const k of r.data.keys ?? []) {
            if (this.keys.has(k.epoch)) continue;
            this.keys.set(
                k.epoch,
                unwrapEpochKey(this.groupId, this.me, k).catch(err => {
                    log.warn('could not open key of epoch', k.epoch, err);
                    return null;
                }),
            );
        }
    }

    key(epoch: number): Promise<CryptoKey | null> {
        return this.keys.get(epoch) ?? Promise.resolve(null);
    }

    /**
     * Starts the next epoch: a fresh key, wrapped for every member that has
     * account keys. Returns false when someone else was faster or the members
     * changed meanwhile (the caller refreshes and tries again).
     */
    async rotate(): Promise<boolean> {
        const next = this.epoch + 1;
        const raw = crypto.getRandomValues(new Uint8Array(32));
        const wrapped = [];
        for (const m of this.members) {
            if (!m.ecdhPublic || !m.signPublic) continue; // legacy account: gets keys from the next epoch after its upgrade
            const info = epochInfo(this.groupId, next, this.me.userId, m.id);
            const kek = await wrappingKey(this.me.ecdh, m.ecdhPublic, this.groupId, info);
            const iv = crypto.getRandomValues(new Uint8Array(12));
            const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(info) }, kek, raw));
            const blob = concat(iv, ct);
            const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, this.me.sign, concat(enc.encode(info), blob));
            wrapped.push({ userId: m.id, wrapped: b64(blob), signature: b64(sig) });
        }
        const r = await api(`/api/groups/${this.groupId}/chat/epochs`, { body: { epoch: next, keys: wrapped } });
        if (!r.ok) {
            const code = (r.data as { code?: string }).code;
            if (code === 'epoch_taken' || code === 'members_changed') return false;
            throw new ChatError(r.data.error || 'Could not start a new chat key', code);
        }
        const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
        raw.fill(0);
        this.keys.set(next, Promise.resolve(key));
        this.epoch = next;
        this.current = true;
        return true;
    }

    /** Makes sure there is a current epoch whose key this browser holds. */
    async ensureCurrent(): Promise<CryptoKey> {
        for (let attempt = 0; attempt < 4; attempt++) {
            if (this.current) {
                const key = await this.key(this.epoch);
                if (key) return key;
                // A current epoch without a key for us: wait for the refresh below.
            } else if (await this.rotate()) {
                const key = await this.key(this.epoch);
                if (key) return key;
            }
            await this.refresh();
        }
        throw new ChatError('The chat key could not be set up. Please try again.');
    }

    async decrypt(m: StoredChatMessage): Promise<DecryptedChatMessage> {
        const base = { id: m.id, seq: m.seq, senderId: m.senderId, senderName: m.senderName || 'Deleted user', createdAt: m.createdAt };
        let key = await this.key(m.epoch);
        if (!key && m.epoch > this.epoch) {
            await this.refresh().catch(() => {});
            key = await this.key(m.epoch);
        }
        if (!key) return { ...base, text: null };
        try {
            const blob = unb64(m.ciphertext);
            const pt = await crypto.subtle.decrypt(
                { name: 'AES-GCM', iv: blob.slice(0, 12), additionalData: enc.encode(messageAad(this.groupId, m.epoch, m.senderId, m.id)) },
                key,
                blob.slice(12),
            );
            const body = JSON.parse(dec.decode(pt)) as { v?: number; text?: unknown };
            return { ...base, text: body.v === 1 && typeof body.text === 'string' ? body.text : null };
        } catch {
            return { ...base, text: null };
        }
    }

    /** Encrypts and stores a message; retries once over a key change. */
    async send(text: string): Promise<StoredChatMessage> {
        if (!text.trim() || text.length > MAX_TEXT) throw new ChatError('Message is empty or too long');
        for (let attempt = 0; attempt < 3; attempt++) {
            const key = await this.ensureCurrent();
            const epoch = this.epoch;
            const id = crypto.randomUUID();
            const iv = crypto.getRandomValues(new Uint8Array(12));
            const ct = await crypto.subtle.encrypt(
                { name: 'AES-GCM', iv, additionalData: enc.encode(messageAad(this.groupId, epoch, this.me.userId, id)) },
                key,
                enc.encode(JSON.stringify({ v: 1, text })),
            );
            const r = await api<{ message: StoredChatMessage }>(`/api/groups/${this.groupId}/chat/messages`, {
                body: { id, epoch, ciphertext: b64(concat(iv, new Uint8Array(ct))) },
            });
            if (r.ok) return r.data.message;
            const code = (r.data as { code?: string }).code;
            if (code !== 'epoch_stale') throw new ChatError(r.data.error || 'Message could not be sent', code);
            await this.refresh(); // members changed: next round starts a new epoch
        }
        throw new ChatError('Message could not be sent. Please try again.');
    }
}

/** Opens the chat keys of a group for the signed-in account (null: keys missing on this device). */
export async function openGroupChat(groupId: string, userId: string): Promise<GroupChatKeys | null> {
    const me = await getAccountKeys(userId);
    if (!me) return null;
    const chat = new GroupChatKeys(groupId, me);
    await chat.refresh();
    return chat;
}

/**
 * Called after this browser changed the members of a group: starts the next
 * epoch right away, so the others can keep writing. Failures are harmless –
 * the next sender does it then.
 */
export async function rotateAfterMemberChange(groupId: string, userId: string): Promise<void> {
    try {
        const chat = await openGroupChat(groupId, userId);
        if (chat && !chat.current) await chat.ensureCurrent();
    } catch (err) {
        log.warn('rotation after member change', err);
    }
}
