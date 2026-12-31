/**
 * Password-derived account credentials.
 *
 * The password never leaves the browser. It is stretched here with Argon2id
 * (Go → WebAssembly in a worker, same code as the server) and split with HKDF:
 *
 *   stretched = Argon2id(password, salt, params)       salt + params from the server
 *   loginKey  = HKDF(stretched, "voxely/v1/login")      → sent instead of the password
 *   wrapKey   = HKDF(stretched, "voxely/v1/key-backup") → never leaves the browser
 *
 * The account has two key pairs (ECDH for receiving keys, ECDSA for signing
 * its devices) plus a symmetric vault key. Their private halves are encrypted
 * with wrapKey and stored on the server as the key backup, so any device that
 * knows the password gets them back – independent of browser storage. The
 * server cannot open the backup.
 *
 * Accounts from before this ("legacy") are upgraded on their next login:
 * the browser sends the password one last time together with the upgrade.
 */
import { api, type ApiResult } from '@/lib/api';
import { b64, idb, unb64 } from './identity';
import { logger } from '@/lib/log';

const log = logger('account');

declare const __KDF_WORKER_URL__: string;

export interface KdfParams {
    salt: string;
    memory: number; // KiB
    time: number;
    threads: number;
}

/** What a current browser uses for new passwords (also see handlers_kdf.go). */
export const DEFAULT_KDF = { memory: 64 * 1024, time: 3, threads: 1 } as const;

const BACKUP_VERSION = 1;
const BACKUP_AAD = new TextEncoder().encode('voxely/v1/account-backup');
const LOCAL_ID = 'account-v1';

// ── Argon2id in a worker ─────────────────────────────────────────────────────

let worker: Worker | null = null;
let idleTimer: ReturnType<typeof setTimeout> | undefined;
let seq = 0;
const pending = new Map<number, { resolve: (k: Uint8Array) => void; reject: (e: Error) => void }>();

function getWorker(): Worker {
    if (!worker) {
        worker = new Worker(__KDF_WORKER_URL__);
        worker.onmessage = (e: MessageEvent<{ id: number; key?: Uint8Array; error?: string }>) => {
            const p = pending.get(e.data.id);
            if (!p) return;
            pending.delete(e.data.id);
            if (e.data.key) p.resolve(e.data.key);
            else p.reject(new Error(e.data.error || 'Key derivation failed'));
        };
        worker.onerror = () => {
            pending.forEach(p => p.reject(new Error('Key derivation failed')));
            pending.clear();
            worker?.terminate();
            worker = null;
        };
    }
    // Argon2id holds 64 MiB: release the worker when it is not needed.
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
        if (pending.size === 0) {
            worker?.terminate();
            worker = null;
        }
    }, 30_000);
    return worker;
}

function argon2id(password: string, kdf: KdfParams): Promise<Uint8Array> {
    // Parameters come from the server: refuse anything a phone could not handle
    // or that is weaker than the OWASP minimum.
    if (kdf.memory < 19 * 1024 || kdf.memory > 256 * 1024 || kdf.time < 1 || kdf.time > 10 || kdf.threads < 1 || kdf.threads > 4) {
        return Promise.reject(new Error('Unsupported key derivation parameters'));
    }
    const id = ++seq;
    return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        getWorker().postMessage({
            id,
            // NFC: the same password typed on different keyboards gives the same bytes.
            password: new TextEncoder().encode(password.normalize('NFC')),
            salt: unb64(kdf.salt),
            time: kdf.time,
            memory: kdf.memory,
            threads: kdf.threads,
        });
    });
}

/** Loads the Argon2id module early (e.g. when the login page opens). */
export function warmUpKdf() {
    try {
        getWorker();
    } catch {
        /* ignore: derivation will report it */
    }
}

interface Derived {
    loginKey: string;
    wrapKey: CryptoKey;
}

