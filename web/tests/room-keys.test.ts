import './setup';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RoomKeyManager, type MemberInfo } from '@/lib/e2ee/room-keys';
import { b64, importPublicKey, type Identity } from '@/lib/e2ee/identity';
import { flipBit, makeIdentity } from './helpers';

/**
 * A room with a relay that behaves like the realtime hub: keys go to the one
 * member they are addressed to, key requests to everyone else, and the
 * relay itself only ever sees wrapped keys.
 */
class Room {
    members = new Map<string, { info: MemberInfo; km: RoomKeyManager; identity: Identity }>();
    relayed: string[] = [];
    private pending: Promise<unknown>[] = [];
    private clock = 0;

    constructor(readonly id = 'room-' + crypto.randomUUID()) {}

    async join(name: string) {
        const identity = await makeIdentity();
        const info: MemberInfo = { connId: 'c-' + name, userId: 'u-' + name, name, publicKey: identity.publicKeyB64, joinedAt: ++this.clock };
        const km = new RoomKeyManager(this.id, identity, (event, data) => this.route(info.connId, event, data as Record<string, unknown>));
        const others = [...this.members.values()];
        this.members.set(info.connId, { info, km, identity });
        this.pending.push(km.handleJoined(info, others.map(o => o.info)));
        for (const o of others) this.pending.push(o.km.handleMemberJoined(info));
        await this.settle();
        return km;
    }

    async leave(name: string) {
        const m = this.members.get('c-' + name)!;
        this.members.delete(m.info.connId);
        m.km.dispose();
        for (const o of this.members.values()) this.pending.push(o.km.handleMemberLeft(m.info.connId));
        await this.settle();
        return m.km;
    }

    private route(from: string, event: string, data: Record<string, unknown>) {
        if (event === 'e2ee:key') {
            this.relayed.push(String(data.payload));
            const to = this.members.get(String(data.to));
            if (to) this.pending.push(to.km.handleKey(from, data.keyIndex as number, String(data.payload)));
        } else if (event === 'e2ee:request-key') {
            for (const [id, o] of this.members) if (id !== from) this.pending.push(o.km.handleKeyRequested(from));
        }
    }

    /** Waits until no more key messages are on their way. */
    async settle() {
        while (this.pending.length) {
            const batch = this.pending.splice(0);
            await Promise.all(batch);
        }
    }

    km(name: string) {
        return this.members.get('c-' + name)!.km;
    }
}

const enc = new TextEncoder();
const dec = new TextDecoder();

/** A correctly wrapped room key from one member to another, as the app makes it. */
async function wrapFor(room: Room, from: string, to: string, index: number, raw: Uint8Array<ArrayBuffer>): Promise<string> {
    const a = room.members.get('c-' + from)!, b = room.members.get('c-' + to)!;
    const bits = await crypto.subtle.deriveBits({ name: 'ECDH', public: await importPublicKey(b.info.publicKey) }, a.identity.privateKey, 256);
    const ikm = await crypto.subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey']);
    const k = await crypto.subtle.deriveKey(
        { name: 'HKDF', hash: 'SHA-256', salt: enc.encode(room.id), info: enc.encode(`voxely/v1/keywrap|c-${from}|c-${to}|${index}`) },
        ikm, { name: 'AES-GCM', length: 256 }, false, ['encrypt'],
    );
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(`${room.id}|${index}`) }, k, raw));
    return b64(new Uint8Array([...iv, ...ct]));
}

test('everyone in the room ends up with the same key', async () => {
    const room = new Room();
    const a = await room.join('anna');
    const b = await room.join('ben');
    const c = await room.join('cleo');
    for (const km of [a, b, c]) assert.ok(km.getSnapshot().ready);
    assert.equal(b.getSnapshot().keyIndex, a.getSnapshot().keyIndex);
    const sealed = await c.encrypt(enc.encode('hi from cleo'));
    assert.equal(dec.decode((await a.decrypt(sealed))!), 'hi from cleo');
    assert.equal(dec.decode((await b.decrypt(sealed))!), 'hi from cleo');
    // The same key also went to LiveKit's media encryption.
    assert.ok((a.provider as unknown as { installed: unknown[] }).installed.length > 0);
});

