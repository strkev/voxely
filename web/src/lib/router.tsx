/**
 * Minimal client-side router (History API) replacing next/navigation and
 * next/link. Routes are matched in src/main.tsx.
 */
import { createContext, type ComponentChildren, type HTMLAttributes, type TargetedMouseEvent } from 'preact';
import { useContext, useEffect, useMemo, useState, useSyncExternalStore } from 'preact/compat';

type Listener = () => void;
const listeners = new Set<Listener>();

function notify() {
    listeners.forEach(l => l());
}

if (typeof window !== 'undefined') {
    window.addEventListener('popstate', notify);
}

function subscribe(l: Listener) {
    listeners.add(l);
    return () => listeners.delete(l);
}

const getLocation = () => window.location.pathname + window.location.search;

/** Only same-origin, path-absolute targets are allowed (prevents open redirects). */
export function safeTarget(target: string, fallback = '/dashboard'): string {
    if (typeof target !== 'string' || !target.startsWith('/') || target.startsWith('//') || target.includes('\\')) {
        return fallback;
    }
    return target;
}

export function navigate(target: string, replace = false) {
    const to = safeTarget(target, '/');
    if (to === getLocation()) return;
    if (replace) window.history.replaceState(null, '', to);
    else window.history.pushState(null, '', to);
    window.scrollTo(0, 0);
    notify();
}

export interface AppRouter {
    push: (href: string) => void;
    replace: (href: string) => void;
    back: () => void;
}

const router: AppRouter = {
    push: href => navigate(href),
    replace: href => navigate(href, true),
    back: () => window.history.back(),
};

export function useRouter(): AppRouter {
    return router;
}

export function useLocation(): string {
    return useSyncExternalStore(subscribe, getLocation);
}

export function usePathname(): string {
    return useLocation().split('?')[0];
}

export function useSearchParams(): URLSearchParams {
    const loc = useLocation();
    return useMemo(() => new URLSearchParams(loc.includes('?') ? loc.slice(loc.indexOf('?')) : ''), [loc]);
}

const ParamsContext = createContext<Record<string, string>>({});
export const ParamsProvider = ParamsContext.Provider;

export function useParams<T extends Record<string, string>>(): T {
    return useContext(ParamsContext) as T;
}

type LinkProps = Omit<HTMLAttributes<HTMLAnchorElement>, 'href'> & {
    href: string;
    replace?: boolean;
    prefetch?: boolean;
    children?: ComponentChildren;
};

export function Link({ href, replace, prefetch: _prefetch, onClick, ...rest }: LinkProps) {
    return (
        <a
            href={href}
            {...(rest as Record<string, unknown>)}
            onClick={(e: TargetedMouseEvent<HTMLAnchorElement>) => {
                if (onClick) (onClick as (ev: typeof e) => void)(e);
                if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                if (!href.startsWith('/')) return;
                e.preventDefault();
                navigate(href, replace);
            }}
        />
    );
}

/** Replaces the current page with another one. */
export function Redirect({ to }: { to: string }) {
    useEffect(() => navigate(to, true), [to]);
    return null;
}

/** Updates document.title for the current page. */
export function useTitle(title: string) {
    const [initial] = useState(() => document.title);
    useEffect(() => {
        document.title = title;
        return () => { document.title = initial; };
    }, [title, initial]);
}
