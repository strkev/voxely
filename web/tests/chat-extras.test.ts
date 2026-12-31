import { disk, useDevice } from './setup';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AccountKeys } from '@/lib/e2ee/account';
import { makeArchive } from '@/lib/e2ee/chat-archive';
import { addLocal, fetchPage, loadWholeChat } from '@/lib/e2ee/chat-history';
import { Timeline } from '@/lib/e2ee/chat-timeline';
import { accountKey, accountSafetyNumber, acknowledgeChange, contactState, forgetContact, markContactVerified } from '@/lib/e2ee/contacts';
import { GroupChatKeys } from '@/lib/e2ee/group-chat';
import { collect, countLocalUnread, readLocalChat, sweepLocal } from '@/lib/e2ee/local-chat';
import { openDatabase } from '@/lib/open-db';
import { groupReactions } from '@/lib/reactions';
import { matchesTalkKey, releasesTalkKey, talkKeyFrom, talkKeyName, DEFAULT_TALK_KEY } from '@/lib/push-to-talk';
import { FakeServer } from './fake-server';
import { makeAccount } from './helpers';

const server = new FakeServer();
const accounts: Record<string, AccountKeys> = {};
const devices: Record<string, object> = { alice: {}, bob: {}, mallory: {} };
const DAY = 86_400_000;

async function signUp(name: string) {
    accounts[name] = await makeAccount(accounts[name]?.userId ?? crypto.randomUUID());
    server.addUser({ id: accounts[name].userId, name, ecdhPublic: accounts[name].ecdhPublic, signPublic: accounts[name].signPublic });
}
async function at(name: string, chat: string, friend?: string) {
    useDevice(devices[name]);
    server.session = accounts[name].userId;
    const keys = new GroupChatKeys(chat, accounts[name], friend && accounts[friend].userId);
    await keys.refresh();
    return keys;
}
/** What the chat shows, from the server and this device. */
async function open(name: string, chat: string) {
    const keys = await at(name, chat);
    const page = await fetchPage(keys);
    await collect(keys.me.userId, chat);
    const t = new Timeline();
    t.addPage(page.messages, page.hasMore);
    if (page.messages.length) t.addResponses(await keys.responses(page.messages.map(m => m.id)));
    await addLocal(keys, t);
    return { t, ...t.view() };
}

test('reactions: encrypted, one per person, and changed or taken back', async () => {
    await signUp('alice');
    await signUp('bob');
    server.createGroup('r', [accounts.alice.userId, accounts.bob.userId]);
    const m = await (await at('alice', 'r')).send('we won');
    const bob = await at('bob', 'r');
    await bob.react(m.id, '🎉');
    await bob.react(m.id, '❤️');
    await (await at('alice', 'r')).react(m.id, '❤️');
    const v = await open('alice', 'r');
    const groups = groupReactions(v.reactions[m.id], accounts.alice.userId, id => (id === accounts.bob.userId ? 'bob' : 'alice'));
    assert.deepEqual(groups.map(g => [g.emoji, g.people.length, g.mine]), [['❤️', 2, true]]);
    assert.ok(!server.seen().includes('❤️') && !server.seen().includes('🎉'));
    assert.deepEqual(v.responses[m.id] ?? {}, {}, 'a reaction is not a vote');
});

test('reactions with zero knowledge, and text instead of an emoji is refused', async () => {
    server.createGroup('rz', [accounts.alice.userId, accounts.bob.userId]);
    const alice = await at('alice', 'rz');
    await alice.setZeroKnowledge(true);
    const m = await alice.send('secret');
    await open('alice', 'rz');
    await open('bob', 'rz');
    const bob = await at('bob', 'rz');
    await bob.sendOp({ type: 'reaction', target: m.id, emoji: '👍' });
    assert.equal((await open('alice', 'rz')).reactions[m.id][accounts.bob.userId].emoji, '👍');
    await (await at('bob', 'rz')).sendOp({ type: 'reaction', target: m.id, emoji: 'visit evil.example' });
    assert.equal((await open('alice', 'rz')).reactions[m.id]?.[accounts.bob.userId]?.emoji, '👍', 'ignored');
    await (await at('bob', 'rz')).sendOp({ type: 'reaction', target: m.id, emoji: null });
    assert.deepEqual((await open('alice', 'rz')).reactions[m.id] ?? {}, {});
    await open('bob', 'rz');
    assert.equal(server.groups.get('rz')!.messages.length, 0, 'nothing stays on the server');
});