async function derive(password: string, kdf: KdfParams): Promise<Derived> {
    const stretched = await argon2id(password, kdf);
    const base = await crypto.subtle.importKey('raw', stretched as Uint8Array<ArrayBuffer>, 'HKDF', false, ['deriveBits', 'deriveKey']);
    stretched.fill(0);
    const enc = new TextEncoder();
    const hkdf = (info: string) => ({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: enc.encode(info) });
    const login = await crypto.subtle.deriveBits(hkdf('voxely/v1/login'), base, 256);
    const wrapKey = await crypto.subtle.deriveKey(hkdf('voxely/v1/key-backup'), base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    return { loginKey: b64(login), wrapKey };
}

// ── Account keys and backup ──────────────────────────────────────────────────

/** Serialized private account keys (inside the backup). */
interface AccountSecret {
    v: 1;
    ecdh: string; // PKCS#8
    sign: string; // PKCS#8
    vault: string; // raw AES-256
    ecdhPublic: string; // raw, 65 bytes
    signPublic: string;
}

async function generateSecret(): Promise<AccountSecret> {
    const ecdh = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
    const sign = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
    return {
        v: 1,
        ecdh: b64(await crypto.subtle.exportKey('pkcs8', ecdh.privateKey)),
        sign: b64(await crypto.subtle.exportKey('pkcs8', sign.privateKey)),
        vault: b64(crypto.getRandomValues(new Uint8Array(32))),
        ecdhPublic: b64(await crypto.subtle.exportKey('raw', ecdh.publicKey)),
        signPublic: b64(await crypto.subtle.exportKey('raw', sign.publicKey)),
    };
}

async function seal(wrapKey: CryptoKey, secret: AccountSecret): Promise<string> {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(
        await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: BACKUP_AAD }, wrapKey, new TextEncoder().encode(JSON.stringify(secret))),
    );
    const out = new Uint8Array(1 + iv.length + ct.length);
    out[0] = BACKUP_VERSION;
    out.set(iv, 1);
    out.set(ct, 1 + iv.length);
    return b64(out);
}

async function open(wrapKey: CryptoKey, backup: string): Promise<AccountSecret> {
    const raw = unb64(backup);
    if (raw[0] !== BACKUP_VERSION) throw new Error('Unknown key backup version');
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: raw.slice(1, 13), additionalData: BACKUP_AAD }, wrapKey, raw.slice(13));
    const s = JSON.parse(new TextDecoder().decode(pt)) as AccountSecret;
    if (s.v !== 1 || !s.ecdh || !s.sign || !s.vault) throw new Error('Invalid key backup');
    return s;
}

/** Account keys as kept on this device (non-extractable). */
export interface AccountKeys {
    userId: string;
    ecdh: CryptoKey;
    sign: CryptoKey;
    vault: CryptoKey;
    ecdhPublic: string;
    signPublic: string;
}

