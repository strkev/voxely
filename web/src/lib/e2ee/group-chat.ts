/**
 * Persistent, end-to-end encrypted chat of a group or of two friends
 * (KONZEPT_GRUPPENCHAT.md); "group" below stands for either.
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
 * the AAD, it cannot pass a message off as someone else's. An edited message
 * (sender only, for 30 minutes, same epoch) is encrypted with "|edit" added
 * to the AAD, so the server cannot show an edit as the original text. A
 * deleted message has no ciphertext any more.
 *
 * Plaintext: { v: 1, text, reply?, poll?, card? } – reply quotes another
 * message (its id, sender and a short excerpt, so the quote shows even when the
 * original is not loaded); poll makes the message a poll whose question is the
 * text, card an event, checklist, random draw or countdown titled by the text.
 *
 * In a zero knowledge chat the server deletes a message once every member's
 * device has stored it (local-chat.ts). Changes to it are then messages of
 * their own, { v: 1, text: '', op } (see ChatOp); being ordinary encrypted
 * messages, their sender is as certain as a message's.
 *
 * Responses to polls and cards (votes, RSVPs, ticked items, random seeds) are
 * stored apart, one per member, encrypted in the epoch that is current when
 * responding (members removed since cannot read them) with
 *
 *   aad = "voxely/v1/chat-vote|<group>|<e>|<member>|<message id>"
 *
 * and plaintext { v: 1, ...fields } (a poll vote: { v: 1, options: [ids] }).
 * Emoji reactions to any message are kept the same way, with "chat-reaction"
 * in the AAD and { v: 1, emoji }.
 *
 * Disappearing messages carry their end in the clear (expiresAt): the server
 * deletes them, and every device its copy.
 *
 * Whose keys are used is checked against what this device knows of the member
 * (contacts.ts), before a key is wrapped for them and before anything is sent.
 *
 * Reminders for events and countdowns are the one plain thing: the server
 * must know when to push, so it learns that time (not the card's text).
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
import { acceptsMaker, accountKey, contactState, noteMember } from './contacts';
import { b64, unb64 } from './identity';
import { logger } from '@/lib/log';
import { cleanEmoji, type Reaction } from '@/lib/reactions';
import { cleanCard, cleanMentions, cleanOp, cleanPoll, cleanReply, mentionSpans, type CardResponse, type ChatCard, type ChatMention, type ChatNotice, type ChatOp, type ChatPoll, type ChatReply } from '@/lib/chat-message';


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
    /** null once deleted. */
    ciphertext: string | null;
    editedAt?: string;
    deletedAt?: string;
    pinnedAt?: string;
    /** Only on the server until every member's device has stored it. */
    held?: boolean;
    /** A change or a notice: nothing to read. */
    silent?: boolean;
    /** Disappears then. */
    expiresAt?: string;
}

export interface DecryptedChatMessage {
    id: string;
    seq: number;
    epoch: number;
    senderId: string;
    senderName: string;
    createdAt: string;
    /** null when it could not be decrypted (missing key, tampered) or was deleted. */
    text: string | null;
    reply?: ChatReply;
    poll?: ChatPoll;
    card?: ChatCard;
    mentions?: ChatMention[];
    editedAt?: string;
    pinnedAt?: string;
    deleted: boolean;
    held?: boolean;
    expiresAt?: string;
    /** Not a message to show but a change to one, or a notice. */
    op?: ChatOp;
}

/** What a new message carries besides its text. */
export interface ChatExtras {
    reply?: ChatReply;
    poll?: ChatPoll;
    card?: ChatCard;
    /** Members named with @ (they are notified, also with the group muted). */
    mentions?: ChatMention[];
}

/** A response to a poll or card as stored by the server (null ciphertext: taken back). */
export interface StoredChatResponse {
    messageId: string;
    userId: string;
    epoch: number;
    ciphertext: string | null;
    updatedAt: string;
    /** An emoji reaction, not a poll or card response. */
    reaction?: boolean;
}

