/**
 * Small logger instead of console.* in app code.
 *
 *   const log = logger('e2ee');
 *   log.debug('key rotated', epoch);   // development only
 *   log.warn('peer without key', name); // development only
 *   log.error('setup failed', err);     // reported to the admin panel; printed in development
 *
 * In the production build nothing is printed, so nothing key-related can end
 * up in a user's console or in screenshots of it. For troubleshooting, run
 * `localStorage.setItem('voxely-debug', '1')` in the browser and reload.
 *
 * Error reports carry only the scope, the message and the stack of an Error
 * argument – never the other arguments (they may be keys, names or content).
 */
import { reportError } from '@/lib/error-report';

type Level = 'debug' | 'info' | 'warn' | 'error';

function verbose(): boolean {
    if (process.env.NODE_ENV !== 'production') return true;
    try {
        return localStorage.getItem('voxely-debug') === '1';
    } catch {
        return false;
    }
}

const enabled = verbose();

export interface Logger {
    debug(...args: unknown[]): void;
    info(...args: unknown[]): void;
    warn(...args: unknown[]): void;
    error(message: string, ...args: unknown[]): void;
}

export function logger(scope: string): Logger {
    const prefix = `[${scope}]`;
    const print = (level: Level, args: unknown[]) => {
        if (enabled) console[level](prefix, ...args);
    };
    return {
        debug: (...args) => print('debug', args),
        info: (...args) => print('info', args),
        warn: (...args) => print('warn', args),
        error: (message, ...args) => {
            print('error', [message, ...args]);
            const err = args.find((a): a is Error => a instanceof Error);
            reportError({
                source: scope,
                message: err ? `${message}: ${err.message}` : message,
                stack: err?.stack,
            });
        },
    };
}
