/**
 * Tiny state store with the same API surface as the subset of zustand that
 * Voxely uses: `create`, `persist`, `useShallow`, `getState`/`setState`/
 * `subscribe`. Around 100 lines instead of a dependency.
 */
import { useRef, useSyncExternalStore } from 'preact/compat';

type SetState<T> = (partial: Partial<T> | ((state: T) => Partial<T>), replace?: boolean) => void;
type GetState<T> = () => T;
type Listener<T> = (state: T, prev: T) => void;

export interface StoreApi<T> {
    getState: GetState<T>;
    setState: SetState<T>;
    subscribe: (listener: Listener<T>) => () => void;
}

export type StateCreator<T> = (set: SetState<T>, get: GetState<T>, api: StoreApi<T>) => T;

export interface UseBoundStore<T> extends StoreApi<T> {
    (): T;
    <U>(selector: (state: T) => U): U;
}

function createStoreImpl<T>(init: StateCreator<T>): StoreApi<T> {
    let state: T;
    const listeners = new Set<Listener<T>>();
    const api: StoreApi<T> = {
        getState: () => state,
        setState: (partial, replace) => {
            const next = typeof partial === 'function' ? (partial as (s: T) => Partial<T>)(state) : partial;
            if (Object.is(next, state)) return;
            const prev = state;
            state = replace ? (next as T) : Object.assign({}, state, next);
            listeners.forEach(l => l(state, prev));
        },
        subscribe: listener => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
    };
    state = init(api.setState, api.getState, api);
    return api;
}

const identity = <T,>(s: T) => s;

function bind<T>(api: StoreApi<T>): UseBoundStore<T> {
    function useStore<U>(selector: (state: T) => U = identity as (s: T) => U): U {
        return useSyncExternalStore(api.subscribe, () => selector(api.getState()));
    }
    return Object.assign(useStore, api) as UseBoundStore<T>;
}

export function create<T>(): (init: StateCreator<T>) => UseBoundStore<T>;
export function create<T>(init: StateCreator<T>): UseBoundStore<T>;
export function create<T>(init?: StateCreator<T>) {
    if (init) return bind(createStoreImpl(init));
    return (i: StateCreator<T>) => bind(createStoreImpl(i));
}

/** Shallow-compare selector results so that object selectors do not re-render on every change. */
export function useShallow<S, U>(selector: (state: S) => U): (state: S) => U {
    const prev = useRef<U | undefined>(undefined);
    return (state: S) => {
        const next = selector(state);
        return shallowEqual(prev.current, next) ? (prev.current as U) : (prev.current = next);
    };
}

function shallowEqual(a: unknown, b: unknown): boolean {
    if (Object.is(a, b)) return true;
    if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
    const ka = Object.keys(a as object);
    if (ka.length !== Object.keys(b as object).length) return false;
    return ka.every(k => Object.is((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

interface PersistOptions<T> {
    name: string;
    /** Schema version of the stored state (default 0). */
    version?: number;
    /** Upgrades state stored by an older version (called once, before it is applied). */
    migrate?: (state: Partial<T>, storedVersion: number) => Partial<T>;
    onRehydrateStorage?: () => ((state: T | undefined) => void) | void;
}

/** A dragged slider changes state many times a second; writing it all each time makes it stutter. */
const SAVE_DELAY = 300;

/**
 * Persists all non-function fields to localStorage (client-side preferences
 * only – never secrets), shortly after a change and at once when the page goes
 * away.
 */
export function persist<T>(init: StateCreator<T>, options: PersistOptions<T>): StateCreator<T> {
    return (set, get, api) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const initial = init(
            (partial, replace) => {
                set(partial, replace);
                timer ??= setTimeout(save, SAVE_DELAY);
            },
            get,
            api,
        );
        function save() {
            clearTimeout(timer);
            timer = undefined;
            try {
                const state = get() as Record<string, unknown>;
                const data: Record<string, unknown> = {};
                for (const [k, v] of Object.entries(state)) if (typeof v !== 'function') data[k] = v;
                localStorage.setItem(options.name, JSON.stringify({ state: data, version: options.version ?? 0 }));
            } catch { /* storage may be unavailable */ }
        }
        if (typeof document !== 'undefined') {
            const flush = () => {
                if (timer !== undefined) save();
            };
            window.addEventListener('pagehide', flush);
            // A phone may end a page in the background without another event.
            document.addEventListener('visibilitychange', () => document.hidden && flush());
        }
        const after = options.onRehydrateStorage?.();
        queueMicrotask(() => {
            try {
                const raw = localStorage.getItem(options.name);
                if (raw) {
                    const parsed = JSON.parse(raw) as { state?: Partial<T>; version?: number };
                    if (parsed && parsed.state && typeof parsed.state === 'object') {
                        const stored = typeof parsed.version === 'number' ? parsed.version : 0;
                        let state = parsed.state;
                        if (options.migrate && stored !== (options.version ?? 0)) state = options.migrate(state, stored);
                        set(state);
                        if (stored !== (options.version ?? 0)) save();
                    }
                }
            } catch { /* ignore corrupt storage */ }
            if (after) after(get());
        });
        return initial;
    };
}
