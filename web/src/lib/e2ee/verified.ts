/**
 * Remembered safety-number checks ("trust on first verify").
 *
 * After you compare a safety number with someone and mark it as verified,
 * this device remembers their public key. If that person later shows up with
 * a different key, the room warns you: it may be a new browser or device –
 * or someone (even the server) sitting in the middle of the key exchange.
 *
 * Stored per device in localStorage, separately for each signed-in account.
 * Nothing about it is sent to the server.
 */

export type Verification = 'verified' | 'changed' | 'unverified';

const STORAGE_KEY = 'voxely.verified-keys.v1';
/** Keys remembered per contact (one per browser/device they use). */
const MAX_KEYS_PER_USER = 10;

type Store = Record<string, string[]>; // "<me>:<them>" → verified public keys (base64)

let cache: Store | null = null;
const listeners = new Set<() => void>();
let version = 0;

function load(): Store {
    if (cache) return cache;
    try {
        const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}');
        cache = parsed && typeof parsed === 'object' ? (parsed as Store) : {};
    } catch {
        cache = {};
    }
    return cache;
}

function save(next: Store) {
    cache = next;
    version++;
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
        /* storage full or disabled: keep it for this session */
    }
    listeners.forEach(l => l());
}

// Another tab verified someone: pick it up.
if (typeof window !== 'undefined') {
    window.addEventListener('storage', e => {
        if (e.key !== STORAGE_KEY) return;
        cache = null;
        version++;
        listeners.forEach(l => l());
    });
}

const slot = (me: string, them: string) => `${me}:${them}`;

export function verificationOf(me: string, them: string, publicKey: string): Verification {
    const keys = load()[slot(me, them)];
    if (!keys || keys.length === 0) return 'unverified';
    return keys.includes(publicKey) ? 'verified' : 'changed';
}

export function markVerified(me: string, them: string, publicKey: string) {
    const store = { ...load() };
    const keys = (store[slot(me, them)] ?? []).filter(k => k !== publicKey);
    store[slot(me, them)] = [...keys, publicKey].slice(-MAX_KEYS_PER_USER);
    save(store);
}

/** Forgets one key (or, without a key, everything verified for that person). */
export function forgetVerified(me: string, them: string, publicKey?: string) {
    const store = { ...load() };
    const keys = publicKey ? (store[slot(me, them)] ?? []).filter(k => k !== publicKey) : [];
    if (keys.length) store[slot(me, them)] = keys;
    else delete store[slot(me, them)];
    save(store);
}

/** For useSyncExternalStore: re-render when verifications change. */
export function subscribeVerified(l: () => void) {
    listeners.add(l);
    return () => listeners.delete(l);
}
export function verifiedVersion() {
    return version;
}