test('disappearing messages leave the screen, the device and the export', async () => {
    server.createGroup('x', [accounts.alice.userId, accounts.bob.userId]);
    const alice = await at('alice', 'x');
    await alice.setZeroKnowledge(true);
    await alice.send('stays');
    await alice.setExpiry(86_400);
    const gone = await alice.send('goes');
    await alice.sendOp({ type: 'edit', target: gone.id, text: 'goes soon' }, gone.expiresAt);
    await open('alice', 'x');
    const v = await open('bob', 'x');
    assert.deepEqual(v.messages.map(m => m.notice?.type ?? m.text), ['mode', 'stays', 'expiry', 'goes soon']);
    assert.ok(Math.abs(v.t.nextExpiry! - Date.now() - DAY) < 10_000);

    const later = Date.now() + DAY + 1000;
    assert.equal(v.t.expire(later).length, 2, 'the message and its edit');
    assert.deepEqual(v.t.view().messages.map(m => m.notice?.type ?? m.text), ['mode', 'stays', 'expiry']);

    const whole = await loadWholeChat(await at('bob', 'x'));
    const file = makeArchive({ id: 'x', kind: 'direct', name: 'alice', members: [] }, whole.view());
    assert.ok(JSON.stringify(file).includes('stays'));
    assert.ok(!JSON.stringify(file).includes('goes'));

    // The chat was never opened again: gone from the device all the same.
    const me = accounts.bob.userId;
    const before = (await readLocalChat(me, 'x')).messages.length;
    await sweepLocal(me);
    assert.equal((await readLocalChat(me, 'x')).messages.length, before);
    await sweepLocal(me, later);
    const left = (await readLocalChat(me, 'x')).messages;
    assert.equal(left.length, before - 2);
    assert.ok(!left.some(m => m.id === gone.id));
    assert.equal(await countLocalUnread(me, 'x', 0), 1);
});

test('deleting old messages: a notice says so, newer ones stay', async () => {
    server.createGroup('p', [accounts.alice.userId, accounts.bob.userId]);
    const alice = await at('alice', 'p');
    const old = await alice.send('old');
    await alice.send('new');
    server.groups.get('p')!.messages.find(m => m.id === old.id)!.createdAt = new Date(Date.now() - 40 * DAY).toISOString();
    const shown = (await open('bob', 'p')).t;
    await (await at('alice', 'p')).purge(30);
    shown.purge(Date.now() - 30 * DAY); // what bob has on screen
    assert.deepEqual(shown.view().messages.map(m => m.text), ['new']);
    const v = await open('bob', 'p');
    assert.deepEqual(v.messages.map(m => m.notice ?? m.text), ['new', { type: 'purge', days: 30 }]);
});

test('safety number: the same for both, another one for other keys', async () => {
    const [a, b] = [accounts.alice, accounts.bob];
    const n = await accountSafetyNumber(a, b);
    assert.match(n, /^(\d{5} ){11}\d{5}$/);
    assert.equal(await accountSafetyNumber(b, a), n);
    const fake = await makeAccount(b.userId);
    assert.notEqual(await accountSafetyNumber(a, { ...b, ecdhPublic: fake.ecdhPublic }), n);
    assert.notEqual(await accountSafetyNumber(a, { ...b, signPublic: fake.signPublic }), n);
});

test('never compared: other keys give a hint, writing goes on', async () => {
    server.createGroup('t', [accounts.alice.userId, accounts.bob.userId]);
    const [me, them] = [accounts.alice.userId, accounts.bob.userId];
    const alice = await at('alice', 't', 'bob');
    await alice.send('one');
    assert.equal(contactState(me, them, accountKey(accounts.bob)), 'unverified');
    await signUp('bob'); // password reset: new keys
    server.setMembers('t', [me, them]);
    await (await at('alice', 't', 'bob')).send('two');
    assert.equal(contactState(me, them, accountKey(accounts.bob)), 'changed');
    acknowledgeChange(me, them);
    assert.equal(contactState(me, them, accountKey(accounts.bob)), 'unverified');
});

