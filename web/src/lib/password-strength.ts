/**
 * Password strength estimate (no dependencies, runs in the browser only –
 * the server never sees the password).
 *
 * Roughly: bits = Σ log2(alphabet) per "fresh" character; characters that
 * continue a repetition or sequence (aaa, 1234, abcd) or a repeated block
 * (abcabc) count little. Very common passwords and passwords built around the
 * username are weak regardless. New passwords must be at least "medium".
 */

export type StrengthLevel = 'weak' | 'medium' | 'strong';

export interface Strength {
    level: StrengthLevel;
    /** 0–1 for the meter */
    value: number;
    /** What would make it better (empty when strong). */
    hint: string;
}

export const MIN_PASSWORD_LENGTH = 10;
const MEDIUM_BITS = 45;
const STRONG_BITS = 65;

// Common passwords and words people build them from (EN + DE), lower case.
const COMMON = new Set(
    (
        'password passwort passw0rd 123456 1234567 12345678 123456789 1234567890 qwerty qwertz qwertyuiop qwertzuiop ' +
        'asdfgh asdfghjkl yxcvbnm zxcvbnm 111111 000000 abc123 iloveyou ichliebedich letmein welcome willkommen admin ' +
        'monkey dragon football fussball baseball sunshine princess master shadow superman batman michael jennifer ' +
        'hallo hello login geheim secret sommer summer winter fruehling herbst schatz liebe love freedom whatever ' +
        'trustno1 starwars computer internet voxely discord killer hunter ranger soccer hockey pokemon minecraft ' +
        'charlie daniel thomas andreas stefan nicole jessica mustang ferrari porsche bmw mercedes changeme default'
    ).split(' '),
);

function alphabet(c: string): number {
    if (/[a-z]/.test(c)) return 26;
    if (/[A-Z]/.test(c)) return 26;
    if (/[0-9]/.test(c)) return 10;
    if (/[\x20-\x7e]/.test(c)) return 33;
    return 100; // umlauts, other scripts, emoji
}

function poolSize(pw: string): number {
    let pool = 0;
    if (/[a-z]/.test(pw)) pool += 26;
    if (/[A-Z]/.test(pw)) pool += 26;
    if (/[0-9]/.test(pw)) pool += 10;
    if (/[\x20-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e]/.test(pw)) pool += 33;
    if (/[^\x20-\x7e]/.test(pw)) pool += 100;
    return Math.max(pool, 10);
}

/** Shortest block the password is a repetition of ("abcabcabc" → "abc"). */
function base(pw: string): string {
    for (let n = 1; n <= pw.length / 2; n++) {
        if (pw.length % n === 0 && pw.slice(0, n).repeat(pw.length / n) === pw) return pw.slice(0, n);
    }
    return pw;
}

function bits(pw: string): number {
    const chars = [...base(pw)];
    const perChar = Math.log2(poolSize(pw));
    let total = 0;
    for (let i = 0; i < chars.length; i++) {
        const prev = i > 0 ? chars[i - 1].codePointAt(0)! : NaN;
        const cur = chars[i].codePointAt(0)!;
        // repeat (aa) or sequence (ab, ba, 12, 21) continues: cheap to guess
        const predictable = Math.abs(cur - prev) <= 1 && alphabet(chars[i]) === alphabet(chars[i - 1] ?? '');
        total += predictable ? 1 : perChar;
    }
    return total;
}

/** The password without leading/trailing digits and symbols, lower case ("Sommer2024!" → "sommer"). */
function core(pw: string): string {
    return pw.toLowerCase().replace(/^[^a-zäöüß]+|[^a-zäöüß]+$/g, '').replace(/[@4]/g, 'a').replace(/0/g, 'o').replace(/[1!]/g, 'i').replace(/3/g, 'e').replace(/\$/g, 's');
}

export function passwordStrength(pw: string, userInputs: string[] = []): Strength {
    if (!pw) return { level: 'weak', value: 0, hint: `Use at least ${MIN_PASSWORD_LENGTH} characters.` };

    const lower = pw.toLowerCase();
    const c = core(pw);
    const isCommon = COMMON.has(lower) || COMMON.has(c) || COMMON.has(base(lower));
    const usesName = userInputs.some(n => n.length >= 3 && (lower.includes(n.toLowerCase()) || (c.length > 0 && n.toLowerCase().includes(c))));

    let b = bits(pw);
    if (usesName) b -= 20;
    const value = Math.max(0.05, Math.min(1, b / (STRONG_BITS + 15)));

    if (isCommon) return { level: 'weak', value: 0.1, hint: 'This is one of the most common passwords.' };
    if (usesName) return { level: b >= MEDIUM_BITS ? 'medium' : 'weak', value, hint: 'Do not build your password around your username.' };
    if ([...pw].length < MIN_PASSWORD_LENGTH) return { level: 'weak', value: Math.min(value, 0.3), hint: `Use at least ${MIN_PASSWORD_LENGTH} characters.` };
    if (b < MEDIUM_BITS) return { level: 'weak', value, hint: 'Too easy to guess. Make it longer, or mix words, digits and symbols.' };
    if (b < STRONG_BITS) return { level: 'medium', value, hint: 'Good. A few more characters or a symbol make it strong.' };
    return { level: 'strong', value: 1, hint: '' };
}

/** New passwords must be at least medium. */
export function isAcceptablePassword(pw: string, userInputs: string[] = []): boolean {
    return passwordStrength(pw, userInputs).level !== 'weak';
}
