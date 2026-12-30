/**
 * Realtime client for the Go hub (`/ws`). Replaces socket.io-client.
 *
 * Wire format: JSON `{ "t": event, "d": data }` in both directions.
 * Authentication is the HttpOnly session cookie (same origin) – no token in JS.
 *
 * One shared connection per tab; reconnects with exponential backoff and
 * emits a synthetic `connect` / `reconnect` / `disconnect` event.
 *
 * After a network change a connection can be dead without the browser saying
 * so, for minutes. A heartbeat notices and connects again.
 */

import { logger } from '@/lib/log';

const log = logger('realtime');

const HEARTBEAT_MS = 15_000;
const PONG_TIMEOUT_MS = 8_000;

type Handler = (data: any) => void; // eslint-disable-line @typescript-eslint/no-explicit-any

class RealtimeClient {
    private ws: WebSocket | null = null;
    private handlers = new Map<string, Set<Handler>>();
    private queue: string[] = [];
    private retry = 0;
    private timer: ReturnType<typeof setTimeout> | null = null;
    private wanted = false;
    private everConnected = false;
    connected = false;
    private heartbeat: ReturnType<typeof setInterval> | null = null;
    private pongTimer: ReturnType<typeof setTimeout> | null = null;
    /** The server answers pings (one that does not know them must not be given up on). */
    private answersPings = false;

    connect() {
        this.wanted = true;
        if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) return;
        this.open();
    }

    disconnect() {
        this.wanted = false;
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
        this.queue = [];
        this.stopHeartbeat();
        const ws = this.ws;
        this.ws = null;
        if (ws) ws.close(1000, 'bye');
        if (this.connected) {
            this.connected = false;
            this.dispatch('disconnect', null);
        }
        this.everConnected = false;
    }

    on(event: string, fn: Handler): () => void {
        let set = this.handlers.get(event);
        if (!set) this.handlers.set(event, (set = new Set()));
        set.add(fn);
        return () => this.off(event, fn);
    }

    off(event: string, fn: Handler) {
        this.handlers.get(event)?.delete(fn);
    }

    /** Sends an event. While disconnected, messages are queued (bounded). */
    emit(event: string, data?: unknown) {
        const msg = JSON.stringify(data === undefined ? { t: event } : { t: event, d: data });
        if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(msg);
        else if (this.queue.length < 50) this.queue.push(msg);
    }

    private dispatch(event: string, data: unknown) {
        this.handlers.get(event)?.forEach(fn => {
            try {
                fn(data);
            } catch (err) {
                log.error(`handler for ${event} failed`, err);
            }
        });
    }

    /** Asks the server for a sign of life; without one the connection is replaced. */
    check() {
        const ws = this.ws;
        if (!ws || ws.readyState !== WebSocket.OPEN || this.pongTimer) return;
        ws.send('{"t":"ping"}');
        if (!this.answersPings) return;
        this.pongTimer = setTimeout(() => {
            this.pongTimer = null;
            if (this.ws !== ws) return;
            log.warn('connection is dead, connecting again');
            this.ws = null; // its close event may come much later and is ignored
            this.stopHeartbeat();
            ws.close();
            this.connected = false;
            this.dispatch('disconnect', null);
            if (this.wanted) this.open();
        }, PONG_TIMEOUT_MS);
    }

    private alive() {
        if (this.pongTimer) clearTimeout(this.pongTimer);
        this.pongTimer = null;
    }

    private stopHeartbeat() {
        this.alive();
        if (this.heartbeat) clearInterval(this.heartbeat);
        this.heartbeat = null;
        this.answersPings = false;
    }

    private open() {
        const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
        const ws = new WebSocket(`${proto}//${location.host}/ws`);
        this.ws = ws;

        ws.onopen = () => {
            if (this.ws !== ws) return;
            this.retry = 0;
            this.connected = true;
            this.stopHeartbeat();
            this.heartbeat = setInterval(() => this.check(), HEARTBEAT_MS);
            this.check();
            const pending = this.queue;
            this.queue = [];
            pending.forEach(m => ws.send(m));
            this.dispatch(this.everConnected ? 'reconnect' : 'connect', null);
            this.dispatch('open', null);
            this.everConnected = true;
        };

        ws.onmessage = ev => {
            if (this.ws !== ws) return;
            this.alive(); // anything it sends will do
            if (typeof ev.data !== 'string') return;
            let msg: { t?: unknown; d?: unknown };
            try {
                msg = JSON.parse(ev.data);
            } catch {
                return;
            }
            if (msg.t === 'pong') this.answersPings = true;
            else if (typeof msg.t === 'string') this.dispatch(msg.t, msg.d);
        };

        ws.onclose = ev => {
            if (this.ws !== ws) return;
            this.ws = null;
            this.stopHeartbeat();
            const was = this.connected;
            this.connected = false;
            if (was) this.dispatch('disconnect', null);
            // 4401 = session invalid/revoked – do not hammer the server.
            if (ev.code === 4401) {
                this.wanted = false;
                this.dispatch('session:revoked', null);
                return;
            }
            if (!this.wanted) return;
            const delay = Math.min(10_000, 1000 * 2 ** this.retry) * (0.75 + Math.random() * 0.5);
            this.retry = Math.min(this.retry + 1, 5);
            this.timer = setTimeout(() => {
                this.timer = null;
                if (this.wanted) this.open();
            }, delay);
        };

        ws.onerror = () => {
            /* onclose follows */
        };
    }
}

export const realtime = new RealtimeClient();

// The moments a connection is most likely to have died: do not wait for the next beat.
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('online', () => realtime.check());
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') realtime.check();
    });
}
