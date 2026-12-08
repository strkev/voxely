/**
 * Minimal replacement for the subset of framer-motion that Voxely uses:
 * `motion.<tag>` with initial / animate / exit / transition, keyframe arrays,
 * infinite repeats, spring approximation and <AnimatePresence>.
 *
 * Built on the Web Animations API – no dependency, CSP-compatible (styles are
 * applied through the CSSOM, never as inline style attributes).
 */
import { createContext, h, toChildArray, type ComponentChildren, type CSSProperties, type HTMLAttributes, type JSX, type VNode } from 'preact';
import { forwardRef, useContext, useEffect, useLayoutEffect, useRef, useState } from 'preact/compat';

type Value = number | string;
type TargetValue = Value | Value[];

export interface Transition {
    duration?: number;
    delay?: number;
    ease?: string | number[];
    type?: 'spring' | 'tween' | 'inertia';
    damping?: number;
    stiffness?: number;
    mass?: number;
    repeat?: number;
    repeatType?: 'loop' | 'reverse' | 'mirror';
    repeatDelay?: number;
}

export type Target = { [key: string]: TargetValue | Transition | undefined; transition?: Transition };

type MotionProps = Omit<HTMLAttributes<HTMLElement>, 'style'> & {
    initial?: Target | false;
    animate?: Target;
    exit?: Target;
    transition?: Transition;
    style?: CSSProperties & Record<string, Value | undefined>;
    className?: string;
    children?: ComponentChildren;
};

const TRANSFORM_KEYS = ['x', 'y', 'scale', 'scaleX', 'scaleY', 'rotate'] as const;

function unit(key: string, v: Value): string {
    if (typeof v === 'string') return v;
    if (key === 'rotate') return `${v}deg`;
    if (key === 'scale' || key === 'scaleX' || key === 'scaleY' || key === 'opacity') return String(v);
    return `${v}px`;
}

function toTransform(frame: Record<string, Value | undefined>): string | undefined {
    const parts: string[] = [];
    if (frame.x !== undefined) parts.push(`translateX(${unit('x', frame.x)})`);
    if (frame.y !== undefined) parts.push(`translateY(${unit('y', frame.y)})`);
    if (frame.scale !== undefined) parts.push(`scale(${frame.scale})`);
    if (frame.scaleX !== undefined) parts.push(`scaleX(${frame.scaleX})`);
    if (frame.scaleY !== undefined) parts.push(`scaleY(${frame.scaleY})`);
    if (frame.rotate !== undefined) parts.push(`rotate(${unit('rotate', frame.rotate)})`);
    return parts.length ? parts.join(' ') : undefined;
}

function toCSS(frame: Record<string, Value | undefined>): Keyframe {
    const css: Keyframe = {};
    for (const [k, v] of Object.entries(frame)) {
        if (v === undefined || (TRANSFORM_KEYS as readonly string[]).includes(k)) continue;
        css[k] = unit(k, v);
    }
    const t = toTransform(frame);
    if (t) css.transform = t;
    return css;
}

function splitTarget(t?: Target | false): { values: Record<string, TargetValue>; transition?: Transition } {
    if (!t) return { values: {} };
    const { transition, ...rest } = t;
    return { values: rest as Record<string, TargetValue>, transition };
}

const EASE: Record<string, string> = {
    linear: 'linear', easeIn: 'ease-in', easeOut: 'ease-out', easeInOut: 'ease-in-out',
    circIn: 'cubic-bezier(0.55,0,1,0.45)', circOut: 'cubic-bezier(0,0.55,0.45,1)',
    backOut: 'cubic-bezier(0.34,1.56,0.64,1)', anticipate: 'cubic-bezier(0.36,0,0.66,-0.56)',
};

function timing(tr: Transition | undefined, hasTransform: boolean): KeyframeAnimationOptions {
    const t = tr ?? {};
    let duration = t.duration;
    let easing = Array.isArray(t.ease) ? `cubic-bezier(${t.ease.join(',')})` : t.ease ? EASE[t.ease] ?? t.ease : undefined;
    const isSpring = t.type === 'spring' || (t.type === undefined && t.duration === undefined && hasTransform && t.repeat === undefined);
    if (isSpring) {
        const stiffness = t.stiffness ?? 100;
        const damping = t.damping ?? 10;
        const mass = t.mass ?? 1;
        const omega = Math.sqrt(stiffness / mass);
        const zeta = damping / (2 * Math.sqrt(stiffness * mass));
        duration = duration ?? Math.min(1.2, Math.max(0.25, 4 / (Math.max(zeta, 0.1) * omega)));
        easing = easing ?? (zeta < 0.7 ? 'cubic-bezier(0.34,1.4,0.64,1)' : 'cubic-bezier(0.22,1,0.36,1)');
    }
    return {
        duration: (duration ?? 0.3) * 1000,
        delay: (t.delay ?? 0) * 1000,
        easing: easing ?? 'cubic-bezier(0.25,0.1,0.25,1)',
        iterations: t.repeat === undefined ? 1 : t.repeat === Infinity ? Infinity : t.repeat + 1,
        direction: t.repeatType === 'reverse' || t.repeatType === 'mirror' ? 'alternate' : 'normal',
        endDelay: (t.repeatDelay ?? 0) * 1000,
        fill: 'both',
    };
}

