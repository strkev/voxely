import { useRef } from 'react';
import { Phone } from '@/lib/icons';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';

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
    const confirmRef = useRef<HTMLButtonElement>(null);
    if (!person) return null;

    return (
        <Modal onClose={onCancel} labelledBy="add-and-call-title" initialFocus={confirmRef} className="max-w-sm p-6">
            <div className="flex items-center gap-3 mb-3">
                <Phone className="w-6 h-6 text-primary" />
                <h2 id="add-and-call-title" className="text-xl font-bold text-text-main">Add {person} to the group?</h2>
            </div>
            <p className="text-text-muted mb-6 text-sm">
                Only members can join <span className="font-semibold text-text-main">{groupName}</span>. {person} becomes a member
                and can read the group chat from now on, but not earlier messages.
            </p>
            <div className="flex gap-3">
                <Button variant="secondary" size="md" className="flex-1" onClick={onCancel}>Cancel</Button>
                <Button ref={confirmRef} size="md" className="flex-1" onClick={onConfirm} disabled={busy}>
                    {busy ? 'Adding…' : 'Add and call'}
                </Button>
            </div>
        </Modal>
    );
}
