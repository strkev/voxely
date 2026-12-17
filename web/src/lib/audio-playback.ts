/**
 * Remote voices play through Web Audio, except where it would cost the speaker
 * selection: browsers that can route <audio> elements but not an AudioContext
 * to another output (Firefox). There per-person volume stays capped at 100 %
 * and spatial audio is not available.
 */
export const WEB_AUDIO_MIX = typeof AudioContext !== 'undefined'
    && ('setSinkId' in AudioContext.prototype || !('setSinkId' in HTMLMediaElement.prototype));

export const SPATIAL_AUDIO_SUPPORTED = WEB_AUDIO_MIX && 'createStereoPanner' in AudioContext.prototype;
