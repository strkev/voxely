/**
 * Per-device identity key (ECDH P-256).
 *
 * The private key is generated as non-extractable and stored in IndexedDB as a
 * CryptoKey object – it can be used by this origin but never read out, not even
 * by our own JavaScript. The public key is sent to room members via the server.
 */

import { openDatabase } from '@/lib/open-db';

const DB_NAME = 'voxely-e2ee';
const STORE = 'keys';
const KEY_ID = 'identity-v1';

export interface Identity {
    privateKey: CryptoKey;
    publicKey: CryptoKey;
    /** base64 of the 65-byte uncompressed point */
    publicKeyB64: string;
}

export function idb<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> {
    return openDatabase(DB_NAME, [STORE]).then(
        db =>
            new Promise<T>((resolve, reject) => {
                const tx = db.transaction(STORE, mode);
                const req = fn(tx.objectStore(STORE));
                req.onsuccess = () => resolve(req.result as T);
                req.onerror = () => reject(req.error);
                tx.oncomplete = () => db.close();
            }),
    );
}

export function b64(bytes: ArrayBuffer | Uint8Array): string {
    const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    let s = '';
    for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]);
    return btoa(s);
}

export function unb64(s: string): Uint8Array<ArrayBuffer> {
    const bin = atob(s);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
}

async function generate(): Promise<{ privateKey: CryptoKey; publicKey: CryptoKey }> {
    // extractable=false applies to the private key; public keys are always exportable.
    return crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']) as Promise<CryptoKeyPair>;
}

let cached: Promise<Identity> | null = null;

/** Returns this device's identity, creating it on first use. */
export function getIdentity(): Promise<Identity> {
    if (!cached) {
        cached = (async () => {
            let pair: { privateKey: CryptoKey; publicKey: CryptoKey } | undefined;
            try {
                pair = await idb<{ privateKey: CryptoKey; publicKey: CryptoKey } | undefined>('readonly', s => s.get(KEY_ID));
            } catch {
                pair = undefined;
            }
            if (!pair || !pair.privateKey || !pair.publicKey) {
                pair = await generate();
                try {
                    await idb('readwrite', s => s.put(pair, KEY_ID));
                } catch {
                    // Private mode / storage disabled: key lives for this tab only.
                }
            }
            const raw = await crypto.subtle.exportKey('raw', pair.publicKey);
            return { ...pair, publicKeyB64: b64(raw) };
        })();
        cached.catch(() => {
            cached = null;
        });
    }
    return cached;
}

let guest: Promise<Identity> | null = null;

/** A guest's identity: for this visit only, kept in memory and never stored. */
export function getGuestIdentity(): Promise<Identity> {
    guest ??= generate().then(async pair => ({ ...pair, publicKeyB64: b64(await crypto.subtle.exportKey('raw', pair.publicKey)) }));
    return guest;
}

export function forgetGuestIdentity() {
    guest = null;
}

/** Deletes the identity (e.g. on account deletion). */
export async function resetIdentity(): Promise<void> {
    cached = null;
    try {
        await idb('readwrite', s => s.delete(KEY_ID));
    } catch {
        /* ignore */
    }
}

export function importPublicKey(b64Key: string): Promise<CryptoKey> {
    const raw = unb64(b64Key);
    if (raw.length !== 65 || raw[0] !== 0x04) return Promise.reject(new Error('invalid public key'));
    return crypto.subtle.importKey('raw', raw, { name: 'ECDH', namedCurve: 'P-256' }, true, []);
}

/**
 * Safety number for a pair of public keys: 60 digits in 12 groups of 5,
 * identical on both sides. Users compare it out of band to rule out a
 * man-in-the-middle (e.g. a compromised server swapping keys).
 */
export async function safetyNumber(a: string, b: string): Promise<string> {
    return digitGroups(await stretch('voxely-safety-v1|', [a, b].sort().map(unb64)));
}

/** Hash of some keys, iterated to make brute-forcing colliding keys expensive. */
export async function stretch(label: string, keys: Uint8Array[]): Promise<Uint8Array> {
    let data = new Uint8Array([...new TextEncoder().encode(label), ...keys.flatMap(k => [...k])]);
    for (let i = 0; i < 1024; i++) {
        data = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
    }
    return data;
}

/** 32 bytes as 12 groups of 5 digits. */
export function digitGroups(data: Uint8Array): string {
    const groups: string[] = [];
    for (let i = 0; i < 12; i++) {
        const v = ((data[i * 2] << 16) | (data[i * 2 + 1] << 8) | data[(i * 2 + 2) % 32]) % 100000;
        groups.push(String(v).padStart(5, '0'));
    }
    return groups.join(' ');
}

/** Short fingerprint of a single key (for display next to a participant). */
export async function fingerprint(pub: string): Promise<string> {
    const h = new Uint8Array(await crypto.subtle.digest('SHA-256', unb64(pub)));
    return Array.from(h.slice(0, 8), x => x.toString(16).padStart(2, '0')).join('').toUpperCase().replace(/(.{4})(?=.)/g, '$1 ');
}
