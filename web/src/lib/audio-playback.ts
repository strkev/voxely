/**
 * Browsers where the speaker can be chosen. Safari knows setSinkId on media
 * elements too, but switching is unreliable there and not offered.
 */
export const OUTPUT_SELECTION_SUPPORTED = (() => {
    if (typeof HTMLMediaElement === 'undefined' || !('setSinkId' in HTMLMediaElement.prototype)) return false;
    const ua = navigator.userAgent;
    // WebKit: Safari, installed web apps and every browser on iPhone and iPad.
    return !(/AppleWebKit/.test(ua) && !/Chrome/.test(ua));
})();

/**
 * Remote voices play through Web Audio, except where it would cost the speaker
 * selection: browsers that can route <audio> elements but not an AudioContext
 * to another output (Firefox). There per-person volume stays capped at 100 %
 * and spatial audio is not available.
 */
export const WEB_AUDIO_MIX = typeof AudioContext !== 'undefined'
    && ('setSinkId' in AudioContext.prototype || !OUTPUT_SELECTION_SUPPORTED);

export const SPATIAL_AUDIO_SUPPORTED = WEB_AUDIO_MIX && 'createStereoPanner' in AudioContext.prototype;