export interface DecryptedChatResponse {
    messageId: string;
    userId: string;
    /** null: taken back, or unreadable. */
    response: CardResponse | null;
    /** Set (also to null) if this is an emoji reaction instead. */
    reaction?: Reaction | null;
}

/** How full a chat is on the server; ages: bytes per age in days, of what can be deleted. */
export interface ChatStorage {
    used: number;
    limit: number;
    ages: { days: number; bytes: number }[];
}

/** A reminder this member set for an event or countdown. */
export interface ChatReminder {
    messageId: string;
    kind: 'event' | 'countdown';
    at: string;
    sent: boolean;
}

export class ChatError extends Error {
    constructor(
        message: string,
        readonly code?: string,
    ) {
        super(message);
    }
}

/** The server's error code; "gone" for a message it does not have (any more). */
const codeOf = (r: { status: number; data: unknown }) => (r.data as { code?: string }).code ?? (r.status === 404 ? 'gone' : undefined);

const epochInfo = (group: string, epoch: number, from: string, to: string) => `voxely/v1/chat-epoch|${group}|${epoch}|${from}|${to}`;
// "chat-vote": named when polls were the only cards.
const responseAad = (group: string, epoch: number, member: string, message: string) => `voxely/v1/chat-vote|${group}|${epoch}|${member}|${message}`;
const reactionAad = (group: string, epoch: number, member: string, message: string) => `voxely/v1/chat-reaction|${group}|${epoch}|${member}|${message}`;
const messageAad = (group: string, epoch: number, sender: string, id: string, edited = false) =>
    `voxely/v1/chat-msg|${group}|${epoch}|${sender}|${id}${edited ? '|edit' : ''}`;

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
    /** Who made an epoch, with which account keys. */
    private makers = new Map<number, { id: string; key: string }>();
    epoch = 0;
    current = false;
    /** Some chat keys were not accepted: they came with keys that nobody checked. */
    refused = false;
    members: ChatMember[] = [];

    constructor(
        readonly groupId: string,
        readonly me: AccountKeys,
        /** 1:1 chat: the friend. Nobody else may be in it. */
        readonly friendId?: string,
    ) {}

    /** Loads the state and unwraps keys not seen before. */
    async refresh(): Promise<void> {
        const r = await api<ChatKeysResponse>(`/api/groups/${this.groupId}/chat/keys`);
        if (!r.ok) throw new ChatError(r.data.error || 'Could not load the chat keys', r.status === 404 ? 'not_member' : undefined);
        this.epoch = r.data.epoch;
        this.current = r.data.current;
        this.members = r.data.members ?? [];
        const me = this.me.userId;
        this.refused = false;
        for (const m of this.members) if (m.id !== me) noteMember(me, m.id, accountKey(m));
        for (const k of r.data.keys ?? []) {
            const maker = `${k.creatorEcdhPublic}.${k.creatorSignPublic}`;
            // Checked every time: it counts once the friend's keys were compared.
            if (k.creatorId !== me && !acceptsMaker(me, k.creatorId, maker)) {
                log.warn('unknown keys behind epoch', k.epoch);
                this.keys.delete(k.epoch);
                this.refused = true;
                continue;
            }
            if (this.keys.has(k.epoch)) continue;
            this.makers.set(k.epoch, { id: k.creatorId, key: maker });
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

    /** Throws if something would go to keys that are not the members'. */
    private checkMembers() {
        const others = this.members.filter(m => m.id !== this.me.userId);
        if (this.friendId && others.some(m => m.id !== this.friendId)) {
            throw new ChatError('Someone else is in this chat. Nothing was sent.', 'wrong_members');
        }
        if (others.some(m => contactState(this.me.userId, m.id, accountKey(m)) === 'mismatch')) {
            throw new ChatError(this.friendId
                ? 'The safety number changed. Check it in the chat settings before you write.'
                : 'The safety number of someone in this group changed. Check it in your chat with them before you write here.', 'key_changed');
        }
    }

    /** The current epoch was made by a member, with the keys they have now. */
    private madeByMember(): boolean {
        const maker = this.makers.get(this.epoch);
        if (!maker) return true; // made here
        const mine = maker.id === this.me.userId;
        const member = this.members.find(m => m.id === maker.id);
        return maker.key === (mine ? `${this.me.ecdhPublic}.${this.me.signPublic}` : member && accountKey(member));
    }

    /**
     * Starts the next epoch: a fresh key, wrapped for every member that has
     * account keys. Returns false when someone else was faster or the members
     * changed meanwhile (the caller refreshes and tries again).
     */
    async rotate(): Promise<boolean> {
        this.checkMembers();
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
        this.makers.delete(next);
        this.epoch = next;
        this.current = true;
        return true;
    }

    /** Makes sure there is a current epoch whose key this browser holds. */
    async ensureCurrent(): Promise<CryptoKey> {
        for (let attempt = 0; attempt < 4; attempt++) {
            this.checkMembers();
            if (this.current) {
                const key = await this.key(this.epoch);
                if (key && this.madeByMember()) return key;
                // A current epoch without a readable key: maybe the refresh below
                // brings one. If not, it was wrapped for account keys we no longer
                // have (password reset meanwhile): start the next epoch.
                if (attempt > 0) await this.rotate();
            } else if (await this.rotate()) {
                const key = await this.key(this.epoch);
                if (key) return key;
            }
            await this.refresh();
        }
        throw new ChatError('The chat key could not be set up. Please try again.');
    }

    async decrypt(m: StoredChatMessage): Promise<DecryptedChatMessage> {
        const base = {
            id: m.id,
            seq: m.seq,
            epoch: m.epoch,
            senderId: m.senderId,
            senderName: m.senderName || 'Deleted user',
            createdAt: m.createdAt,
            editedAt: m.editedAt,
            pinnedAt: m.pinnedAt,
            deleted: !!m.deletedAt,
            held: m.held,
            expiresAt: m.expiresAt,
        };
        if (m.deletedAt || !m.ciphertext) return { ...base, text: null };
        let key = await this.key(m.epoch);
        if (!key && m.epoch > this.epoch) {
            await this.refresh().catch(() => {});
            key = await this.key(m.epoch);
        }
        if (!key) return { ...base, text: null };
        try {
            const blob = unb64(m.ciphertext);
            const pt = await crypto.subtle.decrypt(
                { name: 'AES-GCM', iv: blob.slice(0, 12), additionalData: enc.encode(messageAad(this.groupId, m.epoch, m.senderId, m.id, !!m.editedAt)) },
                key,
                blob.slice(12),
            );
            const body = JSON.parse(dec.decode(pt)) as { v?: number; text?: unknown; reply?: unknown; poll?: unknown; card?: unknown; mentions?: unknown; op?: unknown };
            if (body.v !== 1 || typeof body.text !== 'string') return { ...base, text: null };
            if (body.op !== undefined) return { ...base, text: '', op: cleanOp(body.op) };
            return {
                ...base, text: body.text, reply: cleanReply(body.reply), poll: cleanPoll(body.poll), card: cleanCard(body.card),
                mentions: cleanMentions(body.mentions),
            };
        } catch {
            return { ...base, text: null };
        }
    }

    private async seal(key: CryptoKey, epoch: number, id: string, edited: boolean, text: string, extras: ChatExtras = {}): Promise<string> {
        const { reply, poll, card, mentions } = extras;
        return this.encrypt(key, messageAad(this.groupId, epoch, this.me.userId, id, edited), {
            v: 1, text, ...(reply ? { reply } : {}), ...(poll ? { poll } : {}), ...(card ? { card } : {}),
            ...(mentions?.length ? { mentions } : {}),
        });
    }

    private async encrypt(key: CryptoKey, aad: string, body: unknown): Promise<string> {
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(aad) }, key, enc.encode(JSON.stringify(body)));
        return b64(concat(iv, new Uint8Array(ct)));
    }

    /** Encrypts something for the current epoch and posts it; tries again when the key changed meanwhile. */
    private async post<T>(
        make: (key: CryptoKey, epoch: number, id: string) => Promise<string>,
        path: string,
        request: (m: { id: string; epoch: number; ciphertext: string }) => { method?: string; body: unknown },
        failed: string,
    ): Promise<T> {
        for (let attempt = 0; attempt < 3; attempt++) {
            const key = await this.ensureCurrent();
            const epoch = this.epoch;
            const id = crypto.randomUUID();
            const r = await api<T>(`/api/groups/${this.groupId}/chat/${path}`, request({ id, epoch, ciphertext: await make(key, epoch, id) }));
            if (r.ok) return r.data;
            const code = (r.data as { code?: string }).code;
            if (code !== 'epoch_stale') throw new ChatError(r.data.error || failed, code);
            await this.refresh(); // members changed: next round starts a new epoch
        }
        throw new ChatError(`${failed}. Please try again.`);
    }

    /** Encrypts and stores a message. */
    async send(text: string, extras: ChatExtras = {}): Promise<StoredChatMessage> {
        if (!text.trim() || text.length > MAX_TEXT) throw new ChatError('Message is empty or too long');
        const { message } = await this.post<{ message: StoredChatMessage }>(
            (key, epoch, id) => this.seal(key, epoch, id, false, text, extras),
            'messages',
            m => ({ body: { ...m, ...(extras.mentions?.length ? { mentions: extras.mentions.map(x => x.id) } : {}) } }),
            'Message could not be sent',
        );
        return message;
    }

    private sealOp(key: CryptoKey, epoch: number, id: string, op: ChatOp): Promise<string> {
        return this.encrypt(key, messageAad(this.groupId, epoch, this.me.userId, id), { v: 1, text: '', op });
    }

    /** Sends a change to a message that only the members' devices have. */
    async sendOp(op: ChatOp, expiresAt?: string): Promise<StoredChatMessage> {
        const { message } = await this.post<{ message: StoredChatMessage }>(
            (key, epoch, id) => this.sealOp(key, epoch, id, op),
            'messages',
            // It goes with the message it changes.
            m => ({ body: { ...m, silent: true, ...(expiresAt ? { expiresAt } : {}) } }),
            'Could not be saved',
        );
        return message;
    }

    /** Changes the chat for everyone in it, with a notice in it. */
    private async setting(op: ChatNotice, method: string, path: string, body: object, failed: string): Promise<StoredChatMessage> {
        const { message } = await this.post<{ message: StoredChatMessage }>(
            (key, epoch, id) => this.sealOp(key, epoch, id, op),
            path,
            notice => ({ method, body: { ...body, notice } }),
            failed,
        );
        return message;
    }

    setZeroKnowledge(on: boolean): Promise<StoredChatMessage> {
        return this.setting({ type: 'mode', on }, 'PUT', 'zero-knowledge', { on }, 'Zero knowledge could not be switched');
    }

    /** New messages disappear after so many seconds (0: they stay). */
    setExpiry(seconds: number): Promise<StoredChatMessage> {
        return this.setting({ type: 'expiry', seconds }, 'PUT', 'expiry', { seconds }, 'Could not be saved');
    }

    /** Deletes what the server stores from more than so many days ago. */
    purge(days: number): Promise<StoredChatMessage> {
        return this.setting({ type: 'purge', days }, 'POST', 'purge', { days }, 'Messages could not be deleted');
    }

    async storage(): Promise<ChatStorage> {
        const r = await api<ChatStorage>(`/api/groups/${this.groupId}/chat/storage`);
        if (!r.ok) throw new ChatError(r.data.error || 'Could not be loaded');
        return { used: r.data.used, limit: r.data.limit, ages: r.data.ages ?? [] };
    }

    /**
     * Replaces the text of an own message (the quote stays). Only in the
     * message's epoch while it is current: after a membership change the old
     * key is also held by members who have left.
     */
    async edit(m: DecryptedChatMessage, text: string): Promise<StoredChatMessage> {
        if (!text.trim() || text.length > MAX_TEXT) throw new ChatError('Message is empty or too long');
        if (m.senderId !== this.me.userId) throw new ChatError('You can only edit your own messages');
        this.checkMembers();
        const key = await this.key(m.epoch);
        if (!key || !this.current || m.epoch !== this.epoch || !this.madeByMember()) {
            throw new ChatError('The members changed, so this message can no longer be edited', 'epoch_stale');
        }
        // Mentions still in the new text stay (an edit notifies nobody).
        const mentions = m.mentions?.filter(x => mentionSpans(text, [x.name]).length > 0);
        const ciphertext = await this.seal(key, m.epoch, m.id, true, text, { reply: m.reply, poll: m.poll, card: m.card, mentions });
        const r = await api<{ message: StoredChatMessage }>(`/api/groups/${this.groupId}/chat/messages/${m.id}`, {
            method: 'PATCH',
            body: { ciphertext },
        });
        if (!r.ok) throw new ChatError(r.data.error || 'Message could not be edited', codeOf(r));
        return r.data.message;
    }

    /** The pinned messages this browser can read, most recently pinned first. */
    async pins(): Promise<DecryptedChatMessage[]> {
        const r = await api<{ pins: StoredChatMessage[] }>(`/api/groups/${this.groupId}/chat/pins`);
        if (!r.ok) throw new ChatError(r.data.error || 'Could not load pinned messages');
        return Promise.all((r.data.pins ?? []).map(m => this.decrypt(m)));
    }

    /** Pins or unpins a message for the whole group (any member may). */
    async pin(id: string, pinned: boolean): Promise<void> {
        const r = await api(`/api/groups/${this.groupId}/chat/messages/${id}/pin`, { method: pinned ? 'PUT' : 'DELETE' });
        if (!r.ok) throw new ChatError(r.data.error || (pinned ? 'Message could not be pinned' : 'Message could not be unpinned'), codeOf(r));
    }

    /** Responds to a poll or card (null: takes the response back); retries over a key change. */
    respond(messageId: string, data: Record<string, unknown> | null): Promise<StoredChatResponse> {
        return this.putResponse(messageId, 'response', responseAad, data);
    }

    /** Reacts to a message with an emoji (null: takes it back). */
    react(messageId: string, emoji: string | null): Promise<StoredChatResponse> {
        return this.putResponse(messageId, 'reaction', reactionAad, emoji ? { emoji } : null);
    }

    private async putResponse(messageId: string, kind: 'response' | 'reaction', aad: typeof responseAad, data: Record<string, unknown> | null): Promise<StoredChatResponse> {
        const path = `/api/groups/${this.groupId}/chat/messages/${messageId}/${kind}`;
        if (!data) {
            const r = await api<{ response: StoredChatResponse }>(path, { method: 'DELETE' });
            if (!r.ok) throw new ChatError(r.data.error || 'Could not be taken back', codeOf(r));
            return r.data.response;
        }
        for (let attempt = 0; attempt < 3; attempt++) {
            const key = await this.ensureCurrent();
            const epoch = this.epoch;
            const ciphertext = await this.encrypt(key, aad(this.groupId, epoch, this.me.userId, messageId), { ...data, v: 1 });
            const r = await api<{ response: StoredChatResponse }>(path, { method: 'PUT', body: { epoch, ciphertext } });
            if (r.ok) return r.data.response;
            const code = codeOf(r);
            if (code !== 'epoch_stale') throw new ChatError(r.data.error || 'Could not be saved', code);
            await this.refresh();
        }
        throw new ChatError('Could not be saved. Please try again.');
    }

    /** The readable responses to some polls and cards. */
    async responses(messageIds: string[]): Promise<DecryptedChatResponse[]> {
        const out: DecryptedChatResponse[] = [];
        for (let i = 0; i < messageIds.length; i += 100) {
            const chunk = messageIds.slice(i, i + 100);
            const r = await api<{ responses: StoredChatResponse[] }>(`/api/groups/${this.groupId}/chat/responses?ids=${chunk.join(',')}`);
            if (!r.ok) throw new ChatError(r.data.error || 'Could not load responses');
            out.push(...(await Promise.all((r.data.responses ?? []).map(v => this.decryptResponse(v)))));
        }
        return out;
    }

    async decryptResponse(v: StoredChatResponse): Promise<DecryptedChatResponse> {
        const base = { messageId: v.messageId, userId: v.userId, ...(v.reaction ? { reaction: null } : {}) };
        if (!v.ciphertext) return { ...base, response: null };
        let key = await this.key(v.epoch);
        if (!key && v.epoch > this.epoch) {
            await this.refresh().catch(() => {});
            key = await this.key(v.epoch);
        }
        if (!key) return { ...base, response: null };
        try {
            const blob = unb64(v.ciphertext);
            const pt = await crypto.subtle.decrypt(
                { name: 'AES-GCM', iv: blob.slice(0, 12), additionalData: enc.encode((v.reaction ? reactionAad : responseAad)(this.groupId, v.epoch, v.userId, v.messageId)) },
                key,
                blob.slice(12),
            );
            const body = JSON.parse(dec.decode(pt)) as Record<string, unknown>;
            if (!body || typeof body !== 'object' || body.v !== 1) return { ...base, response: null };
            const at = new Date(v.updatedAt).getTime();
            if (v.reaction) {
                const emoji = cleanEmoji(body.emoji);
                return { ...base, response: null, reaction: emoji ? { emoji, at } : null };
            }
            return { ...base, response: { data: body, at } };
        } catch {
            return { ...base, response: null };
        }
    }

    /** This member's reminders in the group. */
    async reminders(): Promise<ChatReminder[]> {
        const r = await api<{ reminders: ChatReminder[] }>(`/api/groups/${this.groupId}/chat/reminders`);
        if (!r.ok) throw new ChatError(r.data.error || 'Could not load reminders');
        return r.data.reminders ?? [];
    }

    /** Sets (or with null cancels) a reminder for an event or countdown. */
    async remind(messageId: string, kind: 'event' | 'countdown', at: Date | null): Promise<void> {
        const path = `/api/groups/${this.groupId}/chat/messages/${messageId}/reminder`;
        const r = at ? await api(path, { method: 'PUT', body: { kind, at: at.toISOString() } }) : await api(path, { method: 'DELETE' });
        if (!r.ok) throw new ChatError(codeOf(r) === 'held' ? 'Reminders are not available with zero knowledge' : r.data.error || 'Reminder could not be saved', codeOf(r));
    }

    /** Deletes an own message for everyone. */
    async remove(id: string): Promise<StoredChatMessage> {
        const r = await api<{ message: StoredChatMessage }>(`/api/groups/${this.groupId}/chat/messages/${id}`, { method: 'DELETE' });
        if (!r.ok) throw new ChatError(r.data.error || 'Message could not be deleted', codeOf(r));
        return r.data.message;
    }
}

/** Opens the chat keys of a group for the signed-in account (null: keys missing on this device). */
export async function openGroupChat(groupId: string, userId: string, friendId?: string): Promise<GroupChatKeys | null> {
    const me = await getAccountKeys(userId);
    if (!me) return null;
    const chat = new GroupChatKeys(groupId, me, friendId);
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
