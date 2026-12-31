/** Push-to-talk: the key, and what counts as pressing and letting go of it. */

/** A key by its place on the keyboard, with modifiers; or one modifier alone. */
export interface TalkKey {
    code: string;
    ctrl?: boolean;
    alt?: boolean;
    shift?: boolean;
    meta?: boolean;
    /** As it is written on the user's keyboard ("Z" where a US one has "Y"). */
    label?: string;
}

/** Space, as in Google Meet and Zoom. */
export const DEFAULT_TALK_KEY: TalkKey = { code: 'Space' };

type KeyLike = Pick<KeyboardEvent, 'code' | 'key' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'>;

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

const MODIFIER = /^(Control|Alt|Shift|Meta)(Left|Right)$/;
export const isModifier = (code: string) => MODIFIER.test(code);

/** The key someone pressed when choosing one; null if it cannot be used. */
export function talkKeyFrom(e: KeyLike): TalkKey | null {
    // Escape closes, Tab moves on; the browser keeps Ctrl/Cmd+W, T, N and Q for itself.
    if (!e.code || e.code === 'Escape' || e.code === 'Tab') return null;
    if (isModifier(e.code)) return { code: e.code };
    if ((e.ctrlKey || e.metaKey) && /^Key[WTNQ]$/.test(e.code)) return null;
    return {
        code: e.code,
        ...(e.ctrlKey ? { ctrl: true } : {}), ...(e.altKey ? { alt: true } : {}), ...(e.shiftKey ? { shift: true } : {}), ...(e.metaKey ? { meta: true } : {}),
        // With Alt, macOS types a symbol instead.
        ...(e.key.length === 1 && e.key.trim() && !e.altKey ? { label: e.key.toUpperCase() } : {}),
    };
}

/** Whether this press starts talking. */
export function matchesTalkKey(e: KeyLike, k: TalkKey): boolean {
    if (e.code !== k.code) return false;
    if (isModifier(k.code)) return true;
    return e.ctrlKey === !!k.ctrl && e.altKey === !!k.alt && e.shiftKey === !!k.shift && e.metaKey === !!k.meta;
}

/** Whether letting go of this key ends it: the key, or one of its modifiers (macOS reports nothing else while Cmd is down). */
export function releasesTalkKey(e: Pick<KeyboardEvent, 'code'>, k: TalkKey): boolean {
    return e.code === k.code
        || (!!k.ctrl && e.code.startsWith('Control')) || (!!k.alt && e.code.startsWith('Alt'))
        || (!!k.shift && e.code.startsWith('Shift')) || (!!k.meta && e.code.startsWith('Meta'));
}

const NAMES: Record<string, string> = {
    Space: 'Space', Enter: 'Enter', Backspace: 'Backspace', CapsLock: 'Caps Lock', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
    Backquote: '`', Minus: '-', Equal: '=', Comma: ',', Period: '.', Slash: '/', Backslash: '\\', Semicolon: ';', Quote: "'", BracketLeft: '[', BracketRight: ']',
};
const modifierName = (m: string) => ({ Control: 'Ctrl', Alt: IS_MAC ? 'Option' : 'Alt', Shift: 'Shift', Meta: IS_MAC ? 'Cmd' : 'Win' })[m] ?? m;

/** "Ctrl + Space" */
export function talkKeyName(k: TalkKey): string {
    const single = k.code.match(MODIFIER);
    if (single) return `${single[2]} ${modifierName(single[1])}`;
    const parts = [k.ctrl && 'Ctrl', k.alt && modifierName('Alt'), k.shift && 'Shift', k.meta && modifierName('Meta')].filter(Boolean);
    return [...parts, k.label ?? NAMES[k.code] ?? k.code.replace(/^(Key|Digit)/, '').replace(/^Numpad/, 'Num ')].join(' + ');
}

/** Typing goes on there, so the key is an ordinary one. */
export function isTextField(el: EventTarget | null): boolean {
    if (!(el instanceof HTMLElement)) return false;
    if (el.isContentEditable || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true;
    return el instanceof HTMLInputElement && !['button', 'checkbox', 'radio', 'range', 'submit', 'reset', 'file', 'color'].includes(el.type);
}

/** Something with keys at all (not a phone). */
export const hasKeyboard = () => typeof matchMedia === 'undefined' || matchMedia('(any-hover: hover)').matches;
