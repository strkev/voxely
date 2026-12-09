import React from 'react';
import { createPortal } from 'react-dom';
import { Phone } from '@/lib/icons';

interface AddAndCallModalProps {
    /** Who would be added and called; null hides the modal. */
    person: string | null;
    groupName: string;
    busy: boolean;
    onCancel: () => void;
    onConfirm: () => void;
}

/** Asks a group admin to add a friend to the group before calling them in. */
export function AddAndCallModal({ person, groupName, busy, onCancel, onConfirm }: AddAndCallModalProps) {
    if (!person || typeof document === 'undefined') return null;

    return createPortal(
        <div className="fixed inset-0 z-[2000] flex items-center justify-center backdrop-blur-sm p-4" style={{ backgroundColor: 'rgba(0,0,0,0.4)' }} onClick={onCancel}>
            <div className="bg-surface rounded-2xl shadow-xl w-full max-w-sm p-6" role="dialog" aria-modal="true" aria-labelledby="add-and-call-title" onClick={e => e.stopPropagation()}>
                <div className="flex items-center gap-3 mb-3">
                    <Phone className="w-6 h-6 text-primary" />
                    <h2 id="add-and-call-title" className="text-xl font-bold text-text-main">Add {person} to the group?</h2>
                </div>
                <p className="text-text-muted mb-6 text-sm">
                    Only members can join <span className="font-semibold text-text-main">{groupName}</span>. {person} becomes a member
                    and can read the group chat from now on, but not earlier messages.
                </p>
                <div className="flex gap-3">
                    <button
                        onClick={onCancel}
                        className="flex-1 py-2.5 rounded-xl border border-line text-sm font-medium hover:bg-surface-2 transition-colors"
                    >
                        Cancel
                    </button>
                    <button
                        onClick={onConfirm}
                        disabled={busy}
                        autoFocus
                        className="flex-1 py-2.5 rounded-xl bg-primary text-white text-sm font-bold shadow-sm hover:bg-primary-hover transition-colors disabled:opacity-60"
                    >
                        {busy ? 'Adding…' : 'Add and call'}
                    </button>
                </div>
            </div>
        </div>,
        document.body,
    );
}
