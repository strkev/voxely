import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { ShieldCheck, ShieldAlert, X } from '@/lib/icons';
import { useKeyManager } from '@/lib/livekit-react';
import { safetyNumber } from '@/lib/e2ee/identity';
import type { KeyState, RoomKeyManager } from '@/lib/e2ee/room-keys';

const EMPTY: KeyState = { ready: false, keyIndex: -1, selfConnId: null, selfPublicKey: null, members: [], error: null };
const noopSubscribe = () => () => {};

function useKeyState(km: RoomKeyManager | undefined): KeyState {
    return useSyncExternalStore(km ? km.subscribe : noopSubscribe, km ? km.getSnapshot : () => EMPTY);
}

/** True once the room key is in place (used by the security overlay). */
export function useE2EEReady(): boolean {
    return useKeyState(useKeyManager()).ready;
}

/**
 * Lists every other device in the room with the safety number for the pair
 * (own key, their key). If both people read the same number to each other
 * (in person or over another channel), nobody – not even the server – is
 * sitting in the middle of the key exchange.
 */
export function EncryptionInfoModal({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
    const km = useKeyManager();
    const state = useKeyState(km);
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

    useEffect(() => {
        if (!isOpen) return;
        const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [isOpen, onClose]);

    if (!isOpen || typeof document === 'undefined') return null;

    return createPortal(
        <div className="fixed inset-0 z-[2000] flex items-center justify-center bg-black/40 backdrop-blur-sm p-4" onClick={onClose}>
            <div className="bg-surface rounded-2xl shadow-xl w-full max-w-md p-6 max-h-[85vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
                <div className="flex items-center justify-between mb-3">
                    <div className={`flex items-center gap-3 ${state.ready ? 'text-green-600' : 'text-primary'}`}>
                        {state.ready ? <ShieldCheck className="w-6 h-6" /> : <ShieldAlert className="w-6 h-6" />}
                        <h2 className="text-xl font-bold text-text-main">End-to-end encryption</h2>
                    </div>
                    <button onClick={onClose} aria-label="Close" className="p-1.5 rounded-lg text-text-muted hover:text-text-main hover:bg-gray-100 transition-colors">
                        <X className="w-5 h-5" />
                    </button>
                </div>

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
                        {state.members.map(m => (
                            <li key={m.connId} className="rounded-xl border border-gray-100 p-3">
                                <div className="text-sm font-semibold text-text-main mb-1 truncate">{m.name}</div>
                                <code className="block text-xs tracking-wide text-text-main font-mono break-words">
                                    {numbers[m.connId] ?? '…'}
                                </code>
                            </li>
                        ))}
                    </ul>
                )}
                <p className="text-xs text-text-muted mt-4 leading-relaxed">
                    Compare a number with that person over another channel (in person, phone). If it matches on both screens, your connection to them is
                    not intercepted. The number changes when they use a different browser or device.
                </p>
            </div>
        </div>,
        document.body,
    );
}
