/**
 * In-memory stand-in for the Voxely API, installed as globalThis.fetch. It
 * behaves like the real server where the encryption depends on it (sessions,
 * epochs, stale keys) and keeps everything it received, so tests can check
 * what a server would see – and tamper with it like a hostile one could.
 */
interface User {
    id: string;
    name: string;
    password: string; // what the browser sent: the login key, or a legacy plain password
    legacy: boolean;
    kdf?: unknown;
    keyBackup?: string;
    ecdhPublic?: string;
    signPublic?: string;
}

export interface EpochKey {
    epoch: number;
    userId: string;
    wrapped: string;
    signature: string;
    creatorId: string;
}

export interface Message {
    id: string;
    seq: number;
    epoch: number;
    senderId: string;
    senderName: string;
    createdAt: string;
    ciphertext: string | null;
    editedAt?: string;
    deletedAt?: string;
    pinnedAt?: string;
    held?: boolean;
    silent?: boolean;
    expiresAt?: string;
}

export interface StoredResponse {
    messageId: string;
    userId: string;
    epoch: number;
    ciphertext: string | null;
    updatedAt: string;
    reaction?: boolean;
}

interface Group {
    members: Set<string>;
    epoch: number;
    current: boolean;
    keys: EpochKey[];
    messages: Message[];
    responses: StoredResponse[];
    /** Zero knowledge (see internal/store/heldchat.go). */
    zk: boolean;
    round: number;
    stored: Map<string, number>;
    seq: number;
    /** Seconds after which new messages disappear (0: never). */
    expiry: number;
}

