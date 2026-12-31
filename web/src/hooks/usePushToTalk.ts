import { useEffect } from 'react';
import { create } from '@/lib/store';
import { useRoomContext } from '@/lib/livekit-react';
import { logger } from '@/lib/log';
import { hasKeyboard, isTextField, matchesTalkKey, releasesTalkKey } from '@/lib/push-to-talk';
import { useSettingsStore } from '@/store/useSettingsStore';

const log = logger('push-to-talk');

/** After letting go, so the last syllable is not cut off. */
const TAIL_MS = 200;

/** The microphone is on because the key is held (no click sound for that). */
export const useTalking = create<{ talking: boolean }>(() => ({ talking: false }));

/**
 * Push-to-talk: while the key is held, a muted microphone is on. The
 * microphone button works as always; if it is on anyway, the key does nothing.
 * Works while Voxely has the focus (a website gets no other keys).
 */
export function usePushToTalk() {
    const room = useRoomContext();
    const on = useSettingsStore(s => s.pushToTalk) && hasKeyboard();
    const key = useSettingsStore(s => s.pushToTalkKey);

    // Switched on during a call: muted from now on.
    useEffect(() => useSettingsStore.subscribe((s, prev) => {
        if (s.pushToTalk && !prev.pushToTalk) room.localParticipant.setMicrophoneEnabled(false).catch(err => log.warn('mute', err));
    }), [room]);

    useEffect(() => {
        if (!on) return;
        const mic = room.localParticipant;
        let want = false;
        let busy = false;
        let tail: ReturnType<typeof setTimeout> | undefined;
        // One change at a time; the last wish counts.
        const apply = async () => {
            if (busy) return;
            busy = true;
            try {
                while (mic.isMicrophoneEnabled !== want) {
                    const target = want;
                    await mic.setMicrophoneEnabled(target);
                    if (mic.isMicrophoneEnabled !== target) break; // refused, e.g. no permission
                }
            } catch (err) {
                log.warn('microphone', err);
            } finally {
                busy = false;
                // After the room has shown the change (see useRoomSounds).
                if (!want) setTimeout(() => { if (!want) useTalking.setState({ talking: false }); }, 100);
            }
        };
        const press = () => {
            clearTimeout(tail);
            tail = undefined;
            if (want || (mic.isMicrophoneEnabled && !useTalking.getState().talking)) return; // on by the button
            want = true;
            useTalking.setState({ talking: true });
            void apply();
        };
        const release = (now = false) => {
            if (!want || (tail && !now)) return;
            clearTimeout(tail);
            const stop = () => {
                tail = undefined;
                want = false;
                void apply();
            };
            if (now) stop();
            else tail = setTimeout(stop, TAIL_MS);
        };
        const onDown = (e: KeyboardEvent) => {
            if (!matchesTalkKey(e, key) || isTextField(e.target)) return;
            // Space would press the focused button or scroll.
            e.preventDefault();
            e.stopPropagation();
            if (!e.repeat) press();
        };
        const onUp = (e: KeyboardEvent) => {
            if (!want || !releasesTalkKey(e, key)) return;
            e.preventDefault();
            e.stopPropagation();
            release();
        };
        const onLeave = () => release(true);
        const onHide = () => { if (document.hidden) release(true); };
        window.addEventListener('keydown', onDown, true);
        window.addEventListener('keyup', onUp, true);
        window.addEventListener('blur', onLeave);
        document.addEventListener('visibilitychange', onHide);
        return () => {
            release(true);
            window.removeEventListener('keydown', onDown, true);
            window.removeEventListener('keyup', onUp, true);
            window.removeEventListener('blur', onLeave);
            document.removeEventListener('visibilitychange', onHide);
        };
    }, [room, on, key]);
}
