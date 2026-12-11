/**
 * Realtime client for the Go hub (`/ws`). Replaces socket.io-client.
 *
 * Wire format: JSON `{ "t": event, "d": data }` in both directions.
 * Authentication is the HttpOnly session cookie (same origin) – no token in JS.
 *
 * One shared connection per tab; reconnects with exponential backoff and
 * emits a synthetic `connect` / `reconnect` / `disconnect` event.
 */

import { logger } from '@/lib/log';

const log = logger('realtime');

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

    private open() {
        const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
        const ws = new WebSocket(`${proto}//${location.host}/ws`);
        this.ws = ws;

        ws.onopen = () => {
            if (this.ws !== ws) return;
            this.retry = 0;
            this.connected = true;
            const pending = this.queue;
            this.queue = [];
            pending.forEach(m => ws.send(m));
            this.dispatch(this.everConnected ? 'reconnect' : 'connect', null);
            this.dispatch('open', null);
            this.everConnected = true;
        };

        ws.onmessage = ev => {
            if (typeof ev.data !== 'string') return;
            let msg: { t?: unknown; d?: unknown };
            try {
                msg = JSON.parse(ev.data);
            } catch {
                return;
            }
            if (typeof msg.t === 'string') this.dispatch(msg.t, msg.d);
        };

        ws.onclose = ev => {
            if (this.ws !== ws) return;
            this.ws = null;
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
