import './setup';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { b64, fingerprint, getIdentity, importPublicKey, resetIdentity, safetyNumber, unb64 } from '@/lib/e2ee/identity';
import { newDevice } from './setup';
import { makeIdentity } from './helpers';

test('base64 round trip keeps every byte', () => {
    const all = Uint8Array.from({ length: 256 }, (_, i) => i);
    assert.deepEqual(unb64(b64(all)), all);
    assert.equal(b64(new Uint8Array(0)), '');
});

test('public keys: only 65-byte uncompressed P-256 points are accepted', async () => {
    const id = await makeIdentity();
    await importPublicKey(id.publicKeyB64);
    const raw = unb64(id.publicKeyB64);
    await assert.rejects(importPublicKey(b64(raw.slice(0, 33))), /invalid public key/);
    const wrongPrefix = raw.slice();
    wrongPrefix[0] = 0x02;
    await assert.rejects(importPublicKey(b64(wrongPrefix)), /invalid public key/);
    const offCurve = raw.slice();
    offCurve[64] ^= 1;
    await assert.rejects(importPublicKey(b64(offCurve)));
});

test('safety number: same on both sides, different for other keys', async () => {
    const [a, b, c] = await Promise.all([makeIdentity(), makeIdentity(), makeIdentity()]);
    const ab = await safetyNumber(a.publicKeyB64, b.publicKeyB64);
    assert.equal(ab, await safetyNumber(b.publicKeyB64, a.publicKeyB64));
    assert.match(ab, /^\d{5}( \d{5}){11}$/);
    assert.notEqual(ab, await safetyNumber(a.publicKeyB64, c.publicKeyB64));
    assert.match(await fingerprint(a.publicKeyB64), /^[0-9A-F]{4}( [0-9A-F]{4}){3}$/);
});

test('device identity: kept between calls, private key cannot be read out', async () => {
    newDevice();
    const first = await getIdentity();
    const again = await getIdentity();
    assert.equal(again.publicKeyB64, first.publicKeyB64);
    assert.equal(first.privateKey.extractable, false);
    await assert.rejects(crypto.subtle.exportKey('pkcs8', first.privateKey));
    await resetIdentity();
    assert.notEqual((await getIdentity()).publicKeyB64, first.publicKeyB64);
});
