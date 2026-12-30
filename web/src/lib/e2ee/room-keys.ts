/**
 * Group key agreement for one room (E2EE v2).
 *
 * - Every member has an ECDH P-256 identity key (see identity.ts); public keys
 *   are announced through the realtime hub with `room:join`.
 * - The *leader* (the member who joined first) generates a random 256-bit room
 *   key and sends it to every member individually, wrapped with
 *   ECDH(leader, member) → HKDF-SHA256 → AES-256-GCM.
 * - When anybody leaves, the (possibly new) leader rotates the key, so a
 *   departed member cannot decrypt anything that follows.
 * - Keys carry a generation number that only ever increases per sender, and
 *   are accepted only from the current leader. A malicious member or relay
 *   therefore cannot inject its own key or replay an older (compromised) one.
 * - The server only relays opaque ciphertext; it never sees a room key.
 *
 * The room key feeds both LiveKit's frame encryption (audio/video/screen) and
 * our own AES-GCM layer for chat and file-transfer payloads.
 */
import { BaseKeyProvider, createKeyMaterialFromBuffer } from 'livekit-client';
import { b64, importPublicKey, unb64, type Identity } from './identity';
import { logger } from '@/lib/log';

const log = logger('e2ee');

const enc = new TextEncoder();
export const KEYRING_SIZE = 16;
const REQUEST_INTERVAL_MS = 4000;

export interface MemberInfo {
    connId: string;
    userId: string;
    name: string;
    publicKey: string;
    joinedAt: number;
    /** No account, here for this call only. */
    guest?: boolean;
}

interface Member extends MemberInfo {
    key: Promise<CryptoKey>;
}

export interface KeyState {
    ready: boolean;
    keyIndex: number;
    selfConnId: string | null;
    selfPublicKey: string | null;
    members: MemberInfo[];
    error: string | null;
}

/** LiveKit key provider fed by the RoomKeyManager (shared key, no ratcheting). */
export class RoomKeyProvider extends BaseKeyProvider {
    constructor() {
        super({ sharedKey: true, ratchetWindowSize: 0, failureTolerance: -1, keyringSize: KEYRING_SIZE });
    }
    async setRoomKey(raw: Uint8Array<ArrayBuffer>, index: number) {
        const material = await createKeyMaterialFromBuffer(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
        this.onSetEncryptionKey(material, undefined, index);
    }
}

type Send = (event: string, data: unknown) => void;

export class RoomKeyManager {
    readonly provider = new RoomKeyProvider();
    private members = new Map<string, Member>();
    private self: MemberInfo | null = null;
    /** gen = key generation (monotonic); its keyring slot is gen % KEYRING_SIZE. */
    private current: { gen: number; raw: Uint8Array<ArrayBuffer> } | null = null;
    private lastGenFrom = new Map<string, number>();
    private dataKeys = new Map<number, Promise<CryptoKey>>();
    private listeners = new Set<() => void>();
    private requestTimer: ReturnType<typeof setInterval> | null = null;
    private snapshot: KeyState = { ready: false, keyIndex: -1, selfConnId: null, selfPublicKey: null, members: [], error: null };
    private disposed = false;
    private readyWaiters: (() => void)[] = [];
    private queue: Promise<void> = Promise.resolve();

    constructor(
        readonly roomId: string,
        private identity: Identity,
        private send: Send,
    ) {}

    // ── public state (useSyncExternalStore-compatible) ──────────────────────

    subscribe = (fn: () => void) => {
        this.listeners.add(fn);
        return () => this.listeners.delete(fn);
    };

    getSnapshot = () => this.snapshot;

    private publish(patch: Partial<KeyState> = {}) {
        this.snapshot = {
            ...this.snapshot,
            ready: this.current !== null,
            keyIndex: this.current?.gen ?? -1,
            selfConnId: this.self?.connId ?? null,
            selfPublicKey: this.identity.publicKeyB64,
            members: [...this.members.values()].map(({ key: _k, ...m }) => m),
            ...patch,
        };
        this.listeners.forEach(l => l());
    }

    /** Resolves once a room key is available. */
    whenReady(): Promise<void> {
        if (this.current) return Promise.resolve();
        return new Promise(r => this.readyWaiters.push(r));
    }

    // ── realtime event handlers (serialised) ────────────────────────────────

