import { IS_WEBKIT } from '@/lib/browser';

/**
 * Browsers where the speaker can be chosen. Safari knows setSinkId on media
 * elements too, but switching is unreliable there and not offered.
 */
export const OUTPUT_SELECTION_SUPPORTED = typeof HTMLMediaElement !== 'undefined'
    && 'setSinkId' in HTMLMediaElement.prototype && !IS_WEBKIT;

/**
 * Remote voices play through Web Audio: only there can a person be louder than
 * 100 %, come from a direction (spatial audio) or be levelled.
 */
export const WEB_AUDIO_MIX = typeof AudioContext !== 'undefined';

export const SPATIAL_AUDIO_SUPPORTED = WEB_AUDIO_MIX && 'createStereoPanner' in AudioContext.prototype;

/** Levelling needs the Web Audio playback (lib/voice-chain.ts). */
export const VOICE_LEVELLING_SUPPORTED = WEB_AUDIO_MIX;

/**
 * Firefox can route <audio> elements to a chosen speaker, but not an
 * AudioContext. So the whole mix goes into one <audio> element instead of
 * straight to the speakers, and choosing a speaker moves that element.
 * LiveKit treats this like any AudioContext that has setSinkId.
 */
function elementOutputContext(): AudioContext {
    const ctx = new AudioContext();
    const mix = ctx.createMediaStreamDestination();
    const speaker = new Audio();
    speaker.srcObject = mix.stream;
    // Rejects while the browser blocks playback; resume() then tries again.
    const play = () => speaker.play();
    const resume = ctx.resume.bind(ctx);
    ctx.addEventListener('statechange', () => {
        if (ctx.state === 'running') play().catch(() => {});
    });
    Object.defineProperties(ctx, {
        destination: { value: mix },
        setSinkId: { value: (id: string) => speaker.setSinkId(id === 'default' ? '' : id) },
        resume: { value: () => Promise.all([resume(), play()]).then(() => {}) },
    });
    if (ctx.state === 'running') play().catch(() => {});
    return ctx;
}

/** LiveKit's `webAudioMix` option. A context made here is the caller's to suspend. */
export function webAudioMix(): boolean | { audioContext: AudioContext } {
    if (!WEB_AUDIO_MIX) return false;
    if ('setSinkId' in AudioContext.prototype || !OUTPUT_SELECTION_SUPPORTED) return true;
    return { audioContext: elementOutputContext() };
}
