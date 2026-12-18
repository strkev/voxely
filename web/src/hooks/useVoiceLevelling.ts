import { useEffect } from 'react';
import { RemoteAudioTrack, Track } from 'livekit-client';
import { useRoomContext } from '@/lib/livekit-react';
import { useSettingsStore } from '@/store/useSettingsStore';
import { VOICE_LEVELLING_SUPPORTED } from '@/lib/audio-playback';
import { existingVoiceChain, voiceChain } from '@/lib/voice-chain';
import { levelGain, nextLoudness, QUIET, rmsDb, type Loudness } from '@/lib/voice-level';
import { logger } from '@/lib/log';

const log = logger('voice-levelling');

/** How often voices are measured: a few times per second is plenty for speech. */
const MEASURE_EVERY_MS = 250;

/**
 * Evens out how loud people are (lib/voice-level.ts): measures each voice
 * while they speak and slowly turns a gain in its playback up or down. Your
 * own per-person volume comes on top. Only while switched on and in a call.
 */
export function useVoiceLevelling() {
    const room = useRoomContext();
    const enabled = useSettingsStore(s => s.voiceLevelling) && VOICE_LEVELLING_SUPPORTED;

    useEffect(() => {
        if (!enabled) return;
        const loudness = new WeakMap<RemoteAudioTrack, Loudness>();
        let buffer = new Float32Array(0);
        const voices = () => [...room.remoteParticipants.values()].flatMap(p => {
            const track = p.getTrackPublication(Track.Source.Microphone)?.track;
            return track instanceof RemoteAudioTrack ? [{ track, speaking: p.isSpeaking }] : [];
        });
        const measure = () => {
            for (const { track, speaking } of voices()) {
                try {
                    const chain = voiceChain(track);
                    if (!chain) continue;
                    if (buffer.length !== chain.analyser.fftSize) buffer = new Float32Array(chain.analyser.fftSize);
                    chain.analyser.getFloatTimeDomainData(buffer);
                    const next = nextLoudness(loudness.get(track) ?? QUIET, rmsDb(buffer), speaking);
                    loudness.set(track, next);
                    chain.level.gain.setTargetAtTime(levelGain(next), chain.level.context.currentTime, 0.5);
                } catch (err) {
                    log.warn('could not level voice', err);
                }
            }
        };
        const timer = setInterval(measure, MEASURE_EVERY_MS);
        return () => {
            clearInterval(timer);
            // Switched off: everyone back to how they sound.
            for (const { track } of voices()) {
                const level = existingVoiceChain(track)?.level;
                if (level) level.gain.setTargetAtTime(1, level.context.currentTime, 0.2);
            }
        };
    }, [room, enabled]);
}