const json = (status: number, body: unknown) =>
    new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export class FakeServer {
    users = new Map<string, User>();
    groups = new Map<string, Group>();
    /** Every request body, as sent. */
    received: { method: string; path: string; body: string }[] = [];
    /** The signed-in account (the session cookie). */
    session: string | null = null;

    constructor() {
        globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
            const url = new URL(String(input), 'http://voxely.test');
            const method = init.method ?? 'GET';
            const body = typeof init.body === 'string' ? init.body : '';
            this.received.push({ method, path: url.pathname, body });
            return this.handle(method, url, body ? JSON.parse(body) : {});
        }) as typeof fetch;
    }

    /** Everything the server received, as one string (to look for leaks). */
    seen(): string {
        return this.received.map(r => r.body).join('\n');
    }

    user(name: string): User {
        const u = [...this.users.values()].find(x => x.name === name);
        if (!u) throw new Error('no user ' + name);
        return u;
    }

    addLegacyUser(name: string, password: string): User {
        const u: User = { id: crypto.randomUUID(), name, password, legacy: true };
        this.users.set(u.id, u);
        return u;
    }

    addUser(u: { id: string; name: string; ecdhPublic: string; signPublic: string }) {
        this.users.set(u.id, { ...u, password: '', legacy: false });
    }

    createGroup(id: string, members: string[]) {
        this.groups.set(id, { members: new Set(members), epoch: 0, current: false, keys: [], messages: [], responses: [], zk: false, round: 0, stored: new Map(), seq: 0, expiry: 0 });
    }

    setMembers(group: string, members: string[]) {
        const g = this.groups.get(group)!;
        g.members = new Set(members);
        g.current = false; // like the server: the next message needs a new epoch
    }

    private handle(method: string, url: URL, b: Record<string, any>): globalThis.Response {
        const p = url.pathname;
        if (p === '/api/client-errors') return json(204, null);
        if (p === '/api/auth/prelogin') {
            const u = [...this.users.values()].find(x => x.name === b.name);
            if (!u) return json(200, { legacy: false, kdf: { salt: btoa('unknown-user-salt'), memory: 65536, time: 3, threads: 1 } });
            return json(200, u.legacy ? { legacy: true } : { legacy: false, kdf: u.kdf });
        }
        if (p === '/api/auth/register') {
            const c = b.credentials;
            const u: User = {
                id: crypto.randomUUID(), name: b.name, password: b.password, legacy: false,
                kdf: c.kdf, keyBackup: c.keyBackup, ecdhPublic: c.ecdhPublic, signPublic: c.signPublic,
            };
            this.users.set(u.id, u);
            this.session = u.id;
            return json(201, { user: { id: u.id, name: u.name, avatarColor: '#fff' } });
        }
        if (p === '/api/auth/reset') {
            // The token is the user's name here.
            const u = this.user(b.token);
            const c = b.credentials;
            Object.assign(u, { legacy: false, password: b.password, kdf: c.kdf, keyBackup: c.keyBackup, ecdhPublic: c.ecdhPublic, signPublic: c.signPublic });
            this.session = u.id;
            return json(200, { user: { id: u.id, name: u.name, avatarColor: '#fff' } });
        }
        if (p === '/api/auth/login') {
            const u = [...this.users.values()].find(x => x.name === b.name);
            if (!u || u.password !== b.password) return json(401, { error: 'Invalid name or password' });
            this.session = u.id;
            const user = { id: u.id, name: u.name, avatarColor: '#fff' };
            if (u.legacy && b.upgrade) {
                Object.assign(u, { legacy: false, password: b.upgrade.loginKey, kdf: b.upgrade.kdf, keyBackup: b.upgrade.keyBackup, ecdhPublic: b.upgrade.ecdhPublic, signPublic: b.upgrade.signPublic });
                return json(200, { user, upgraded: true });
            }
            return json(200, { user, keyBackup: u.keyBackup });
        }
        const me = this.session ? this.users.get(this.session) : undefined;
        if (!me) return json(401, { error: 'Not signed in' });
        if (p === '/api/auth/key-backup') {
            if (b.password !== me.password) return json(401, { error: 'Wrong password' });
            return json(200, { keyBackup: me.keyBackup ?? null });
        }
        if (p === '/api/auth/me' && method === 'PATCH') {
            if (b.currentPassword !== me.password) return json(401, { error: 'Current password is incorrect' });
            const c = b.credentials;
            Object.assign(me, { legacy: false, password: b.newPassword, kdf: c.kdf, keyBackup: c.keyBackup });
            if (c.ecdhPublic) Object.assign(me, { ecdhPublic: c.ecdhPublic, signPublic: c.signPublic });
            return json(200, { user: { id: me.id, name: me.name } });
        }
        const m = p.match(/^\/api\/groups\/([^/]+)\/chat\/(.*)$/);
        const g = m && this.groups.get(m[1]);
        if (!m || !g || !g.members.has(me.id)) return json(404, { error: 'Not found' });
        const rest = m[2];
        if (rest === 'keys') {
            const creator = (id: string) => this.users.get(id)!;
            return json(200, {
                epoch: g.epoch,
                current: g.current,
                keys: g.keys.filter(k => k.userId === me.id).map(k => ({
                    epoch: k.epoch, wrapped: k.wrapped, signature: k.signature, creatorId: k.creatorId,
                    creatorEcdhPublic: creator(k.creatorId).ecdhPublic, creatorSignPublic: creator(k.creatorId).signPublic,
                })),
                members: [...g.members].map(id => ({ id, ecdhPublic: this.users.get(id)?.ecdhPublic ?? null, signPublic: this.users.get(id)?.signPublic ?? null })),
            });
        }
        if (rest === 'epochs') {
            if (b.epoch !== g.epoch + 1) return json(409, { error: 'taken', code: 'epoch_taken' });
            const withKeys = [...g.members].filter(id => this.users.get(id)?.ecdhPublic);
            const got = (b.keys as { userId: string }[]).map(k => k.userId);
            if (got.length !== withKeys.length || !withKeys.every(id => got.includes(id))) return json(409, { error: 'changed', code: 'members_changed' });
            for (const k of b.keys) g.keys.push({ epoch: b.epoch, userId: k.userId, wrapped: k.wrapped, signature: k.signature, creatorId: me.id });
            g.epoch = b.epoch;
            g.current = true;
            return json(201, {});
        }
        if (rest === 'messages' && method === 'POST') {
            if (!g.current || b.epoch !== g.epoch) return json(409, { error: 'stale', code: 'epoch_stale' });
            const held = g.zk || !!b.silent;
            const expiresAt = b.expiresAt ?? (g.expiry && !b.silent ? new Date(Date.now() + g.expiry * 1000).toISOString() : undefined);
            const msg: Message = {
                id: b.id, seq: ++g.seq, epoch: b.epoch, senderId: me.id, senderName: me.name, createdAt: new Date().toISOString(), ciphertext: b.ciphertext,
                ...(held ? { held } : {}), ...(b.silent ? { silent: true } : {}), ...(expiresAt ? { expiresAt } : {}),
            };
            g.messages.push(msg);
            return json(201, { message: msg });
        }
        const readable = (x: Message) => g.keys.some(k => k.epoch === x.epoch && k.userId === me.id);
        if (rest === 'messages') {
            const before = Number(url.searchParams.get('before') ?? 0) || Infinity;
            const limit = Number(url.searchParams.get('limit') ?? 50);
            const page = g.messages.filter(x => x.seq < before && readable(x)).slice(-limit);
            return json(200, { messages: page, hasMore: page.length === limit });
        }
        if (rest === 'pins') return json(200, { pins: g.messages.filter(x => x.pinnedAt && x.ciphertext && readable(x)) });
        if (rest === 'expiry' || rest === 'purge') {
            if (!g.current || b.notice.epoch !== g.epoch) return json(409, { error: 'stale', code: 'epoch_stale' });
            if (rest === 'expiry') g.expiry = b.seconds;
            else g.messages = g.messages.filter(x => x.held || Date.parse(x.createdAt) > Date.now() - b.days * 86_400_000);
            const msg: Message = { id: b.notice.id, seq: ++g.seq, epoch: b.notice.epoch, senderId: me.id, senderName: me.name, createdAt: new Date().toISOString(), ciphertext: b.notice.ciphertext, held: true, silent: true };
            g.messages.push(msg);
            return json(200, { message: msg });
        }
        if (rest === 'zero-knowledge') {
            if (!g.current || b.notice.epoch !== g.epoch) return json(409, { error: 'stale', code: 'epoch_stale' });
            if (g.zk === b.on) return json(409, { error: 'unchanged', code: 'unchanged' });
            g.zk = b.on;
            if (b.on) {
                g.round++;
                g.stored = new Map();
                g.messages.forEach(x => (x.held = true));
            }
            const msg: Message = { id: b.notice.id, seq: ++g.seq, epoch: b.notice.epoch, senderId: me.id, senderName: me.name, createdAt: new Date().toISOString(), ciphertext: b.notice.ciphertext, held: true, silent: true };
            g.messages.push(msg);
            return json(200, { message: msg });
        }
        if (rest === 'held') {
            const after = Number(url.searchParams.get('after') ?? 0);
            const page = g.messages.filter(x => x.held && x.seq > after && readable(x)).slice(0, 100);
            return json(200, { messages: page, responses: g.responses.filter(r => page.some(x => x.id === r.messageId)), hasMore: page.length === 100, round: g.round });
        }
        if (rest === 'stored') {
            if (b.round !== g.round) return json(204, null);
            g.stored.set(me.id, Math.max(g.stored.get(me.id) ?? 0, Math.min(b.seq, g.seq)));
            g.messages = g.messages.filter(x => !x.held || g.keys.some(k => k.epoch === x.epoch && g.members.has(k.userId) && (g.stored.get(k.userId) ?? 0) < x.seq));
            return json(204, null);
        }
        const edit = rest.match(/^messages\/([^/]+)$/);
        if (edit && method === 'PATCH') {
            const msg = g.messages.find(x => x.id === edit[1] && x.senderId === me.id);
            if (!msg) return json(404, { error: 'Not found' });
            if (msg.held) return json(409, { error: 'held', code: 'held' });
            Object.assign(msg, { ciphertext: b.ciphertext, editedAt: new Date().toISOString() });
            return json(200, { message: msg });
        }
        if (edit && method === 'DELETE') {
            const msg = g.messages.find(x => x.id === edit[1] && x.senderId === me.id);
            if (!msg) return json(404, { error: 'Not found' });
            Object.assign(msg, { ciphertext: null, deletedAt: new Date().toISOString() });
            return json(200, { message: msg });
        }
        const resp = rest.match(/^messages\/([^/]+)\/(response|reaction)$/);
        if (resp && method === 'PUT') {
            if (!g.current || b.epoch !== g.epoch) return json(409, { error: 'stale', code: 'epoch_stale' });
            const reaction = resp[2] === 'reaction';
            g.responses = g.responses.filter(r => !(r.messageId === resp[1] && r.userId === me.id && !!r.reaction === reaction));
            const r: StoredResponse = { messageId: resp[1], userId: me.id, epoch: b.epoch, ciphertext: b.ciphertext, updatedAt: new Date().toISOString(), ...(reaction ? { reaction } : {}) };
            g.responses.push(r);
            return json(200, { response: r });
        }
        if (rest === 'responses') {
            const ids = (url.searchParams.get('ids') ?? '').split(',');
            return json(200, { responses: g.responses.filter(r => ids.includes(r.messageId)) });
        }
        return json(404, { error: 'Not found: ' + method + ' ' + p });
    }
}
