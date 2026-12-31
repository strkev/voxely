import { disk, onDisk, useDevice } from './setup';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AccountKeys } from '@/lib/e2ee/account';
import type { ChatNotice } from '@/lib/chat-message';
import { archiveText, isSealed, makeArchive, mergeArchives, openArchive, sealArchive, type Archive, type ArchiveChat } from '@/lib/e2ee/chat-archive';
import { addImported, addLocal, fetchPage, loadWholeChat } from '@/lib/e2ee/chat-history';
import { Timeline } from '@/lib/e2ee/chat-timeline';
import { GroupChatKeys } from '@/lib/e2ee/group-chat';
import { collect, countLocalUnread, eraseLocal, forgetLocalChat, readLocalChat, writeImport } from '@/lib/e2ee/local-chat';
import { FakeServer } from './fake-server';
import { makeAccount } from './helpers';

const server = new FakeServer();
const D = 'direct-1';
const accounts: Record<string, AccountKeys> = {};
const devices: Record<string, object> = { alice: {}, bob: {}, bob2: {} };

/** Someone at their device: signed in, with that device's storage. */
async function at(device: string, chat = D): Promise<GroupChatKeys> {
    const name = device.replace(/\d$/, '');
    useDevice(devices[device]);
    server.session = accounts[name].userId;
    const keys = new GroupChatKeys(chat, accounts[name]);
    await keys.refresh();
    return keys;
}

/** What the chat shows when opened on a device. */
async function open(device: string, chat = D) {
    const keys = await at(device, chat);
    const page = await fetchPage(keys);
    await collect(keys.me.userId, chat).catch(() => {});
    const t = new Timeline();
    t.addPage(page.messages, page.hasMore);
    await addLocal(keys, t);
    await addImported(keys, t);
    return { t, keys, ...t.view() };
}
const texts = (v: { messages: { text: string | null; notice?: ChatNotice }[] }) => v.messages.map(m => (m.notice?.type === 'mode' ? `zk ${m.notice.on}` : m.text));
const onServer = () => server.groups.get(D)!.messages.length;

test('a message waits for whoever is offline, then leaves the server', async () => {
    for (const name of ['alice', 'bob']) {
        accounts[name] = await makeAccount(crypto.randomUUID());
        server.addUser({ id: accounts[name].userId, name, ecdhPublic: accounts[name].ecdhPublic, signPublic: accounts[name].signPublic });
    }
    server.createGroup(D, [accounts.alice.userId, accounts.bob.userId]);
    const alice = await at('alice');
    await alice.send('before the switch');
    await alice.setZeroKnowledge(true);
    await alice.send('pick up the parcel');
    assert.deepEqual(texts(await open('alice')), ['before the switch', 'zk true', 'pick up the parcel']);
    assert.equal(onServer(), 3, 'bob was not online yet');

    const bob = await open('bob');
    assert.deepEqual(texts(bob), ['before the switch', 'zk true', 'pick up the parcel']);
    assert.equal(onServer(), 0);
    // Later, from this device alone.
    assert.deepEqual(texts(await open('bob')), ['before the switch', 'zk true', 'pick up the parcel']);
    assert.deepEqual(texts(await open('alice')), ['before the switch', 'zk true', 'pick up the parcel']);
    assert.ok(!server.seen().includes('parcel'));
});

test('the copy on the device is encrypted, and unread messages are counted from it', async () => {
    await at('bob');
    assert.ok(onDisk('voxely-chats').includes('ciphertext'));
    assert.ok(!onDisk('voxely-chats').includes('parcel'));
    assert.equal(await countLocalUnread(accounts.bob.userId, D, 0), 2); // the notice is not one
    assert.equal(await countLocalUnread(accounts.bob.userId, D, 2), 1);
    assert.equal(await countLocalUnread(accounts.alice.userId, D, 0), 0);
});

test('if the device cannot store it, the server keeps it', async () => {
    await (await at('alice')).send('do not lose me');
    await open('alice');
    await at('bob');
    disk.full = true;
    await assert.rejects(collect(accounts.bob.userId, D));
    disk.full = false;
    assert.equal(onServer(), 1);
    assert.equal(texts(await open('bob')).at(-1), 'do not lose me');
    assert.equal(onServer(), 0);
});

test('a confirmation that got lost is sent again', async () => {
    await (await at('alice')).send('once more');
    await open('alice');
    await at('bob');
    const real = globalThis.fetch;
    globalThis.fetch = ((url: string, init?: RequestInit) => (String(url).endsWith('/stored') ? Promise.reject(new Error('offline')) : real(url, init))) as typeof fetch;
    await collect(accounts.bob.userId, D).catch(() => {});
    globalThis.fetch = real;
    assert.equal(onServer(), 1);
    await collect(accounts.bob.userId, D);
    assert.equal(onServer(), 0);
});

