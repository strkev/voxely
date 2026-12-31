/**
 * Whether the account keys of the people in a chat are the ones we know
 * (safety numbers per friend).
 *
 * Chat keys are wrapped for the members' account keys, and those come from
 * the server. A hacked server could hand out its own keys instead. Two friends
 * who compare the safety number of their accounts once rule that out: from
 * then on this device sends nothing if the friend's keys are others, and does
 * not accept chat keys made with them, until the new number was checked.
 *
 * Who was never compared is only watched ("trust on first use"): the chat then
 * says that their keys changed, which also happens after a password reset.
 *
 * Kept per device in localStorage, separately for each signed-in account.
 * Nothing about it is sent to the server. (The numbers in a call are others:
 * they belong to one device, see verified.ts.)
 */
import type { AccountKeys } from './account';
import { digitGroups, stretch, unb64 } from './identity';

export type ContactState =
    /** Never compared. */
    | 'unverified'
    /** Never compared, and the keys changed since we first saw them. */
    | 'changed'
    | 'verified'
    /** Compared before, but these are other keys: nothing is sent. */
    | 'mismatch';

interface PublicKeys {
    ecdhPublic: string | null;
    signPublic: string | null;
}

interface Contact {
    /** Keys in use before (or since) the comparison: old chat keys stay readable. */
    seen: string[];
    current?: string;
    verified?: string;
    changed?: boolean;
}

const STORAGE_KEY = 'voxely.contact-keys.v1';
const MAX_SEEN = 20;

let cache: Record<string, Contact> | null = null;
let version = 0;
const listeners = new Set<() => void>();

function load(): Record<string, Contact> {
    if (cache) return cache;
    try {
        const v = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}');
        cache = v && typeof v === 'object' ? (v as Record<string, Contact>) : {};
    } catch {
        cache = {};
    }
    return cache;
}

function save(me: string, them: string, contact: Contact) {
    cache = { ...load(), [`${me}:${them}`]: { ...contact, seen: contact.seen.slice(-MAX_SEEN) } };
    version++;
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(cache));
    } catch {
        /* storage full or disabled: keep it for this session */
    }
    listeners.forEach(l => l());
}

if (typeof window !== 'undefined') {
    // Another tab compared someone.
    window.addEventListener?.('storage', e => {
        if (e.key !== STORAGE_KEY) return;
        cache = null;
        version++;
        listeners.forEach(l => l());
    });
}

const contactOf = (me: string, them: string): Contact => load()[`${me}:${them}`] ?? { seen: [] };

/** Both public keys of an account as one string; null for an account without keys. */
export const accountKey = (k: PublicKeys): string | null => (k.ecdhPublic && k.signPublic ? `${k.ecdhPublic}.${k.signPublic}` : null);

export function contactState(me: string, them: string, key: string | null): ContactState {
    const c = contactOf(me, them);
    if (c.verified) return key === c.verified ? 'verified' : 'mismatch';
    return c.changed ? 'changed' : 'unverified';
}

/** The keys the server names for a member right now. */
export function noteMember(me: string, them: string, key: string | null) {
    const c = contactOf(me, them);
    if (!key || c.verified || c.current === key) return;
    save(me, them, { seen: [...c.seen.filter(k => k !== key), key], current: key, changed: c.changed || !!c.current });
}

/** Whether chat keys that a member made with these keys may be used. */
export function acceptsMaker(me: string, them: string, key: string): boolean {
    const c = contactOf(me, them);
    if (c.seen.includes(key) || c.verified === key) return true;
    if (c.verified) return false;
    save(me, them, { ...c, seen: [...c.seen, key] });
    return true;
}

/** The numbers match. */
export function markContactVerified(me: string, them: string, key: string) {
    const c = contactOf(me, them);
    save(me, them, { seen: [...c.seen.filter(k => k !== key), key], current: key, verified: key });
}

/** Back to "never compared". */
export function forgetContact(me: string, them: string) {
    const c = contactOf(me, them);
    save(me, them, { seen: c.seen, current: c.current });
}

/** The hint about changed keys was read. */
export function acknowledgeChange(me: string, them: string) {
    const c = contactOf(me, them);
    if (c.changed) save(me, them, { ...c, changed: false });
}

export function subscribeContacts(l: () => void) {
    listeners.add(l);
    return () => void listeners.delete(l);
}
export const contactsVersion = () => version;

/**
 * Safety number of two accounts: 60 digits, the same for both. Our own keys
 * come from this device, never from the server.
 */
export async function accountSafetyNumber(me: AccountKeys, them: PublicKeys): Promise<string> {
    const theirs = accountKey(them);
    if (!theirs) throw new Error('No keys');
    const pair = [`${me.ecdhPublic}.${me.signPublic}`, theirs].sort().flatMap(k => k.split('.').map(unb64));
    return digitGroups(await stretch('voxely-account-safety-v1|', pair));
}