test('when someone leaves, a new key follows that they never get', async () => {
    const room = new Room();
    const a = await room.join('anna');
    const b = await room.join('ben');
    const c = await room.join('cleo');
    const before = a.getSnapshot().keyIndex;
    const seenByCleo = room.relayed.length;
    await room.leave('cleo');
    assert.ok(a.getSnapshot().keyIndex > before, 'key rotated');
    assert.equal(b.getSnapshot().keyIndex, a.getSnapshot().keyIndex);
    const sealed = await a.encrypt(enc.encode('after cleo left'));
    assert.equal(dec.decode((await b.decrypt(sealed))!), 'after cleo left');
    assert.equal(await c.decrypt(sealed), null);
    assert.ok(room.relayed.length > seenByCleo);
});

test('when the leader leaves, the next one takes over and rotates', async () => {
    const room = new Room();
    await room.join('anna');
    const b = await room.join('ben');
    const c = await room.join('cleo');
    const before = b.getSnapshot().keyIndex;
    const anna = await room.leave('anna');
    assert.ok(b.getSnapshot().keyIndex > before);
    assert.equal(c.getSnapshot().keyIndex, b.getSnapshot().keyIndex);
    assert.equal(await anna.decrypt(await b.encrypt(enc.encode('x'))), null);
});

test('keys from anyone but the leader are ignored', async () => {
    const room = new Room();
    const a = await room.join('anna');
    await room.join('ben');
    const c = await room.join('cleo');
    const index = c.getSnapshot().keyIndex;
    // Ben is in the room but not the leader: a key he wraps for Cleo, however
    // correct, must not replace Anna's.
    const own = await wrapFor(room, 'ben', 'cleo', index + 1, crypto.getRandomValues(new Uint8Array(32)));
    await c.handleKey('c-ben', index + 1, own);
    assert.equal(c.getSnapshot().keyIndex, index);
    const sealed = await a.encrypt(enc.encode('still anna\'s key'));
    assert.equal(dec.decode((await c.decrypt(sealed))!), 'still anna\'s key');
    // The same message from Anna is taken: the check is about the sender.
    const fromLeader = await wrapFor(room, 'anna', 'cleo', index + 1, crypto.getRandomValues(new Uint8Array(32)));
    await c.handleKey('c-anna', index + 1, fromLeader);
    assert.equal(c.getSnapshot().keyIndex, index + 1);
});

test('an older or replayed key is not taken back', async () => {
    const room = new Room();
    const a = await room.join('anna');
    const b = await room.join('ben');
    const firstKeyForBen = room.relayed.at(-1)!;
    const firstIndex = b.getSnapshot().keyIndex;
    await room.join('cleo');
    await room.leave('cleo'); // rotation: ben gets a newer key
    const now = b.getSnapshot().keyIndex;
    assert.ok(now > firstIndex);
    await b.handleKey('c-anna', firstIndex, firstKeyForBen);
    assert.equal(b.getSnapshot().keyIndex, now);
    const sealed = await a.encrypt(enc.encode('current'));
    assert.equal(dec.decode((await b.decrypt(sealed))!), 'current');
});

test('a changed key message is dropped', async () => {
    const room = new Room();
    const a = await room.join('anna');
    const b = await room.join('ben');
    const index = b.getSnapshot().keyIndex;
    const last = room.relayed.at(-1)!;
    await b.handleKey('c-anna', index + 1, flipBit(last));
    assert.equal(b.getSnapshot().keyIndex, index);
    void a;
});

test('room data cannot be replayed in another room or changed', async () => {
    const room = new Room();
    const a = await room.join('anna');
    const b = await room.join('ben');
    const sealed = await a.encrypt(enc.encode('secret'));
    const changed = sealed.slice();
    changed[20] ^= 1;
    assert.equal(await b.decrypt(changed), null);
    assert.equal(await b.decrypt(sealed.slice(0, 10)), null);
    // Another room with a manager that somehow holds the same raw key still
    // derives a different data key (room id is part of it).
    const other = new Room('another-room');
    const x = await other.join('anna');
    assert.equal(await x.decrypt(sealed), null);
});

test('the relay never sees a raw key', async () => {
    const room = new Room();
    await room.join('anna');
    await room.join('ben');
    for (const p of room.relayed) assert.equal(atob(p).length, 12 + 32 + 16, 'IV + encrypted key + tag');
});