test('compared: a server that hands out its own keys gets nothing', async () => {
    const [me, them] = [accounts.alice.userId, accounts.bob.userId];
    const real = { ...accounts.bob };
    markContactVerified(me, them, accountKey(real)!);
    await (await at('alice', 't', 'bob')).send('fine');

    const fake = await makeAccount(them);
    server.addUser({ id: them, name: 'bob', ecdhPublic: fake.ecdhPublic, signPublic: fake.signPublic });
    server.setMembers('t', [me, them]);
    const count = server.groups.get('t')!.messages.length;
    const epochs = server.groups.get('t')!.epoch;
    await assert.rejects((await at('alice', 't', 'bob')).send('for bob only'), (e: { code?: string }) => e.code === 'key_changed');
    assert.equal(server.groups.get('t')!.messages.length, count);
    assert.equal(server.groups.get('t')!.epoch, epochs, 'no key was wrapped for them');

    // The server makes the next chat key itself, in bob's name.
    server.session = them;
    accounts.fake = fake;
    useDevice(devices.mallory);
    const evil = new GroupChatKeys('t', fake);
    await evil.refresh();
    const forged = await evil.send('hi, it is bob');
    const seen = await at('alice', 't', 'bob');
    assert.ok(seen.refused);
    assert.equal((await seen.decrypt(forged)).text, null);
    await assert.rejects(seen.send('secret'), (e: { code?: string }) => e.code === 'key_changed');

    // It was a real reset after all: alice compares the new number.
    markContactVerified(me, them, accountKey(fake)!);
    const again = await at('alice', 't', 'bob');
    assert.equal(again.refused, false);
    assert.equal((await again.decrypt(forged)).text, 'hi, it is bob');
    await again.send('good to know');
    forgetContact(me, them);
    accounts.bob = fake;
    assert.equal(contactState(me, them, accountKey(fake)), 'unverified');
});

test('nobody else can be slipped into a 1:1 chat', async () => {
    await signUp('mallory');
    const [me, them] = [accounts.alice.userId, accounts.bob.userId];
    server.setMembers('t', [me, them, accounts.mallory.userId]);
    await assert.rejects((await at('alice', 't', 'bob')).send('just us'), (e: { code?: string }) => e.code === 'wrong_members');
});

const press = (code: string, key = '', mods = {}) => ({ code, key, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mods });

test('push-to-talk keys: chosen, matched, let go of and named', () => {
    const space = DEFAULT_TALK_KEY;
    assert.equal(talkKeyName(space), 'Space');
    assert.ok(matchesTalkKey(press('Space', ' '), space));
    assert.ok(!matchesTalkKey(press('Space', ' ', { ctrlKey: true }), space));

    const combo = talkKeyFrom(press('KeyV', 'v', { ctrlKey: true }))!;
    assert.deepEqual(combo, { code: 'KeyV', ctrl: true, label: 'V' });
    assert.equal(talkKeyName(combo), 'Ctrl + V');
    assert.ok(matchesTalkKey(press('KeyV', 'v', { ctrlKey: true }), combo));
    assert.ok(!matchesTalkKey(press('KeyV', 'v'), combo));
    assert.ok(releasesTalkKey(press('ControlLeft'), combo) && releasesTalkKey(press('KeyV'), combo) && !releasesTalkKey(press('KeyA'), combo));

    // The letter on the user's keyboard, not where a US one has it.
    assert.equal(talkKeyName(talkKeyFrom(press('KeyY', 'z'))!), 'Z');
    const alone = talkKeyFrom(press('ControlRight', 'Control', { ctrlKey: true }))!;
    assert.equal(talkKeyName(alone), 'Right Ctrl');
    assert.ok(matchesTalkKey(press('ControlRight', 'Control', { ctrlKey: true }), alone));
    for (const refused of [press('Escape', 'Escape'), press('Tab', 'Tab'), press('KeyW', 'w', { metaKey: true }), press('', 'x')]) assert.equal(talkKeyFrom(refused), null);
});

test('storage that never answers is given up on, then not waited for again', async () => {
    disk.silent = true;
    await assert.rejects(openDatabase('silent', ['s'], 20), /does not respond/);
    disk.silent = false;
    const start = Date.now();
    await assert.rejects(openDatabase('silent', ['s'], 5000), /does not respond/);
    assert.ok(Date.now() - start < 1000);
    await openDatabase('another', ['s'], 20); // the others are not affected
});
