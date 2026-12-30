import './setup';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getAccountKeys, loginWithPassword, passwordChange, passwordProof, registerWithPassword, resetPassword } from '@/lib/e2ee/account';
import { newDevice } from './setup';
import { FakeServer } from './fake-server';
import { flipBit } from './helpers';

const server = new FakeServer();
const PASSWORD = 'correct horse battery staple';

test('register: keys stay in the browser, the server gets no password', async () => {
    newDevice();
    const r = await registerWithPassword('alice', PASSWORD, 'INVITE');
    assert.ok(r.ok);
    const keys = await getAccountKeys(r.data.user.id);
    assert.ok(keys, 'account keys stored on this device');
    assert.equal(keys.ecdh.extractable, false);
    assert.equal(keys.sign.extractable, false);
    const seen = server.seen();
    assert.ok(!seen.includes(PASSWORD), 'plain password never sent');
    const u = server.user('alice');
    assert.equal(u.ecdhPublic, keys.ecdhPublic);
    // The backup is ciphertext: no JSON, no key material readable.
    assert.ok(!atob(u.keyBackup!).includes('ecdh'));
});

test('login on a new device restores the same account keys', async () => {
    const before = await getAccountKeys(server.user('alice').id);
    newDevice();
    assert.equal(await getAccountKeys(server.user('alice').id), null);
    const r = await loginWithPassword('alice', PASSWORD);
    assert.ok(r.ok);
    const after = await getAccountKeys(r.data.user.id);
    assert.equal(after?.ecdhPublic, before?.ecdhPublic);
    assert.equal(after?.signPublic, before?.signPublic);
});

test('wrong password: refused, nothing restored', async () => {
    newDevice();
    const r = await loginWithPassword('alice', 'correct horse battery stapler');
    assert.equal(r.ok, false);
    assert.equal(await getAccountKeys(server.user('alice').id), null);
});

test('a tampered key backup is not accepted', async () => {
    const u = server.user('alice');
    const good = u.keyBackup!;
    u.keyBackup = flipBit(good);
    newDevice();
    const r = await loginWithPassword('alice', PASSWORD);
    assert.ok(r.ok, 'the login itself works');
    assert.equal(await getAccountKeys(u.id), null, 'but the keys are not taken over');
    u.keyBackup = good;
});

test('weak key derivation settings from the server are refused', async () => {
    const u = server.user('alice');
    const kdf = u.kdf;
    u.kdf = { ...(kdf as object), memory: 1024 };
    newDevice();
    const r = await loginWithPassword('alice', PASSWORD);
    assert.equal(r.ok, false);
    assert.ok(!server.received.at(-1)!.path.endsWith('/login'), 'no login attempt sent');
    u.kdf = kdf;
});

test('password change keeps the account keys, the old password stops working', async () => {
    newDevice();
    const login = await loginWithPassword('alice', PASSWORD);
    const id = login.data.user.id;
    const before = await getAccountKeys(id);
    const change = await passwordChange('alice', PASSWORD, 'a new password');
    assert.ok('fields' in change);
    const r = await fetch('/api/auth/me', { method: 'PATCH', body: JSON.stringify(change.fields) });
    assert.equal(r.status, 200);
    await change.commit(id);
    assert.equal(server.user('alice').ecdhPublic, before?.ecdhPublic, 'public keys unchanged');

    newDevice();
    assert.equal((await loginWithPassword('alice', PASSWORD)).ok, false);
    const again = await loginWithPassword('alice', 'a new password');
    assert.ok(again.ok);
    assert.equal((await getAccountKeys(id))?.ecdhPublic, before?.ecdhPublic);
    assert.ok(!server.seen().includes('a new password'));
});

test('password change with a wrong current password is refused', async () => {
    const change = await passwordChange('alice', 'not it', 'whatever');
    assert.deepEqual(change, { error: 'Current password is incorrect' });
});

test('password proof is the derived login key, not the password', async () => {
    const proof = await passwordProof('alice', 'a new password');
    assert.equal(proof, server.user('alice').password);
    assert.notEqual(proof, 'a new password');
});

test('legacy account: upgraded at login and gets account keys', async () => {
    const old = server.addLegacyUser('bob', 'old-style password');
    newDevice();
    const r = await loginWithPassword('bob', 'old-style password');
    assert.ok(r.ok);
    const keys = await getAccountKeys(old.id);
    assert.ok(keys);
    assert.equal(server.user('bob').legacy, false);
    assert.equal(server.user('bob').ecdhPublic, keys.ecdhPublic);
    newDevice();
    assert.ok((await loginWithPassword('bob', 'old-style password')).ok, 'next login uses the derived key');
    assert.equal((await getAccountKeys(old.id))?.ecdhPublic, keys.ecdhPublic);
});

test('password reset: new account keys, only the new password works', async () => {
    const before = server.user('alice').ecdhPublic;
    newDevice();
    const r = await resetPassword('alice', 'yet another password');
    assert.ok(r.ok);
    const keys = await getAccountKeys(r.data.user.id);
    assert.ok(keys);
    assert.notEqual(keys.ecdhPublic, before);
    assert.equal(server.user('alice').ecdhPublic, keys.ecdhPublic);
    assert.ok(!server.seen().includes('yet another password'));

    newDevice();
    assert.equal((await loginWithPassword('alice', 'a new password')).ok, false);
    assert.ok((await loginWithPassword('alice', 'yet another password')).ok);
    assert.equal((await getAccountKeys(r.data.user.id))?.ecdhPublic, keys.ecdhPublic);
});