test('edit, pin, vote and delete work without the server having the message', async () => {
    const alice = await at('alice');
    const m = await alice.send('Pizza?', { poll: { multi: false, options: [{ id: 'a', text: 'yes' }, { id: 'b', text: 'no' }] } });
    await open('alice');
    await open('bob');
    assert.equal(onServer(), 0);
    const bob = await at('bob');
    await bob.sendOp({ type: 'response', target: m.id, data: { options: ['a'] } });
    await bob.sendOp({ type: 'pin', target: m.id, pinned: true });
    // Not his message: ignored by everyone.
    await bob.sendOp({ type: 'edit', target: m.id, text: 'Salad?' });
    await bob.sendOp({ type: 'delete', target: m.id });
    await (await at('alice')).sendOp({ type: 'edit', target: m.id, text: 'Pizza tonight?' });
    for (const who of ['alice', 'bob']) {
        const v = await open(who);
        const shown = v.messages.find(x => x.id === m.id)!;
        assert.equal(shown.text, 'Pizza tonight?');
        assert.ok(shown.editedAt && shown.poll);
        assert.deepEqual(v.pins.map(p => p.id), [m.id]);
        assert.deepEqual(v.responses[m.id][accounts.bob.userId].data.options, ['a']);
        assert.ok(v.messages.every(x => !x.op || x.notice), 'changes are not shown as messages');
    }

    await (await at('alice')).sendOp({ type: 'delete', target: m.id });
    await open('alice');
    const v = await open('bob');
    assert.equal(v.messages.find(x => x.id === m.id)!.text, null);
    assert.ok(v.messages.find(x => x.id === m.id)!.deleted);
    assert.deepEqual(v.pins, []);
    // Erased on the device: the message, the edit and the vote.
    assert.equal(v.erase.length, 4);
    await eraseLocal(accounts.bob.userId, D, v.erase);
    const left = await readLocalChat(accounts.bob.userId, D);
    assert.equal(left.messages.find(x => x.id === m.id)!.ciphertext, null);
    const again = await open('bob');
    assert.equal(again.erase.length, 0);
    assert.ok(again.messages.find(x => x.id === m.id)!.deleted);
});

test('an edit after 30 minutes does not count', async () => {
    const alice = await at('alice');
    const m = await alice.send('original');
    const op = await alice.sendOp({ type: 'edit', target: m.id, text: 'rewritten' });
    server.groups.get(D)!.messages.find(x => x.id === op.id)!.createdAt = new Date(Date.now() + 31 * 60_000).toISOString();
    assert.equal(texts(await open('bob')).at(-1), 'original');
    await open('alice');
});

test('off and on again: what was kept meanwhile is not lost', async () => {
    const alice = await at('alice');
    await alice.setZeroKnowledge(false);
    await alice.send('kept on the server');
    await alice.sendOp({ type: 'pin', target: 'x', pinned: true }); // newer, and stored on both devices
    await open('alice');
    await open('bob');
    assert.equal(onServer(), 1);
    await (await at('bob')).setZeroKnowledge(true);
    await open('alice');
    assert.equal(onServer(), 2);
    const v = await open('bob');
    assert.equal(onServer(), 0);
    assert.deepEqual(texts(v).slice(-3), ['zk false', 'kept on the server', 'zk true']);
    assert.deepEqual(texts(await open('alice')).slice(-3), ['zk false', 'kept on the server', 'zk true']);
});

test('long histories come in steps, without gaps', async () => {
    server.createGroup('long', [accounts.alice.userId, accounts.bob.userId]);
    const alice = await at('alice', 'long');
    for (let i = 0; i < 130; i++) await alice.send(`old ${i}`);
    await alice.setZeroKnowledge(true);
    await open('alice', 'long');
    await open('bob', 'long');
    assert.equal(server.groups.get('long')!.messages.length, 0);
    await (await at('bob', 'long')).setZeroKnowledge(false);
    for (let i = 0; i < 70; i++) await (await at('bob', 'long')).send(`new ${i}`);

    const { t, keys } = await open('alice', 'long');
    let steps = 0;
    for (; t.view().hasMore && steps < 20; steps++) {
        if (t.needsPage) {
            const page = await fetchPage(keys, t.cursor!);
            t.addPage(page.messages, page.hasMore);
        }
        t.showOlder();
        // Never a hole: what is shown is the end of the whole history.
        const shown = texts(t.view()).filter(x => !x!.startsWith('zk'));
        const all = [...Array(130).keys()].map(i => `old ${i}`).concat([...Array(70).keys()].map(i => `new ${i}`));
        assert.deepEqual(shown, all.slice(-shown.length));
    }
    assert.equal(t.view().messages.length, 202);
    assert.ok(steps <= 5, `${steps} steps`);
});