/** Builds keyframes from the current committed values to a target. */
function buildFrames(from: Record<string, Value>, to: Record<string, TargetValue>): Keyframe[] {
    const keys = new Set([...Object.keys(to)]);
    let steps = 2;
    for (const k of keys) {
        const v = to[k];
        if (Array.isArray(v)) steps = Math.max(steps, v.length);
    }
    const frames: Record<string, Value | undefined>[] = Array.from({ length: steps }, () => ({}));
    // carry along transform keys that are not animated so the transform string stays complete
    for (const k of TRANSFORM_KEYS) {
        if (!keys.has(k) && from[k] !== undefined) frames.forEach(f => (f[k] = from[k]));
    }
    for (const k of keys) {
        const v = to[k];
        if (Array.isArray(v)) {
            for (let i = 0; i < steps; i++) frames[i][k] = v[Math.min(i, v.length - 1)];
        } else {
            frames[0][k] = from[k] ?? v;
            for (let i = 1; i < steps; i++) frames[i][k] = v;
        }
    }
    return frames.map(toCSS);
}

function finalValues(to: Record<string, TargetValue>): Record<string, Value> {
    const out: Record<string, Value> = {};
    for (const [k, v] of Object.entries(to)) out[k] = Array.isArray(v) ? v[v.length - 1] : v;
    return out;
}

/**
 * Writes styles through the CSSOM. Never use Animation.commitStyles(): Safari
 * implements it as a write to the `style` attribute, which the strict CSP
 * (no 'unsafe-inline') blocks – the animation is then cancelled and the
 * element jumps back to its initial state (e.g. an invisible dialog).
 */
function applyStyles(el: HTMLElement, css: Keyframe) {
    for (const [k, v] of Object.entries(css)) {
        if (v === undefined || v === null || k === 'offset' || k === 'easing' || k === 'composite') continue;
        el.style.setProperty(k === 'transform' ? k : k.replace(/[A-Z]/g, m => '-' + m.toLowerCase()), String(v));
    }
}

/** Freezes the currently animated values of an interrupted animation. */
function freeze(el: HTMLElement, frames: Keyframe[]) {
    const cs = getComputedStyle(el);
    const css: Keyframe = {};
    for (const k of new Set(frames.flatMap(f => Object.keys(f)))) {
        if (k === 'offset' || k === 'easing' || k === 'composite') continue;
        css[k] = cs.getPropertyValue(k === 'transform' ? k : k.replace(/[A-Z]/g, m => '-' + m.toLowerCase()));
    }
    applyStyles(el, css);
}

// ── Presence ─────────────────────────────────────────────────────────────────

interface PresenceCtx {
    exiting: boolean;
    register: () => () => void;
    initial: boolean;
}
const PresenceContext = createContext<PresenceCtx | null>(null);

function createMotion(tag: string) {
    return forwardRef<HTMLElement, MotionProps>(function Motion(
        { initial, animate, exit, transition, style, children, ...rest },
        ref,
    ) {
        const elRef = useRef<HTMLElement | null>(null);
        const current = useRef<Record<string, Value>>({});
        const anim = useRef<Animation | null>(null);
        const animFrames = useRef<Keyframe[]>([]);
        const presence = useContext(PresenceContext);
        const mounted = useRef(false);

        const setRef = (el: HTMLElement | null) => {
            elRef.current = el;
            if (typeof ref === 'function') ref(el);
            else if (ref) (ref as { current: HTMLElement | null }).current = el;
        };

        const run = (target: Target | undefined, onDone?: () => void) => {
            const el = elRef.current;
            if (!el || !target || typeof el.animate !== 'function') {
                onDone?.();
                return;
            }
            const { values, transition: own } = splitTarget(target);
            if (Object.keys(values).length === 0) {
                onDone?.();
                return;
            }
            const tr = { ...transition, ...own };
            const hasTransform = Object.keys(values).some(k => (TRANSFORM_KEYS as readonly string[]).includes(k));
            const frames = buildFrames(current.current, values);
            const opts = timing(tr, hasTransform);
            if (anim.current) {
                freeze(el, animFrames.current);
                anim.current.cancel();
            }
            const a = el.animate(frames, opts);
            anim.current = a;
            animFrames.current = frames;
            current.current = { ...current.current, ...finalValues(values) };
            if (opts.iterations !== Infinity) {
                a.onfinish = () => {
                    if (anim.current !== a) return;
                    applyStyles(el, toCSS(current.current));
                    a.cancel();
                    anim.current = null;
                    onDone?.();
                };
            }
        };

        // Mount: jump to `initial`, then animate to `animate`.
        useLayoutEffect(() => {
            const el = elRef.current;
            const skipInitial = initial === false || (presence && !presence.initial && !mounted.current && initial === undefined);
            if (el && initial && !skipInitial) {
                const { values } = splitTarget(initial);
                current.current = finalValues(values);
                applyStyles(el, toCSS(current.current));
            } else if (el && animate && initial === false) {
                const { values } = splitTarget(animate);
                current.current = finalValues(values);
                applyStyles(el, toCSS(current.current));
            }
            mounted.current = true;
            return () => anim.current?.cancel();
            // eslint-disable-next-line react-hooks/exhaustive-deps
        }, []);

        const animateKey = JSON.stringify(animate ?? null);
        useEffect(() => {
            if (presence?.exiting) return;
            if (initial === false && !mounted.current) return;
            run(animate);
            // eslint-disable-next-line react-hooks/exhaustive-deps
        }, [animateKey]);

        // Exit animation when an AnimatePresence ancestor removes us.
        const exiting = presence?.exiting ?? false;
        useEffect(() => {
            if (!exiting || !presence) return;
            const done = presence.register();
            if (exit) run(exit, done);
            else done();
            // eslint-disable-next-line react-hooks/exhaustive-deps
        }, [exiting]);

        return h(tag, { ...rest, ref: setRef, style }, children);
    });
}