async function storeLocal(userId: string, s: AccountSecret): Promise<void> {
    const keys: AccountKeys = {
        userId,
        ecdh: await crypto.subtle.importKey('pkcs8', unb64(s.ecdh), { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']),
        sign: await crypto.subtle.importKey('pkcs8', unb64(s.sign), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']),
        vault: await crypto.subtle.importKey('raw', unb64(s.vault), 'AES-GCM', false, ['encrypt', 'decrypt']),
        ecdhPublic: s.ecdhPublic,
        signPublic: s.signPublic,
    };
    try {
        await idb('readwrite', st => st.put(keys, LOCAL_ID));
    } catch {
        /* private mode: the keys come back with the next login */
    }
}

/** The account keys on this device, or null (then the next login restores them). */
export async function getAccountKeys(userId: string): Promise<AccountKeys | null> {
    try {
        const k = await idb<AccountKeys | undefined>('readonly', st => st.get(LOCAL_ID));
        return k && k.userId === userId ? k : null;
    } catch {
        return null;
    }
}

/** Removes the account keys from this device (logout, account deletion). */
export async function forgetAccountKeys(): Promise<void> {
    try {
        await idb('readwrite', st => st.delete(LOCAL_ID));
    } catch {
        /* ignore */
    }
}

// ── Flows ────────────────────────────────────────────────────────────────────

interface Prelogin {
    legacy: boolean;
    kdf?: KdfParams;
}

async function prelogin(name: string): Promise<Prelogin> {
    const r = await api<Prelogin>('/api/auth/prelogin', { body: { name } });
    if (!r.ok) throw new Error(r.data.error || 'Could not reach the server');
    return r.data;
}

/** A key for a password that is not the account's (a chat backup file). */
export async function filePasswordKey(password: string, kdf: KdfParams): Promise<CryptoKey> {
    const stretched = await argon2id(password, kdf);
    const base = await crypto.subtle.importKey('raw', stretched as Uint8Array<ArrayBuffer>, 'HKDF', false, ['deriveKey']);
    stretched.fill(0);
    return crypto.subtle.deriveKey(
        { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: new TextEncoder().encode('voxely/v1/chat-export') },
        base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
    );
}

/** Current parameters with a fresh salt. */
export function newKdf(): KdfParams {
    return { salt: b64(crypto.getRandomValues(new Uint8Array(16))), ...DEFAULT_KDF };
}

/** Fresh credentials for a password. Without `secret`, new account keys are made. */
async function credentialsFor(password: string, secret?: AccountSecret) {
    const kdf = newKdf();
    const d = await derive(password, kdf);
    const s = secret ?? (await generateSecret());
    return {
        loginKey: d.loginKey,
        secret: s,
        credentials: {
            kdf,
            keyBackup: await seal(d.wrapKey, s),
            // Public keys only when they are new (the server keeps the old ones otherwise).
            ...(secret ? {} : { ecdhPublic: s.ecdhPublic, signPublic: s.signPublic }),
        },
    };
}

function failure<T>(error: string): ApiResult<T> {
    return { ok: false, status: 0, data: { error } as T & { error?: string } };
}

type UserResult = { user: { id: string; name: string; avatarColor: string } };

/** Signs in; upgrades legacy accounts on the way and restores the account keys. */
export async function loginWithPassword(name: string, password: string): Promise<ApiResult<UserResult>> {
    let pre: Prelogin;
    try {
        pre = await prelogin(name);
    } catch (e) {
        return failure((e as Error).message);
    }
    try {
        if (pre.legacy || !pre.kdf) {
            const up = await credentialsFor(password);
            const r = await api<UserResult & { upgraded?: boolean }>('/api/auth/login', {
                body: { name, password, upgrade: { loginKey: up.loginKey, ...up.credentials } },
            });
            if (r.ok && r.data.upgraded) await storeLocal(r.data.user.id, up.secret);
            return r;
        }
        const d = await derive(password, pre.kdf);
        const r = await api<UserResult & { keyBackup?: string }>('/api/auth/login', { body: { name, password: d.loginKey } });
        if (r.ok && r.data.keyBackup) {
            try {
                await storeLocal(r.data.user.id, await open(d.wrapKey, r.data.keyBackup));
            } catch (e) {
                log.warn('could not open key backup', e);
            }
        }
        return r;
    } catch (e) {
        log.error('login', e);
        return failure('Could not sign in securely. Please reload the page and try again.');
    }
}

/** Creates an account with browser-side credentials. */
export async function registerWithPassword(name: string, password: string, inviteCode: string): Promise<ApiResult<UserResult>> {
    try {
        const up = await credentialsFor(password);
        const r = await api<UserResult>('/api/auth/register', {
            body: { name, password: up.loginKey, inviteCode, credentials: up.credentials },
        });
        if (r.ok) await storeLocal(r.data.user.id, up.secret);
        return r;
    } catch (e) {
        log.error('register', e);
        return failure('Could not create the account securely. Please reload the page and try again.');
    }
}

/**
 * Sets a new password with a reset link. The old account keys cannot be opened
 * without the old password, so the account gets new ones: earlier group chats
 * stay unreadable.
 */
export async function resetPassword(token: string, password: string): Promise<ApiResult<UserResult>> {
    try {
        const up = await credentialsFor(password);
        const r = await api<UserResult>('/api/auth/reset', { body: { token, password: up.loginKey, credentials: up.credentials } });
        if (r.ok) await storeLocal(r.data.user.id, up.secret);
        return r;
    } catch (e) {
        log.error('reset password', e);
        return failure('Could not set the password securely. Please reload the page and try again.');
    }
}

/** What to send as `password` to confirm an action (delete account, admin actions). */
export async function passwordProof(name: string, password: string): Promise<string> {
    const pre = await prelogin(name);
    if (pre.legacy || !pre.kdf) return password;
    return (await derive(password, pre.kdf)).loginKey;
}

/**
 * Fields for PATCH /api/auth/me that change the password. The account keys are
 * re-encrypted for the new password (legacy accounts get theirs now).
 * Returns an error message instead when the current password is wrong.
 */
export async function passwordChange(
    name: string,
    current: string,
    next: string,
): Promise<{ fields: Record<string, unknown>; commit: (userId: string) => Promise<void> } | { error: string }> {
    const pre = await prelogin(name);
    if (pre.legacy || !pre.kdf) {
        const up = await credentialsFor(next);
        return {
            fields: { currentPassword: current, newPassword: up.loginKey, credentials: up.credentials },
            commit: userId => storeLocal(userId, up.secret),
        };
    }
    const old = await derive(current, pre.kdf);
    const r = await api<{ keyBackup: string | null }>('/api/auth/key-backup', { body: { password: old.loginKey } });
    if (!r.ok) return { error: r.status === 401 ? 'Current password is incorrect' : r.data.error || 'Could not change the password' };
    let secret: AccountSecret | undefined;
    if (r.data.keyBackup) {
        try {
            secret = await open(old.wrapKey, r.data.keyBackup);
        } catch {
            return { error: 'Your account keys could not be opened. Please sign in again and retry.' };
        }
    }
    const up = await credentialsFor(next, secret);
    return {
        fields: { currentPassword: old.loginKey, newPassword: up.loginKey, credentials: up.credentials },
        commit: userId => storeLocal(userId, up.secret),
    };
}