// ── Export and import ────────────────────────────────────────────────────────

const chatInfo = (): ArchiveChat => ({ id: D, kind: 'direct', name: 'Bob', members: ['alice', 'bob'].map(n => ({ id: accounts[n].userId, name: n })) });
let backup: Archive;

test('a backup brings the history to another device, marked as imported', async () => {
    const alice = await at('alice');
    await alice.send('see you', { card: { kind: 'event', at: Date.now() + 1e8 } });
    await open('alice');
    const bob = await at('bob');
    const whole = await loadWholeChat(bob);
    backup = makeArchive(chatInfo(), whole.view());
    assert.ok(archiveText(backup).includes('alice: before the switch'));
    assert.ok(archiveText(backup).includes('* alice turned zero knowledge on'));
    assert.ok(archiveText(backup).includes('alice: Event: see you'));

    // Without it, a new device starts empty.
    assert.deepEqual(texts(await open('bob2')), []);
    const sent = server.received.length;
    const file = await openArchive(await sealArchive(backup, ''), '', chatInfo());
    await writeImport(accounts.bob, D, file);
    assert.equal(server.received.length, sent, 'an import tells the server nothing');
    const v = await open('bob2');
    assert.deepEqual(texts(v), texts(await open('bob')));
    await at('bob2');
    assert.ok(v.messages.every(m => m.imported));
    assert.ok(!onDisk('voxely-chats').includes('parcel'));
    // A real message replaces its imported copy, not the other way round.
    const m = v.messages[0];
    v.t.add([{ ...m, text: 'real', imported: undefined }]);
    v.t.add([{ ...m, text: 'forged' }]);
    assert.equal(v.t.view().messages[0].text, 'real');
    await writeImport(accounts.bob, D, null);
    assert.deepEqual(texts(await open('bob2')), []);
});

test('a backup with a password opens only with it', async () => {
    const sealed = await sealArchive(backup, 'correct horse');
    assert.ok(isSealed(sealed));
    assert.ok(!sealed.includes('parcel'));
    await assert.rejects(openArchive(sealed, 'wrong', chatInfo()), /Wrong password/);
    assert.equal((await openArchive(sealed, 'correct horse', chatInfo())).messages.length, backup.messages.length);
});

test('foreign, damaged and hostile files are refused or cleaned', async () => {
    const json = JSON.stringify(backup);
    await assert.rejects(openArchive(json, '', { ...chatInfo(), id: 'other', members: [{ id: 'x', name: 'x' }] }), /another chat/);
    // The same two people, in a new chat: fine.
    await openArchive(json, '', { ...chatInfo(), id: 'other' });
    assert.throws(() => isSealed('hello'), /not a Voxely/);
    assert.throws(() => isSealed('{"format":"voxely-chat","version":9}'), /newer version/);

    await at('bob2');
    const base = { senderId: 'u1', senderName: 'x', createdAt: new Date().toISOString() };
    await writeImport(accounts.bob, D, {
        ...backup,
        messages: [
            { ...base, id: 'ok', seq: 1, text: 'x'.repeat(9000), card: { kind: 'evil' }, reply: 5, mentions: 'all' },
            { ...base, id: 'no-seq', seq: 'NaN', text: 'x' },
            { ...base, id: '__proto__', seq: 2, text: 'x' },
            { ...base, id: 'time', seq: 3, createdAt: 'yesterday', text: 'x' },
            { ...base, id: 'html', seq: 4, text: { html: '<img>' } },
            null,
        ],
        responses: { ok: { __proto__x: 1, u1: { data: [], at: 1 } }, constructor: 3 },
    });
    const keys = await at('bob2');
    const t = new Timeline();
    await addImported(keys, t);
    const v = t.view();
    assert.deepEqual(v.messages.map(m => m.id), ['ok']);
    assert.equal(v.messages[0].text!.length, 2000);
    assert.equal(v.messages[0].card, undefined);
    assert.equal(v.messages[0].reply, undefined);
});

test('two backups of one chat are joined', () => {
    const [a, b] = [backup.messages.slice(0, 2), backup.messages.slice(1)];
    assert.equal(mergeArchives({ ...backup, messages: a }, { ...backup, messages: b }).messages.length, backup.messages.length);
});

test('leaving a chat removes this device\'s copy, of that chat only', async () => {
    await at('bob');
    await forgetLocalChat(accounts.bob.userId, D);
    assert.equal((await readLocalChat(accounts.bob.userId, D)).messages.length, 0);
    assert.ok((await readLocalChat(accounts.bob.userId, 'long')).messages.length > 0);
});
