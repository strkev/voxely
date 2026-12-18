import type { AccountKeys } from '@/lib/e2ee/account';
import type { Identity } from '@/lib/e2ee/identity';
import { b64 } from '@/lib/e2ee/identity';

/** Account keys as a signed-in browser holds them (private keys not extractable). */
export async function makeAccount(userId: string): Promise<AccountKeys> {
    const ecdh = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits'])) as CryptoKeyPair;
    const sign = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify'])) as CryptoKeyPair;
    return {
        userId,
        ecdh: ecdh.privateKey,
        sign: sign.privateKey,
        vault: await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']),
        ecdhPublic: b64(await crypto.subtle.exportKey('raw', ecdh.publicKey)),
        signPublic: b64(await crypto.subtle.exportKey('raw', sign.publicKey)),
    };
}

/** A per-device identity for room calls. */
export async function makeIdentity(): Promise<Identity> {
    const k = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits'])) as CryptoKeyPair;
    return { privateKey: k.privateKey, publicKey: k.publicKey, publicKeyB64: b64(await crypto.subtle.exportKey('raw', k.publicKey)) };
}

/** Flips one bit in the middle of a base64 blob. */
export function flipBit(s: string, at?: number): string {
    const bytes = Uint8Array.from(atob(s), c => c.charCodeAt(0));
    bytes[at ?? bytes.length >> 1] ^= 1;
    return b64(bytes);
}
