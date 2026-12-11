/**
 * Sends JavaScript errors to our own server (POST /api/client-errors), where
 * admins see them in the admin panel. No third-party service.
 *
 * Privacy: no account, no IP on the server side, no full user agent. Room IDs
 * and other IDs are removed from the page path and from stack traces, and the
 * URL hash (which may hold a room secret) is never sent.
 */

const MAX_REPORTS_PER_PAGE = 10;
let sent = 0;
const seen = new Set<string>();

export interface ErrorReport {
    message: string;
    source: string;
    stack?: string;
}

/** Route pattern of the current page: /room/<id> → /room/:id. */
export function pagePattern(path: string): string {
    return path
        .split('?')[0]
        .split('#')[0]
        .replace(/\/room\/[^/]+/, '/room/:id')
        .slice(0, 80) || '/';
}

/** Long opaque IDs (room IDs, UUIDs, hashes) in a text become ":id". */
export function scrubIds(text: string): string {
    return text
        .replace(/#[^\s)]*/g, '')
        .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, ':id')
        // 20+ characters mixing letters and digits: room IDs, tokens, hashes
        .replace(/[A-Za-z0-9_-]{20,}/g, m => (/\d/.test(m) && /[A-Za-z]/.test(m) ? ':id' : m));
}

/** "Chrome 131 · macOS": enough to spot a browser-specific bug. */
export function coarseBrowser(ua: string): string {
    const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad|iPod/.test(ua) ? 'iOS' : /Mac OS X/.test(ua) ? 'macOS'
        : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : 'other';
    const m = /(Edg|OPR|Firefox|FxiOS|CriOS|Chrome|Version)\/(\d+)/.exec(ua);
    const names: Record<string, string> = { Edg: 'Edge', OPR: 'Opera', FxiOS: 'Firefox', CriOS: 'Chrome', Version: 'Safari' };
    const name = m ? names[m[1]] ?? m[1] : 'Browser';
    return `${name}${m ? ' ' + m[2] : ''} · ${os}`;
}

export function reportError(r: ErrorReport): void {
    if (typeof window === 'undefined' || sent >= MAX_REPORTS_PER_PAGE) return;
    const message = scrubIds(String(r.message || 'Unknown error')).slice(0, 500);
    const key = `${r.source}|${message}`;
    if (seen.has(key)) return;
    seen.add(key);
    sent++;
    const body = JSON.stringify({
        message,
        source: r.source.slice(0, 40),
        stack: r.stack ? scrubIds(r.stack).slice(0, 4000) : '',
        page: pagePattern(location.pathname),
        browser: coarseBrowser(navigator.userAgent),
    });
    // Fire and forget; keepalive lets it finish while the page unloads.
    fetch('/api/client-errors', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body,
        keepalive: true,
    }).catch(() => { /* reporting must never cause errors itself */ });
}

/** Catches uncaught errors and unhandled promise rejections. Call once at startup. */
export function installErrorReporting(): void {
    window.addEventListener('error', e => {
        // Resource load errors (img/script) have no message; skip them.
        if (!e.message) return;
        reportError({ source: 'window', message: e.message, stack: e.error instanceof Error ? e.error.stack : undefined });
    });
    window.addEventListener('unhandledrejection', e => {
        const reason = e.reason;
        if (reason instanceof DOMException && reason.name === 'AbortError') return;
        reportError({
            source: 'promise',
            message: reason instanceof Error ? reason.message : String(reason),
            stack: reason instanceof Error ? reason.stack : undefined,
        });
    });
}
