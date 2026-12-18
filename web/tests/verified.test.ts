import './setup';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { forgetVerified, markVerified, verificationOf } from '@/lib/e2ee/verified';

test('verified keys: remembered per account, a new key is flagged', () => {
    assert.equal(verificationOf('me', 'bob', 'KEY1'), 'unverified');
    markVerified('me', 'bob', 'KEY1');
    assert.equal(verificationOf('me', 'bob', 'KEY1'), 'verified');
    assert.equal(verificationOf('me', 'bob', 'KEY2'), 'changed', 'a different key after verifying');
    assert.equal(verificationOf('someone-else', 'bob', 'KEY1'), 'unverified', 'other account on this device');
    markVerified('me', 'bob', 'KEY2');
    assert.equal(verificationOf('me', 'bob', 'KEY1'), 'verified', 'second device of the same person');
    forgetVerified('me', 'bob', 'KEY1');
    assert.equal(verificationOf('me', 'bob', 'KEY1'), 'changed');
    forgetVerified('me', 'bob');
    assert.equal(verificationOf('me', 'bob', 'KEY2'), 'unverified');
});

test('verified keys: at most ten per person, the oldest go first', () => {
    for (let i = 0; i < 12; i++) markVerified('me', 'cleo', 'K' + i);
    assert.equal(verificationOf('me', 'cleo', 'K11'), 'verified');
    assert.equal(verificationOf('me', 'cleo', 'K2'), 'verified');
    assert.equal(verificationOf('me', 'cleo', 'K0'), 'changed');
});
