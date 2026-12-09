import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { ShieldCheck, ShieldAlert, ChevronRight, Check } from '@/lib/icons';
import { useKeyManager } from '@/lib/livekit-react';
import { safetyNumber } from '@/lib/e2ee/identity';
import type { KeyState, MemberInfo, RoomKeyManager } from '@/lib/e2ee/room-keys';
import {
    forgetVerified, markVerified, subscribeVerified, verificationOf, verifiedVersion, type Verification,
} from '@/lib/e2ee/verified';
import { useAuthStore } from '@/store/useAuthStore';
import { useUIStore } from '@/store/useUIStore';

const EMPTY: KeyState = { ready: false, keyIndex: -1, selfConnId: null, selfPublicKey: null, members: [], error: null };
const noopSubscribe = () => () => {};

function useKeyState(km: RoomKeyManager | undefined): KeyState {
    return useSyncExternalStore(km ? km.subscribe : noopSubscribe, km ? km.getSnapshot : () => EMPTY);
}

/** True once the room key is in place (used by the security overlay). */
export function useE2EEReady(): boolean {
    return useKeyState(useKeyManager()).ready;
}

/** Verification status of each other device in the room, for the signed-in user. */
function useVerifications(members: MemberInfo[]): Record<string, Verification> {
    useSyncExternalStore(subscribeVerified, verifiedVersion);
    const me = useAuthStore(s => s.user?.id);
    const out: Record<string, Verification> = {};
    for (const m of members) {
        // Your own other devices are not checked: they share your account.
        out[m.connId] = !me || m.userId === me ? 'unverified' : verificationOf(me, m.userId, m.publicKey);
    }
    return out;
}

/** Members whose key differs from the one(s) you verified before. */
export function useKeyWarnings(): MemberInfo[] {
    const state = useKeyState(useKeyManager());
    const status = useVerifications(state.members);
    return state.members.filter(m => status[m.connId] === 'changed');
}

function StatusBadge({ status }: { status: Verification }) {
    if (status === 'verified') {
        return <span className="inline-flex items-center gap-1 h-5 px-1.5 rounded-md text-xs font-semibold bg-success-soft text-success"><Check className="w-3 h-3" />Verified</span>;
    }
    if (status === 'changed') {
        return <span className="inline-flex items-center gap-1 h-5 px-1.5 rounded-md text-xs font-semibold bg-amber-500/15 text-amber-600 dark:text-amber-400"><ShieldAlert className="w-3 h-3" />New key</span>;
    }
    return <span className="inline-flex items-center h-5 px-1.5 rounded-md text-xs font-medium bg-surface-3 text-text-muted">Not verified</span>;
}

/**
 * Lists every other device in the room with the safety number for the pair
 * (own key, their key). If both people read the same number to each other
 * (in person or over another channel), nobody – not even the server – is
 * sitting in the middle of the key exchange. A verified key is remembered
 * on this device; a different key later triggers a warning.
 *
 * A panel on the right (in place of the chat, same width), so the room stays
 * visible while people read their numbers to each other.
 */