    private serial(fn: () => Promise<void> | void) {
        this.queue = this.queue.then(fn).catch(err => log.error('key task failed', err));
        return this.queue;
    }

    handleJoined(self: MemberInfo, members: MemberInfo[]) {
        return this.serial(async () => {
            this.self = self;
            this.members.clear();
            this.lastGenFrom.clear();
            this.current = null;
            for (const m of members) this.addMember(m);
            if (this.isLeader()) {
                await this.rotate();
            } else {
                this.startRequesting();
            }
            this.publish();
        });
    }

    handleMemberJoined(m: MemberInfo) {
        return this.serial(async () => {
            if (!this.self || m.connId === this.self.connId) return;
            this.addMember(m);
            if (this.isLeader() && this.current) await this.sendKeyTo(m.connId);
            this.publish();
        });
    }

    handleMemberLeft(connId: string) {
        return this.serial(async () => {
            if (!this.members.delete(connId)) return;
            this.lastGenFrom.delete(connId);
            if (this.isLeader()) await this.rotate();
            else if (!this.current) this.startRequesting();
            this.publish();
        });
    }

    handleKeyRequested(from: string) {
        return this.serial(async () => {
            if (this.isLeader() && this.current && this.members.has(from)) await this.sendKeyTo(from);
        });
    }

    handleKey(from: string, gen: number, payload: string) {
        return this.serial(async () => {
            const sender = this.members.get(from);
            if (!sender || !this.self) return;
            // Only the current leader distributes keys, and never an older one.
            if (this.isLeader() || this.leaderConnId() !== from) return;
            if (!Number.isSafeInteger(gen) || gen < 0 || gen <= (this.lastGenFrom.get(from) ?? -1)) return;
            const raw = await this.unwrap(sender, gen, payload).catch(() => null);
            if (!raw) {
                log.warn('could not unwrap key from', sender.name);
                return;
            }
            this.lastGenFrom.set(from, gen);
            await this.install(gen, raw);
        });
    }

    /**
     * After decryption errors: the leader hands out a fresh key to everyone,
     * the others ask the leader for the current one (a newer key replaces a
     * stale one; the same key is ignored).
     */
    resync() {
        return this.serial(async () => {
            if (this.disposed || !this.self) return;
            if (this.isLeader()) {
                await this.rotate();
                this.publish();
            } else {
                this.send('e2ee:request-key', {});
            }
        });
    }

    // ── payload encryption (chat / files) ───────────────────────────────────