type MotionComponent = ReturnType<typeof createMotion>;
const cache = new Map<string, MotionComponent>();

export const motion = new Proxy({} as Record<string, MotionComponent>, {
    get(_t, tag: string) {
        let c = cache.get(tag);
        if (!c) {
            c = createMotion(tag);
            cache.set(tag, c);
        }
        return c;
    },
}) as Record<keyof JSX.IntrinsicElements, MotionComponent>;

// ── AnimatePresence ──────────────────────────────────────────────────────────

interface Entry {
    key: string;
    vnode: VNode;
    exiting: boolean;
}

function keyOf(v: VNode, i: number): string {
    return v.key != null ? String(v.key) : `__${i}`;
}

function PresenceItem({ entry, initial, onExited }: { entry: Entry; initial: boolean; onExited: (k: string) => void }) {
    const pending = useRef(0);
    const started = useRef(false);
    const ctx = useRef<PresenceCtx>({ exiting: false, initial, register: () => () => {} });
    ctx.current = {
        exiting: entry.exiting,
        initial,
        register: () => {
            pending.current++;
            let called = false;
            return () => {
                if (called) return;
                called = true;
                pending.current--;
                if (pending.current <= 0) onExited(entry.key);
            };
        },
    };
    useEffect(() => {
        if (!entry.exiting || started.current) return;
        started.current = true;
        // If no motion child registered an exit animation, remove right away.
        const t = setTimeout(() => {
            if (pending.current <= 0) onExited(entry.key);
        }, 0);
        return () => clearTimeout(t);
    }, [entry.exiting, entry.key, onExited]);
    return <PresenceContext.Provider value={{ ...ctx.current }}>{entry.vnode}</PresenceContext.Provider>;
}

export function AnimatePresence({
    children,
    mode = 'sync',
    initial = true,
}: {
    children?: ComponentChildren;
    mode?: 'sync' | 'wait' | 'popLayout';
    initial?: boolean;
}) {
    const firstRender = useRef(true);
    const [, force] = useState(0);
    const entries = useRef<Entry[]>([]);

    const incoming = toChildArray(children).filter((c): c is VNode => typeof c === 'object' && c !== null);
    const incomingKeys = incoming.map(keyOf);

    // Reconcile: keep exiting entries, update present ones, append new ones.
    const next: Entry[] = [];
    const seen = new Set<string>();
    for (const e of entries.current) {
        const idx = incomingKeys.indexOf(e.key);
        if (idx >= 0) {
            next.push({ key: e.key, vnode: incoming[idx], exiting: false });
            seen.add(e.key);
        } else {
            next.push({ ...e, exiting: true });
        }
    }
    const anyExiting = next.some(e => e.exiting);
    incoming.forEach((v, i) => {
        const k = incomingKeys[i];
        if (seen.has(k)) return;
        if (mode === 'wait' && anyExiting) return; // render after exit completes
        next.push({ key: k, vnode: v, exiting: false });
    });
    entries.current = next;

    const allowInitial = initial || !firstRender.current;
    useEffect(() => {
        firstRender.current = false;
    }, []);

    const onExited = useRef((key: string) => {
        entries.current = entries.current.filter(e => !(e.key === key && e.exiting));
        force(n => n + 1);
    }).current;

    return (
        <>
            {next.map(e => (
                <PresenceItem key={e.key} entry={e} initial={allowInitial} onExited={onExited} />
            ))}
        </>
    );
}
