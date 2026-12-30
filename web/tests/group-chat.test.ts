import './setup';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GroupChatKeys } from '@/lib/e2ee/group-chat';
import type { AccountKeys } from '@/lib/e2ee/account';
import { FakeServer } from './fake-server';
import { flipBit, makeAccount } from './helpers';

const server = new FakeServer();
const G = 'group-1';
const accounts: Record<string, AccountKeys> = {};

/** The chat of a group as one member's browser sees it. */
async function as(name: string, group = G): Promise<GroupChatKeys> {
    server.session = accounts[name].userId;
    const chat = new GroupChatKeys(group, accounts[name]);
    await chat.refresh();
    return chat;
}

async function setup() {
    for (const name of ['alice', 'bob', 'carol', 'dave']) {
        accounts[name] = await makeAccount(crypto.randomUUID());
        server.addUser({ id: accounts[name].userId, name, ecdhPublic: accounts[name].ecdhPublic, signPublic: accounts[name].signPublic });
    }
    server.createGroup(G, ['alice', 'bob', 'carol'].map(n => accounts[n].userId));
}

const messages = () => server.groups.get(G)!.messages;

test('members read each other; the server only sees ciphertext', async () => {
    await setup();
    const alice = await as('alice');
    const text = 'Meet at 8, bring snacks';
    const sent = await alice.send(text, { reply: { id: 'x', senderId: 'y', name: 'Y', text: 'earlier' } });
    assert.ok(!server.seen().includes('snacks'));
    assert.ok(!server.seen().includes('earlier'));
    const bob = await as('bob');
    const read = await bob.decrypt(sent);
    assert.equal(read.text, text);
    assert.equal(read.reply?.text, 'earlier');
    assert.equal(read.senderId, accounts.alice.userId);
});

test('a changed ciphertext is not shown', async () => {
    const m = messages()[0];
    const bob = await as('bob');
    assert.equal((await bob.decrypt({ ...m, ciphertext: flipBit(m.ciphertext!) })).text, null);
});

test('the server cannot pass a message off as someone else\'s', async () => {
    const m = messages()[0];
    const bob = await as('bob');
    assert.equal((await bob.decrypt({ ...m, senderId: accounts.carol.userId })).text, null);
});

test('a message cannot be moved to another id, group or epoch', async () => {
    const m = messages()[0];
    server.createGroup('group-2', [accounts.alice.userId, accounts.bob.userId]);
    const bob = await as('bob');
    assert.equal((await bob.decrypt({ ...m, id: crypto.randomUUID() })).text, null);
    const other = await as('bob', 'group-2');
    assert.equal((await other.decrypt(m)).text, null);
});

test('an original cannot be shown as an edit and the other way round', async () => {
    const m = messages()[0];
    const bob = await as('bob');
    assert.equal((await bob.decrypt({ ...m, editedAt: new Date().toISOString() })).text, null);
    const alice = await as('alice');
    const read = await alice.decrypt(m);
    const edited = await alice.edit(read, 'Meet at 9');
    assert.equal((await bob.decrypt(edited)).text, 'Meet at 9');
    assert.equal((await bob.decrypt({ ...edited, editedAt: undefined })).text, null);
});

test('only the sender can edit', async () => {
    const bob = await as('bob');
    const read = await bob.decrypt(messages()[0]);
    await assert.rejects(bob.edit(read, 'hijacked'), /only edit your own/);
});