    /** Format: [version=1][keyIndex][iv(12)][AES-GCM ciphertext+tag] */
    async encrypt(plain: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
        await this.whenReady();
        const index = this.current!.gen % KEYRING_SIZE;
        const key = await this.dataKey(index);
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const ct = new Uint8Array(
            await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(this.roomId) }, key, plain as Uint8Array<ArrayBuffer>),
        );
        const out = new Uint8Array(2 + 12 + ct.length);
        out[0] = 1;
        out[1] = index;
        out.set(iv, 2);
        out.set(ct, 14);
        return out;
    }

    async decrypt(data: Uint8Array): Promise<Uint8Array | null> {
        if (data.length < 2 + 12 + 16 || data[0] !== 1) return null;
        const keyP = this.dataKeys.get(data[1]);
        if (!keyP) return null;
        try {
            const key = await keyP;
            const pt = await crypto.subtle.decrypt(
                { name: 'AES-GCM', iv: data.slice(2, 14), additionalData: enc.encode(this.roomId) },
                key,
                data.slice(14),
            );
            return new Uint8Array(pt);
        } catch {
            return null;
        }
    }

    dispose() {
        this.disposed = true;
        if (this.requestTimer) clearInterval(this.requestTimer);
        this.requestTimer = null;
        this.listeners.clear();
        this.members.clear();
        this.current = null;
        this.dataKeys.clear();
    }

    // ── internals ───────────────────────────────────────────────────────────

    private addMember(m: MemberInfo) {
        if (!m || typeof m.connId !== 'string' || typeof m.publicKey !== 'string') return;
        const key = importPublicKey(m.publicKey);
        key.catch(() => undefined);
        this.members.set(m.connId, { ...m, key });
    }

    /** The member who joined first leads key distribution (ties: lowest connId). */
    private leaderConnId(): string | null {
        if (!this.self) return null;
        let best: MemberInfo = this.self;
        for (const m of this.members.values()) {
            if (m.joinedAt < best.joinedAt || (m.joinedAt === best.joinedAt && m.connId < best.connId)) best = m;
        }
        return best.connId;
    }

    private isLeader(): boolean {
        return !!this.self && this.leaderConnId() === this.self.connId;
    }

    private startRequesting() {
        if (this.requestTimer || this.current) return;
        this.requestTimer = setInterval(() => {
            if (this.disposed || this.current) {
                if (this.requestTimer) clearInterval(this.requestTimer);
                this.requestTimer = null;
                return;
            }
            // Leadership may have passed to us while waiting.
            if (this.isLeader()) {
                void this.serial(() => this.rotate().then(() => this.publish()));
                return;
            }
            this.send('e2ee:request-key', {});
        }, REQUEST_INTERVAL_MS);
    }

    private async rotate() {
        const gen = this.current ? this.current.gen + 1 : 0;
        const raw = crypto.getRandomValues(new Uint8Array(32));
        await this.install(gen, raw);
        await Promise.all([...this.members.keys()].map(id => this.sendKeyTo(id)));
    }

    private async install(gen: number, raw: Uint8Array<ArrayBuffer>) {
        if (this.disposed) return;
        if (this.current && this.current.gen === gen && equal(this.current.raw, raw)) return;
        const slot = gen % KEYRING_SIZE;
        this.current = { gen, raw };
        this.dataKeys.set(slot, deriveDataKey(raw, this.roomId));
        await this.provider.setRoomKey(raw, slot);
        if (this.requestTimer) clearInterval(this.requestTimer);
        this.requestTimer = null;
        const waiters = this.readyWaiters;
        this.readyWaiters = [];
        waiters.forEach(w => w());
        this.publish();
    }

    private async wrapKey(peer: Member, from: string, to: string, index: number): Promise<CryptoKey> {
        const bits = await crypto.subtle.deriveBits({ name: 'ECDH', public: await peer.key }, this.identity.privateKey, 256);
        const ikm = await crypto.subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey']);
        return crypto.subtle.deriveKey(
            { name: 'HKDF', hash: 'SHA-256', salt: enc.encode(this.roomId), info: enc.encode(`voxely/v1/keywrap|${from}|${to}|${index}`) },
            ikm,
            { name: 'AES-GCM', length: 256 },
            false,
            ['encrypt', 'decrypt'],
        );
    }

    private async sendKeyTo(connId: string) {
        const peer = this.members.get(connId);
        if (!peer || !this.current || !this.self) return;
        const { gen: index, raw } = this.current;
        try {
            const k = await this.wrapKey(peer, this.self.connId, connId, index);
            const iv = crypto.getRandomValues(new Uint8Array(12));
            const ct = new Uint8Array(
                await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(`${this.roomId}|${index}`) }, k, raw),
            );
            const blob = new Uint8Array(12 + ct.length);
            blob.set(iv);
            blob.set(ct, 12);
            this.send('e2ee:key', { to: connId, keyIndex: index, payload: b64(blob) });
        } catch (err) {
            log.warn('failed to wrap key for', peer.name, err);
        }
    }

    private async unwrap(sender: Member, index: number, payload: string): Promise<Uint8Array<ArrayBuffer>> {
        const blob = unb64(payload);
        if (blob.length !== 12 + 32 + 16) throw new Error('bad key payload');
        const k = await this.wrapKey(sender, sender.connId, this.self!.connId, index);
        const raw = await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv: blob.slice(0, 12), additionalData: enc.encode(`${this.roomId}|${index}`) },
            k,
            blob.slice(12),
        );
        return new Uint8Array(raw);
    }

    private async dataKey(index: number): Promise<CryptoKey> {
        let k = this.dataKeys.get(index);
        if (!k) throw new Error('no key');
        return k;
    }
}

async function deriveDataKey(raw: Uint8Array<ArrayBuffer>, roomId: string): Promise<CryptoKey> {
    const ikm = await crypto.subtle.importKey('raw', raw, 'HKDF', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
        { name: 'HKDF', hash: 'SHA-256', salt: enc.encode(roomId), info: enc.encode('voxely/v1/data') },
        ikm,
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt', 'decrypt'],
    );
}

function equal(a: Uint8Array, b: Uint8Array) {
    if (a.length !== b.length) return false;
    let d = 0;
    for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
    return d === 0;
}
