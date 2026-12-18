import { test } from 'node:test';
import assert from 'node:assert/strict';
import { levelGain, MAX_GAIN_DB, MIN_GAIN_DB, nextLoudness, QUIET, rmsDb, TARGET_DB, type Loudness } from '@/lib/voice-level';

const db = (gain: number) => 20 * Math.log10(gain);
const speak = (dbfs: number, frames: number, from: Loudness = QUIET) => {
    let l = from;
    for (let i = 0; i < frames; i++) l = nextLoudness(l, dbfs, true);
    return l;
};

test('RMS of a full-scale sine is -3 dBFS, silence is -Infinity', () => {
    const sine = Float32Array.from({ length: 4800 }, (_, i) => Math.sin((2 * Math.PI * 100 * i) / 48000));
    assert.ok(Math.abs(rmsDb(sine) + 3.01) < 0.05);
    assert.equal(rmsDb(new Float32Array(512)), -Infinity);
});

test('no change before someone has spoken', () => {
    assert.equal(levelGain(QUIET), 1);
});

test('a quiet voice is brought up, a loud one down, to the target', () => {
    assert.ok(Math.abs(db(levelGain(speak(-34, 40))) - (TARGET_DB + 34)) < 0.1);
    assert.ok(Math.abs(db(levelGain(speak(-20, 40))) - (TARGET_DB + 20)) < 0.1);
});

test('the gain stays within limits', () => {
    assert.ok(Math.abs(db(levelGain(speak(-50, 40))) - MAX_GAIN_DB) < 1e-9);
    assert.ok(Math.abs(db(levelGain(speak(-3, 40))) - MIN_GAIN_DB) < 1e-9);
});

test('pauses, background noise and silence are not measured', () => {
    const settled = speak(-30, 40);
    assert.deepEqual(nextLoudness(settled, -70, true), settled, 'below the speech floor');
    assert.deepEqual(nextLoudness(settled, -10, false), settled, 'not speaking (e.g. a cough while muted by VAD)');
    assert.deepEqual(nextLoudness(settled, -Infinity, true), settled);
    assert.deepEqual(nextLoudness(settled, NaN, true), settled);
});

test('settles fast on a new voice, then follows slowly', () => {
    // 4 measurements a second: about 1 s to settle within 1 dB …
    assert.ok(Math.abs(speak(-30, 4).db! + 30) < 1e-9);
    const settled = speak(-30, 40);
    // … then a sudden 10 dB louder second moves the estimate by under 4 dB.
    const shout = speak(-20, 4, settled);
    assert.ok(shout.db! - settled.db! < 4 && shout.db! - settled.db! > 1);
});
