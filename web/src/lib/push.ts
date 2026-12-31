/**
 * Web Push for calls, room invites and friend requests while Voxely is
 * closed. The server encrypts every message for this browser (RFC 8291);
 * the browser's push service only relays ciphertext.
 */
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { logger } from '@/lib/log';
import { IS_IOS } from '@/lib/browser';

const ROOM_RE = /^\/room\/[A-Za-z0-9_-]{22}$/;

const log = logger('push');

export type PushState = 'on' | 'off' | 'denied' | 'needs-install' | 'unsupported' | 'unavailable';

function isStandalone(): boolean {
    return window.matchMedia?.('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

function supported(): 'ok' | 'needs-install' | 'unsupported' {
    if ('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && window.isSecureContext) return 'ok';
    // iOS/iPadOS only offers Web Push to apps added to the Home Screen.
    if (IS_IOS && !isStandalone()) return 'needs-install';
    return 'unsupported';
}

function base64UrlToBytes(s: string): Uint8Array<ArrayBuffer> {
    const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4);
    const bin = atob(b64);
    const out = new Uint8Array(new ArrayBuffer(bin.length));
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
}

function sameKey(a: ArrayBuffer | null | undefined, b: Uint8Array): boolean {
    if (!a) return false;
    const x = new Uint8Array(a);
    return x.length === b.length && x.every((v, i) => v === b[i]);
}

interface PushStatus { enabled: boolean; publicKey?: string; subscribed?: boolean }

async function registration(): Promise<ServiceWorkerRegistration | undefined> {
    return (await navigator.serviceWorker.getRegistration()) ?? undefined;
}

export async function getPushState(): Promise<PushState> {
    const s = supported();
    if (s !== 'ok') return s;
    const r = await api<PushStatus>('/api/push');
    if (!r.ok || !r.data.enabled) return 'unavailable';
    if (Notification.permission === 'denied') return 'denied';
    const sub = await (await registration())?.pushManager.getSubscription();
    return sub && r.data.subscribed && Notification.permission === 'granted' ? 'on' : 'off';
}

/** Asks for permission and subscribes. Must be called from a click. Returns an error message or null. */
export async function enablePush(): Promise<string | null> {
    if (supported() !== 'ok') return 'This browser does not support push notifications.';
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') return 'Notifications were not allowed. You can allow them in the browser or system settings.';
    const r = await api<PushStatus>('/api/push');
    if (!r.ok || !r.data.enabled || !r.data.publicKey) return 'Push notifications are not available on this server.';
    const key = base64UrlToBytes(r.data.publicKey);
    try {
        const reg = (await registration()) ?? (await navigator.serviceWorker.register('/sw.js'));
        await navigator.serviceWorker.ready;
        let sub = await reg.pushManager.getSubscription();
        if (sub && !sameKey(sub.options.applicationServerKey, key)) {
            await sub.unsubscribe(); // subscribed for another server key
            sub = null;
        }
        sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
        const saved = await api('/api/push/subscription', { body: sub.toJSON() });
        return saved.ok ? null : saved.data.error ?? 'Could not enable notifications.';
    } catch (err) {
        log.warn('subscribe failed', err);
        return 'Could not enable notifications on this device.';
    }
}

export async function disablePush(): Promise<void> {
    const sub = await (await registration())?.pushManager.getSubscription();
    if (!sub) return;
    await api('/api/push/subscription', { method: 'DELETE', body: { endpoint: sub.endpoint } });
    await sub.unsubscribe().catch(() => undefined);
}

/**
 * After signing in again, an existing browser subscription is bound to the
 * new session (subscriptions are removed together with their session).
 */
export async function syncPush(): Promise<void> {
    if (supported() !== 'ok' || Notification.permission !== 'granted') return;
    try {
        const sub = await (await registration())?.pushManager.getSubscription();
        if (!sub) return;
        const r = await api<PushStatus>('/api/push');
        if (!r.ok || !r.data.enabled || r.data.subscribed || !r.data.publicKey) return;
        if (!sameKey(sub.options.applicationServerKey, base64UrlToBytes(r.data.publicKey))) return;
        await api('/api/push/subscription', { body: sub.toJSON() });
    } catch {
        /* best effort */
    }
}

/** A call accepted in a notification while another one was open here (sw.js). */
export function onCallAccepted(open: (path: string) => void): () => void {
    if (!('serviceWorker' in navigator)) return () => undefined;
    const on = (e: MessageEvent) => {
        const d = e.data as { type?: unknown; path?: unknown } | null;
        if (d?.type === 'open-call' && typeof d.path === 'string' && ROOM_RE.test(d.path)) open(d.path);
    };
    navigator.serviceWorker.addEventListener('message', on);
    return () => navigator.serviceWorker.removeEventListener('message', on);
}

/** Push notifications are on for this device (Settings → Notifications). */
export function usePushEnabled(): boolean {
    const [on, setOn] = useState(false);
    useEffect(() => {
        let alive = true;
        void getPushState().then(st => { if (alive) setOn(st === 'on'); });
        return () => { alive = false; };
    }, []);
    return on;
}
