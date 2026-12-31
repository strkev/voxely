import { useEffect, useState } from 'react';
import { hasKeyboard, isModifier, talkKeyFrom, talkKeyName, type TalkKey } from '@/lib/push-to-talk';
import { useSettingsStore } from '@/store/useSettingsStore';

/**
 * Push-to-talk on or off, and its key: in the settings, and smaller in the
 * microphone menu of a call. Not on devices without a keyboard.
 */
export function PushToTalkSetting({ compact = false }: { compact?: boolean }) {
    const on = useSettingsStore(s => s.pushToTalk);
    const setOn = useSettingsStore(s => s.setPushToTalk);
    const key = useSettingsStore(s => s.pushToTalkKey);
    if (!hasKeyboard()) return null;
    return (
        <div className={compact ? 'px-5 py-2.5' : 'p-4 rounded-2xl border border-line-subtle bg-surface-2'}>
            <div className="flex items-center justify-between gap-3">
                <span className={compact ? 'text-sm text-text-main' : 'text-sm font-bold text-text-main'}>Push-to-talk</span>
                <button
                    type="button"
                    role="switch"
                    aria-checked={on}
                    aria-label="Push-to-talk"
                    onClick={() => setOn(!on)}
                    className={`relative shrink-0 rounded-full transition-colors ${compact ? 'h-5 w-9' : 'h-6 w-11'} ${on ? 'bg-primary' : 'bg-surface-4'}`}
                >
                    <span className={`absolute top-0.5 rounded-full bg-white shadow transition-all ${compact ? 'h-4 w-4' : 'h-5 w-5'} ${on ? (compact ? 'left-[18px]' : 'left-[22px]') : 'left-0.5'}`} />
                </button>
            </div>
            {!compact && (
                <p className="mt-1 text-xs leading-relaxed text-text-muted">
                    You are muted and hold a key to talk. Works while the Voxely window is active, and not while you type in a text field.
                </p>
            )}
            {on && <KeyField value={key} compact={compact} />}
        </div>
    );
}

function KeyField({ value, compact }: { value: TalkKey; compact: boolean }) {
    const setKey = useSettingsStore(s => s.setPushToTalkKey);
    const [listening, setListening] = useState(false);
    const [refused, setRefused] = useState(false);

    useEffect(() => {
        if (!listening) return;
        // A modifier counts alone once it is let go without another key.
        let alone: TalkKey | null = null;
        const stop = (e: KeyboardEvent) => {
            e.preventDefault();
            e.stopImmediatePropagation();
        };
        const choose = (k: TalkKey) => {
            setKey(k);
            setListening(false);
        };
        const onDown = (e: KeyboardEvent) => {
            stop(e);
            if (e.repeat) return;
            if (e.code === 'Escape') {
                setListening(false);
                return;
            }
            const k = talkKeyFrom(e);
            setRefused(!k);
            if (!k) return;
            if (isModifier(k.code)) alone = k;
            else choose(k);
        };
        const onUp = (e: KeyboardEvent) => {
            stop(e);
            if (alone?.code === e.code) choose(alone);
        };
        const cancel = () => setListening(false);
        window.addEventListener('keydown', onDown, true);
        window.addEventListener('keyup', onUp, true);
        window.addEventListener('blur', cancel);
        return () => {
            window.removeEventListener('keydown', onDown, true);
            window.removeEventListener('keyup', onUp, true);
            window.removeEventListener('blur', cancel);
        };
    }, [listening, setKey]);

    return (
        <div className={compact ? 'mt-2' : 'mt-3'}>
            <div className="flex items-center justify-between gap-3">
                <span className="text-xs font-medium text-text-muted">Hold to talk</span>
                <button
                    type="button"
                    onClick={() => { setRefused(false); setListening(l => !l); }}
                    aria-label={listening ? 'Press the new key' : `Key: ${talkKeyName(value)}. Change it`}
                    title="Change the key"
                    className={`h-8 min-w-20 px-3 rounded-lg border text-xs font-semibold transition-colors ${listening ? 'border-primary text-primary bg-primary/5' : 'border-line bg-surface text-text-main hover:border-primary/40'}`}
                >
                    {listening ? 'Press a key…' : talkKeyName(value)}
                </button>
            </div>
            {listening && refused && <p role="alert" className="mt-1.5 text-xs text-danger">The browser needs this key itself. Choose another one.</p>}
        </div>
    );
}
