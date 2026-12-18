import { IS_WEBKIT } from '@/lib/browser';

/**
 * Browsers where the speaker can be chosen. Safari knows setSinkId on media
 * elements too, but switching is unreliable there and not offered.
 */
export const OUTPUT_SELECTION_SUPPORTED = typeof HTMLMediaElement !== 'undefined'
    && 'setSinkId' in HTMLMediaElement.prototype && !IS_WEBKIT;

/**
 * Remote voices play through Web Audio, except where it would cost the speaker
 * selection: browsers that can route <audio> elements but not an AudioContext
 * to another output (Firefox). There per-person volume stays capped at 100 %
 * and spatial audio is not available.
 */
export const WEB_AUDIO_MIX = typeof AudioContext !== 'undefined'
    && ('setSinkId' in AudioContext.prototype || !OUTPUT_SELECTION_SUPPORTED);

export const SPATIAL_AUDIO_SUPPORTED = WEB_AUDIO_MIX && 'createStereoPanner' in AudioContext.prototype;

/** Levelling needs the Web Audio playback (lib/voice-chain.ts). */
export const VOICE_LEVELLING_SUPPORTED = WEB_AUDIO_MIX;
