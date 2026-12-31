/**
 * Browser APIs the encryption code needs that Node lacks: IndexedDB (a small
 * in-memory version), localStorage and the Argon2id Web Worker (runs the real
 * WebAssembly module from web/dist in this process). WebCrypto, fetch, atob
 * and btoa are Node's own. Imported first by every test file.
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

// ── IndexedDB ────────────────────────────────────────────────────────────────

type Stores = Map<string, Map<IDBValidKey, unknown>>;
let databases = new Map<string, Stores>();

/** Forgets everything stored, like opening the app on a new device. */
export function newDevice() {
    databases = new Map();
    storage.clear();
}

function request<T>(run: () => T) {
    const req: { result?: T; error?: unknown; onsuccess?: () => void; onerror?: () => void } = {};
    queueMicrotask(() => {
        try {
            req.result = run();
            req.onsuccess?.();
        } catch (e) {
            req.error = e;
            req.onerror?.();
        }
    });
    return req;
}

/** Makes writing fail, like a full disk or a private window. */
export const disk = { full: false, silent: false };

class KeyRange {
    constructor(readonly lower: string, readonly upper: string) {}
    static bound = (lower: string, upper: string) => new KeyRange(lower, upper);
    has = (k: IDBValidKey) => String(k) >= this.lower && String(k) <= this.upper;
}
(globalThis as Record<string, unknown>).IDBKeyRange = KeyRange;

(globalThis as Record<string, unknown>).indexedDB = {
    open(name: string) {
        const req: Record<string, unknown> & { onupgradeneeded?: () => void; onsuccess?: () => void } = {};
        if (disk.silent) return req; // as Chrome does at times (open-db.ts)
        queueMicrotask(() => {
            const fresh = !databases.has(name);
            if (fresh) databases.set(name, new Map());
            const stores = databases.get(name)!;
            req.result = {
                createObjectStore: (s: string) => stores.set(s, new Map()),
                close: () => {},
                transaction(_stores: string | string[], mode?: string) {
                    let open = 0;
                    const tx: { oncomplete?: () => void; onerror?: () => void; error?: unknown; objectStore: (s: string) => unknown } = {
                        objectStore: (name: string) => {
                            const s = stores.get(name)!;
                            const done = <T>(fn: () => T) => {
                                open++;
                                const r = request(fn);
                                // Complete once no request is left (a handler may add more).
                                setTimeout(() => {
                                    if (--open > 0) return;
                                    if (disk.full && mode === 'readwrite') {
                                        tx.error = new Error('QuotaExceededError');
                                        tx.onerror?.();
                                    } else tx.oncomplete?.();
                                });
                                return r;
                            };
                            const write = <T>(fn: () => T) => done(() => (disk.full ? undefined : fn()));
                            return {
                                get: (k: IDBValidKey) => done(() => s.get(k)),
                                getAll: (r: KeyRange) => done(() => [...s.entries()].filter(([k]) => r.has(k)).sort((x, y) => (String(x[0]) < String(y[0]) ? -1 : 1)).map(([, v]) => v)),
                                openCursor: (r?: KeyRange) => {
                                    const left = [...s.keys()].filter(k => !r || r.has(k)).sort((x, y) => (String(x) < String(y) ? -1 : 1));
                                    let req: { result?: unknown; onsuccess?: () => void } = {};
                                    const step = () => {
                                        const key = left.shift();
                                        return key === undefined ? null : { key, value: s.get(key), delete: () => write(() => s.delete(key)), continue: () => {
                                            const next = done(step) as typeof req;
                                            next.onsuccess = () => {
                                                req.result = next.result;
                                                req.onsuccess?.();
                                            };
                                        } };
                                    };
                                    return (req = done(step) as typeof req);
                                },
                                put: (v: unknown, k: IDBValidKey) => write(() => (s.set(k, structuredClone(v)), k)),
                                delete: (k: IDBValidKey | KeyRange) => write(() => {
                                    for (const key of [...s.keys()]) if (k instanceof KeyRange ? k.has(key) : key === k) s.delete(key);
                                }),
                            };
                        },
                    };
                    return tx;
                },
            };
            if (fresh) req.onupgradeneeded?.();
            req.onsuccess?.();
        });
        return req;
    },
};

/** Everything stored in IndexedDB, as one string (to look for plaintext). */
export function onDisk(name: string): string {
    return JSON.stringify([...(databases.get(name) ?? new Map<string, Map<IDBValidKey, unknown>>()).values()].flatMap(s => [...s.values()]));
}

/** Switches between several devices, each with its own storage. */
export function useDevice(d: { databases?: unknown }) {
    current.databases = databases;
    databases = (d.databases as typeof databases) ?? new Map();
    current = d;
    d.databases = databases;
}
let current: { databases?: unknown } = {};

// ── localStorage ─────────────────────────────────────────────────────────────

const storage = new Map<string, string>();
(globalThis as Record<string, unknown>).localStorage = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, String(v)),
    removeItem: (k: string) => void storage.delete(k),
    clear: () => storage.clear(),
};

// ── Argon2id worker ──────────────────────────────────────────────────────────

const dist = process.env.VOXELY_DIST;
let argon2: Promise<(...a: unknown[]) => Uint8Array> | null = null;

function loadArgon2(dir: string) {
    argon2 ??= (async () => {
        vm.runInThisContext(fs.readFileSync(path.join(dir, 'wasm_exec.js'), 'utf8'));
        const g = globalThis as unknown as { Go: new () => { importObject: WebAssembly.Imports; run(i: WebAssembly.Instance): Promise<void> }; voxelyArgon2id: (...a: unknown[]) => Uint8Array };
        const go = new g.Go();
        const { instance } = await WebAssembly.instantiate(fs.readFileSync(path.join(dir, 'argon2.wasm')), go.importObject);
        void go.run(instance);
        return g.voxelyArgon2id;
    })();
    return argon2;
}

/** Runs kdf.worker.js's job in this process (same module, same messages). */
class KdfWorker {
    onmessage: ((e: { data: unknown }) => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(url: string) {
        if (!dist) throw new Error('VOXELY_DIST is not set (run web/tests/run.sh)');
        this.dir = path.join(dist, path.dirname(url));
    }
    private dir: string;
    postMessage(m: { id: number; password: Uint8Array; salt: Uint8Array; time: number; memory: number; threads: number }) {
        loadArgon2(this.dir)
            .then(fn => this.onmessage?.({ data: { id: m.id, key: fn(m.password, m.salt, m.time, m.memory, m.threads) } }))
            .catch(err => this.onmessage?.({ data: { id: m.id, error: String(err?.message ?? err) } }));
    }
    terminate() {}
}
(globalThis as Record<string, unknown>).Worker = KdfWorker;
