import { LogOut } from '@/lib/icons';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';

interface LeaveConfirmModalProps {
    isOpen: boolean;
    onCancel: () => void;
    onConfirm: () => void;
}

export function LeaveConfirmModal({ isOpen, onCancel, onConfirm }: LeaveConfirmModalProps) {
    if (!isOpen) return null;

    return (
        <Modal onClose={onCancel} labelledBy="leave-room-title" className="max-w-sm p-6">
            <div className="flex items-center gap-3 text-danger mb-3">
                <LogOut className="w-6 h-6" />
                <h2 id="leave-room-title" className="text-xl font-bold text-text-main">Leave Room?</h2>
            </div>
            <p className="text-text-muted mb-6">Are you sure you want to disconnect and leave this room?</p>
            <div className="flex gap-3">
                <Button variant="secondary" size="md" className="flex-1" onClick={onCancel}>Cancel</Button>
                <Button variant="danger" size="md" className="flex-1" onClick={onConfirm}>Leave</Button>
            </div>
        </Modal>
    );
}
