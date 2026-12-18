import type { RemoteAudioTrack } from 'livekit-client';

/**
 * The nodes Voxely puts into a remote voice's Web Audio playback:
 *
 *   source → analyser → level → panner → makeup → (LiveKit's volume) → speakers
 *
 * The analyser measures the voice as it arrives (for useVoiceLevelling), the
 * level gain evens out loudness, the panner places the voice (useSpatialAudio).
 * Unused parts stay neutral (gain 1, pan 0), so the chain is built once per
 * track and AudioContext, whichever feature asks first, and never changes the
 * sound on its own.
 */
export interface VoiceChain {
    analyser: AnalyserNode;
    level: GainNode;
    panner?: StereoPannerNode;
}

/** LiveKit keeps these private; both are needed to insert nodes without side effects. */
type TrackInternals = { audioContext?: AudioContext; gainNode?: GainNode; elementVolume?: number };

const chains = new WeakMap<RemoteAudioTrack, VoiceChain>();

/** The track's chain, built on first use and again after a new AudioContext. */
export function voiceChain(track: RemoteAudioTrack): VoiceChain | undefined {
    const internals = track as unknown as TrackInternals;
    const ctx = internals.audioContext;
    const existing = chains.get(track);
    if (!ctx || existing?.level.context === ctx) return existing;
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 4096; // ~85 ms at 48 kHz: enough for a syllable
    const level = ctx.createGain();
    const chain: VoiceChain = { analyser, level };
    const nodes: AudioNode[] = [analyser, level];
    if ('createStereoPanner' in ctx) {
        const panner = ctx.createStereoPanner();
        // A voice is one point in the room. Mono in also makes the centre exactly
        // as loud as without a panner, together with the gain behind it.
        panner.channelCount = 1;
        panner.channelCountMode = 'explicit';
        const makeup = ctx.createGain();
        makeup.gain.value = Math.SQRT2;
        nodes.push(panner, makeup);
        chain.panner = panner;
    }
    // Carry the current settings over to the new context.
    if (existing) {
        level.gain.value = existing.level.gain.value;
        if (chain.panner && existing.panner) chain.panner.pan.value = existing.panner.pan.value;
    }
    track.setWebAudioPlugins(nodes);
    // LiveKit rebuilds its volume node here and forgets a volume of 0: someone
    // muted must not be heard for a moment.
    if (internals.elementVolume === 0 && internals.gainNode) internals.gainNode.gain.value = 0;
    chains.set(track, chain);
    return chain;
}

/** The chain if one was built, without building one. */
export function existingVoiceChain(track: RemoteAudioTrack): VoiceChain | undefined {
    return chains.get(track);
}
