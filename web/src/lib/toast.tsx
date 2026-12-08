/**
 * Small toast system replacing react-hot-toast (same call signatures as used
 * in Voxely: toast(), toast.success/error/custom/dismiss/remove, <Toaster/>).
 */
import type { ComponentChildren, JSX } from 'preact';
import { useEffect, useSyncExternalStore } from 'preact/compat';

export interface Toast {
    id: string;
    type: 'blank' | 'success' | 'error' | 'custom';
    message: ComponentChildren | ((t: Toast) => ComponentChildren);
    visible: boolean;
    duration: number;
    createdAt: number;
}

interface ToastOptions {
    id?: string;
    duration?: number;
    position?: string;
}

let toasts: Toast[] = [];
const listeners = new Set<() => void>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
let defaultDuration = 1500;
let limit = Infinity;

function emit() {
    listeners.forEach(l => l());
}

function setToasts(next: Toast[]) {
    toasts = next;
    emit();
}

function scheduleRemoval(id: string, delay: number) {
    clearTimeout(timers.get(id));
    timers.set(id, setTimeout(() => toast.dismiss(id), delay));
}

function add(type: Toast['type'], message: Toast['message'], opts: ToastOptions = {}): string {
    const id = opts.id ?? Math.random().toString(36).slice(2);
    const duration = opts.duration ?? (type === 'error' ? Math.max(defaultDuration, 4000) : defaultDuration);
    const t: Toast = { id, type, message, visible: true, duration, createdAt: Date.now() };
    let next = [...toasts.filter(x => x.id !== id), t];
    const visible = next.filter(x => x.visible);
    if (visible.length > limit) {
        const drop = new Set(visible.slice(0, visible.length - limit).map(x => x.id));
        next = next.filter(x => !drop.has(x.id));
    }
    setToasts(next);
    if (Number.isFinite(duration)) scheduleRemoval(id, duration);
    return id;
}

type ToastFn = ((message: ComponentChildren, opts?: ToastOptions) => string) & {
    success: (message: ComponentChildren, opts?: ToastOptions) => string;
    error: (message: ComponentChildren, opts?: ToastOptions) => string;
    custom: (render: (t: Toast) => ComponentChildren, opts?: ToastOptions) => string;
    dismiss: (id?: string) => void;
    remove: (id?: string) => void;
};

export const toast: ToastFn = Object.assign(
    (message: ComponentChildren, opts?: ToastOptions) => add('blank', message, opts),
    {
        success: (m: ComponentChildren, o?: ToastOptions) => add('success', m, o),
        error: (m: ComponentChildren, o?: ToastOptions) => add('error', m, o),
        custom: (r: (t: Toast) => ComponentChildren, o?: ToastOptions) => add('custom', r, o),
        dismiss: (id?: string) => {
            setToasts(toasts.map(t => (id === undefined || t.id === id ? { ...t, visible: false } : t)));
            // keep for the exit animation, then remove
            setTimeout(() => toast.remove(id), 250);
        },
        remove: (id?: string) => {
            if (id === undefined) {
                timers.forEach(clearTimeout);
                timers.clear();
                setToasts([]);
            } else {
                clearTimeout(timers.get(id));
                timers.delete(id);
                setToasts(toasts.filter(t => t.id !== id));
            }
        },
    },
);

export default toast;

function useToasts(): Toast[] {
    return useSyncExternalStore(
        l => {
            listeners.add(l);
            return () => listeners.delete(l);
        },
        () => toasts,
    );
}

const icon: Record<string, JSX.Element | null> = {
    success: (
        <span class="vx-toast-icon vx-toast-icon--success" aria-hidden="true">✓</span>
    ),
    error: (
        <span class="vx-toast-icon vx-toast-icon--error" aria-hidden="true">✕</span>
    ),
    blank: null,
};

export function Toaster({ duration = 1500, max = Infinity }: { duration?: number; max?: number }) {
    useEffect(() => {
        defaultDuration = duration;
        limit = max;
    }, [duration, max]);
    const list = useToasts();
    return (
        <div class="vx-toaster" aria-live="polite">
            {list.map(t => (
                <div key={t.id} class={`vx-toast-slot ${t.visible ? 'vx-toast-enter' : 'vx-toast-exit'}`}>
                    {t.type === 'custom' ? (
                        (t.message as (t: Toast) => ComponentChildren)(t)
                    ) : (
                        <div class="vx-toast" role="status">
                            {icon[t.type]}
                            <div class="vx-toast-message">{t.message as ComponentChildren}</div>
                        </div>
                    )}
                </div>
            ))}
        </div>
    );
}