export function EncryptionSidebar({ isOpen, onClose, width }: { isOpen: boolean; onClose: () => void; width: number }) {
    const km = useKeyManager();
    const state = useKeyState(km);
    const me = useAuthStore(s => s.user?.id);
    const status = useVerifications(state.members);
    const [numbers, setNumbers] = useState<Record<string, string>>({});

    const memberKey = state.members.map(m => m.connId + m.publicKey).join('|');
    useEffect(() => {
        if (!isOpen || !state.selfPublicKey) return;
        let alive = true;
        const own = state.selfPublicKey;
        Promise.all(state.members.map(async m => [m.connId, await safetyNumber(own, m.publicKey)] as const)).then(list => {
            if (alive) setNumbers(Object.fromEntries(list));
        });
        return () => {
            alive = false;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isOpen, memberKey, state.selfPublicKey]);

    if (!isOpen || typeof document === 'undefined') return null;

    const wide = typeof window !== 'undefined' && window.innerWidth >= 640;
    return createPortal(
        <>
            {/* Mobile: the panel covers the room; tap outside to close */}
            <div className="fixed inset-0 top-16 z-[45] bg-black/40 sm:hidden" onClick={onClose} />
            <aside
                aria-label="End-to-end encryption"
                className="fixed top-16 right-0 bottom-0 z-[50] flex flex-col w-full sm:w-auto bg-background border-l border-line-subtle"
                style={{ width: wide ? `${width}px` : undefined }}
            >
                <div className="flex items-center justify-between px-4 py-3 border-b shrink-0 border-line-subtle bg-surface">
                    <div className="flex items-center gap-2">
                        {state.ready ? <ShieldCheck className="w-4 h-4 text-success" /> : <ShieldAlert className="w-4 h-4 text-primary" />}
                        <span className="font-semibold text-sm text-text-main">End-to-end encryption</span>
                    </div>
                    <button onClick={onClose} aria-label="Close encryption details" className="p-1 rounded-lg text-text-muted transition-colors hover:bg-tint hover:text-text-main">
                        <ChevronRight className="w-4 h-4" />
                    </button>
                </div>
                <div className="flex-1 overflow-y-auto px-4 py-4">

                <p className="text-sm text-text-muted mb-4 leading-relaxed">
                    {state.ready
                        ? 'Audio, video, screen sharing, chat and files in this room are encrypted on your device. The server only relays ciphertext and never sees the room key.'
                        : 'Waiting for the room key…'}
                </p>

                <h3 className="text-xs font-bold uppercase tracking-wider text-text-muted mb-2">Safety numbers</h3>
                {state.members.length === 0 ? (
                    <p className="text-sm text-text-muted">Nobody else is in the room yet.</p>
                ) : (
                    <ul className="flex flex-col gap-3">
                        {state.members.map(m => {
                            const own = m.userId === me;
                            const st = status[m.connId];
                            return (
                                <li key={m.connId} className={`rounded-xl border p-3 ${st === 'changed' ? 'border-amber-500/50 bg-amber-500/5' : 'border-line-subtle'}`}>
                                    <div className="flex items-center justify-between gap-2 mb-1">
                                        <span className="text-sm font-semibold text-text-main truncate">{m.name}{own ? ' (your other device)' : ''}</span>
                                        {!own && <StatusBadge status={st} />}
                                    </div>
                                    <code className="block text-xs tracking-wide text-text-main font-mono break-words">
                                        {numbers[m.connId] ?? '…'}
                                    </code>
                                    {st === 'changed' && (
                                        <p className="text-xs text-text-main mt-2 leading-relaxed">
                                            {m.name} uses a different key than the one you verified. That is normal for a new browser or device.
                                            If they did not switch devices, someone may be intercepting the connection.
                                        </p>
                                    )}
                                    {!own && me && (
                                        <div className="mt-2 flex gap-2">
                                            {st === 'verified' ? (
                                                <button onClick={() => forgetVerified(me, m.userId, m.publicKey)} className="h-8 px-2.5 rounded-lg text-xs font-semibold border border-line text-text-muted hover:bg-surface-2">
                                                    Remove verification
                                                </button>
                                            ) : (
                                                <button onClick={() => markVerified(me, m.userId, m.publicKey)} className="h-8 px-2.5 rounded-lg text-xs font-semibold border border-primary/30 text-primary hover:bg-primary/10 inline-flex items-center gap-1">
                                                    <Check className="w-3.5 h-3.5" /> Numbers match – mark as verified
                                                </button>
                                            )}
                                        </div>
                                    )}
                                </li>
                            );
                        })}
                    </ul>
                )}
                <p className="text-xs text-text-muted mt-4 leading-relaxed">
                    Compare a number with that person over another channel (in person, phone). If it matches on both screens, your connection to them is
                    not intercepted. This device remembers who you verified and warns you if their key changes.
                </p>
                </div>
            </aside>
        </>,
        document.body,
    );
}

/** Banner in the room while someone shows up with a key you have not verified for them. */
export function KeyChangeWarning() {
    const warnings = useKeyWarnings();
    const open = useUIStore(s => s.setE2eeOpen);
    const [dismissed, setDismissed] = useState<string>('');
    const key = warnings.map(w => w.connId + w.publicKey).join('|');
    if (warnings.length === 0 || dismissed === key) return null;

    const names = [...new Set(warnings.map(w => w.name))].join(', ');
    return (
        <div role="alert" className="pointer-events-auto w-[min(36rem,calc(100vw-2rem))] flex items-start gap-3 p-3 rounded-2xl bg-raised border border-amber-500/50 shadow-lg animate-in">
            <ShieldAlert className="w-5 h-5 shrink-0 text-amber-500 mt-0.5" />
            <div className="flex-1 min-w-0 text-sm text-text-main">
                <p className="font-semibold">Safety number changed: {names}</p>
                <p className="text-text-muted mt-0.5">Probably a new device. To be sure, compare the safety number again.</p>
                <div className="flex gap-2 mt-2">
                    <button onClick={() => open(true)} className="h-8 px-3 rounded-lg text-xs font-semibold bg-primary text-white hover:bg-primary-hover">Check safety number</button>
                    <button onClick={() => setDismissed(key)} className="h-8 px-3 rounded-lg text-xs font-semibold border border-line text-text-muted hover:bg-surface-2">Not now</button>
                </div>
            </div>
        </div>
    );
}
