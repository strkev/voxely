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

(globalThis as Record<string, unknown>).indexedDB = {
    open(name: string) {
        const req: Record<string, unknown> & { onupgradeneeded?: () => void; onsuccess?: () => void } = {};
        queueMicrotask(() => {
            const fresh = !databases.has(name);
            if (fresh) databases.set(name, new Map());
            const stores = databases.get(name)!;
            req.result = {
                createObjectStore: (s: string) => stores.set(s, new Map()),
                close: () => {},
                transaction(store: string) {
                    const tx: { oncomplete?: () => void; objectStore: () => unknown } = {
                        objectStore: () => {
                            const s = stores.get(store)!;
                            const done = <T>(fn: () => T) => {
                                const r = request(fn);
                                queueMicrotask(() => queueMicrotask(() => tx.oncomplete?.()));
                                return r;
                            };
                            return {
                                get: (k: IDBValidKey) => done(() => s.get(k)),
                                put: (v: unknown, k: IDBValidKey) => done(() => (s.set(k, v), k)),
                                delete: (k: IDBValidKey) => done(() => void s.delete(k)),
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
