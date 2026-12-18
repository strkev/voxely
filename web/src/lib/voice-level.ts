/**
 * Automatic loudness levelling for remote voices: a quiet friend is brought
 * up, a loud one down, so everyone sounds about equally loud. Pure functions,
 * used by hooks/useVoiceLevelling.ts (and tested in tests/voice-level.test.ts).
 *
 * Only speech counts: the estimate moves while LiveKit says the person is
 * speaking and the signal is above a floor, so pauses and background hiss
 * never get boosted. It follows slowly (a few seconds), like a person
 * turning a knob, not like a compressor pumping within words.
 */

/** Speech loudness everyone is brought to (RMS, dB relative to full scale). */
export const TARGET_DB = -24;
/** At most this much quieter … */
export const MIN_GAIN_DB = -6;
/** … or louder; more would mostly lift noise and room echo. */
export const MAX_GAIN_DB = 12;
/** Below this, a frame is not speech even if LiveKit says so. */
export const SPEECH_FLOOR_DB = -55;

export interface Loudness {
    /** Estimated speech loudness in dBFS; null until the person has spoken. */
    db: number | null;
    /** Speech frames seen so far (the first ones move the estimate faster). */
    frames: number;
}

export const QUIET: Loudness = { db: null, frames: 0 };

/** Loudness of a block of samples in dBFS (-Infinity for silence). */
export function rmsDb(samples: Float32Array): number {
    let sum = 0;
    for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
    return 10 * Math.log10(sum / Math.max(1, samples.length));
}

/** The estimate after one more measurement. */
export function nextLoudness(prev: Loudness, db: number, speaking: boolean): Loudness {
    if (!speaking || !(db > SPEECH_FLOOR_DB)) return prev;
    if (prev.db === null) return { db, frames: 1 };
    // About 1 s to settle on a new voice, then about 3 s per change.
    const rate = prev.frames < 8 ? 0.3 : 0.08;
    return { db: prev.db + (db - prev.db) * rate, frames: prev.frames + 1 };
}

/** Gain (linear) that brings the estimated loudness to the target. */
export function levelGain(l: Loudness): number {
    if (l.db === null) return 1;
    const gainDb = Math.max(MIN_GAIN_DB, Math.min(MAX_GAIN_DB, TARGET_DB - l.db));
    return 10 ** (gainDb / 20);
}