test('a chat key with a forged signature or changed wrapping is not used', async () => {
    const g = server.groups.get(G)!;
    const forBob = g.keys.find(k => k.userId === accounts.bob.userId)!;
    const original = { ...forBob };
    forBob.signature = flipBit(forBob.signature, 10);
    assert.equal(await (await as('bob')).key(forBob.epoch), null);
    Object.assign(forBob, original, { wrapped: flipBit(original.wrapped) });
    assert.equal(await (await as('bob')).key(forBob.epoch), null);
    // Re-signed by someone else in the creator's name: wrong signing key.
    Object.assign(forBob, original);
    const mallory = await makeAccount('mallory');
    const info = `voxely/v1/chat-epoch|${G}|${forBob.epoch}|${forBob.creatorId}|${accounts.bob.userId}`;
    const blob = Uint8Array.from(atob(forBob.wrapped), c => c.charCodeAt(0));
    const data = new Uint8Array([...new TextEncoder().encode(info), ...blob]);
    const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, mallory.sign, data));
    forBob.signature = btoa(String.fromCharCode(...sig));
    assert.equal(await (await as('bob')).key(forBob.epoch), null);
    Object.assign(forBob, original);
    assert.ok(await (await as('bob')).key(forBob.epoch));
});

test('removed members get no new keys and cannot read what follows', async () => {
    server.setMembers(G, ['alice', 'bob'].map(n => accounts[n].userId));
    const alice = await as('alice');
    const after = await alice.send('carol is gone');
    assert.equal(after.epoch, 2, 'a new epoch was started');
    const keysForCarol = server.groups.get(G)!.keys.filter(k => k.userId === accounts.carol.userId).map(k => k.epoch);
    assert.deepEqual(keysForCarol, [1]);
    // Carol (keys from before) still reads epoch 1, but not epoch 2.
    server.groups.get(G)!.members.add(accounts.carol.userId); // only to let her fetch her old keys
    const carol = await as('carol');
    server.groups.get(G)!.members.delete(accounts.carol.userId);
    assert.equal((await carol.decrypt(messages()[0])).text, 'Meet at 9');
    assert.equal((await carol.decrypt(after)).text, null);
    assert.equal((await (await as('bob')).decrypt(after)).text, 'carol is gone');
});

test('new members cannot read older messages', async () => {
    server.setMembers(G, ['alice', 'bob', 'dave'].map(n => accounts[n].userId));
    const bob = await as('bob');
    const hello = await bob.send('welcome dave');
    const dave = await as('dave');
    assert.equal((await dave.decrypt(hello)).text, 'welcome dave');
    for (const old of messages().slice(0, 2)) assert.equal((await dave.decrypt(old)).text, null);
});

test('poll votes are encrypted and bound to their message and voter', async () => {
    const alice = await as('alice');
    const poll = await alice.send('Pizza or sushi?', { poll: { options: [{ id: 'a', text: 'Pizza' }, { id: 'b', text: 'Sushi' }], multi: false } });
    const bob = await as('bob');
    await bob.respond(poll.id, { options: ['b'] });
    assert.ok(!server.seen().includes('"options":["b"]'));
    const [vote] = await (await as('alice')).responses([poll.id]);
    assert.deepEqual(vote.response?.data.options, ['b']);
    const stored = server.groups.get(G)!.responses[0];
    const reader = await as('alice');
    assert.equal((await reader.decryptResponse({ ...stored, userId: accounts.dave.userId })).response, null, 'not someone else\'s vote');
    assert.equal((await reader.decryptResponse({ ...stored, messageId: messages()[0].id })).response, null, 'not for another message');
});

test('empty and overlong messages are refused before encrypting', async () => {
    const alice = await as('alice');
    await assert.rejects(alice.send('   '), /empty or too long/);
    await assert.rejects(alice.send('x'.repeat(2001)), /empty or too long/);
});

test('after a password reset: older messages stay closed, new ones can be read and written', async () => {
    const alice = await as('alice');
    const old = await alice.send('before the reset');
    const fresh = await makeAccount(accounts.bob.userId);
    Object.assign(server.users.get(fresh.userId)!, { ecdhPublic: fresh.ecdhPublic, signPublic: fresh.signPublic });
    accounts.bob = fresh;
    // A key for his old account keys is still there (someone started an epoch
    // just then): he gets out of that himself.
    const bob = await as('bob');
    assert.equal(bob.current, true);
    assert.equal((await bob.decrypt(old)).text, null);
    const hello = await bob.send('back again');
    assert.equal((await (await as('alice')).decrypt(hello)).text, 'back again');
    assert.equal((await bob.decrypt(old)).text, null);
});
