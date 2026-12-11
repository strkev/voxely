import { useState } from 'react';
import { Trash2, Loader2 } from '@/lib/icons';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';

interface DeleteAccountModalProps {
    onConfirm: (password: string) => void;
    onCancel: () => void;
    deleting: boolean;
    error?: string | null;
}

export function DeleteAccountModal({ onConfirm, onCancel, deleting, error }: DeleteAccountModalProps) {
    const [password, setPassword] = useState('');
    return (
        <Modal onClose={deleting ? undefined : onCancel} layer="nested" labelledBy="delete-account-title" className="max-w-sm p-8 shadow-2xl relative overflow-hidden">
            {/* Decorative background element */}
            <div className="absolute -right-12 -top-12 w-48 h-48 bg-danger-strong/5 rounded-full blur-3xl pointer-events-none" />

            <div className="relative">
                <div className="flex items-center justify-center w-20 h-20 rounded-3xl bg-danger-soft mx-auto mb-6 shadow-sm border border-danger-line">
                    <Trash2 className="w-10 h-10 text-danger transition-transform hover:scale-110 duration-300" />
                </div>
                <h2 id="delete-account-title" className="text-2xl font-bold text-text-main text-center mb-3">Wait! Are you sure?</h2>
                <p className="text-text-muted text-sm text-center mb-6 leading-relaxed">
                    This will permanently delete your account and all associated data. This action <strong>cannot be undone</strong>.
                </p>
                <form
                    className="flex flex-col gap-3"
                    onSubmit={e => {
                        e.preventDefault();
                        if (password) onConfirm(password);
                    }}
                >
                    <input
                        type="password"
                        autoComplete="current-password"
                        autoFocus
                        value={password}
                        onInput={e => setPassword(e.currentTarget.value)}
                        placeholder="Enter your password to confirm"
                        aria-label="Password"
                        className="w-full px-4 py-3.5 rounded-2xl border border-line-subtle bg-transparent text-sm text-text-main focus:outline-none focus:border-danger-strong"
                    />
                    {error && <p className="text-xs text-danger text-center">{error}</p>}
                    <Button type="submit" variant="danger" size="md" className="w-full h-12" disabled={deleting || !password}>
                        {deleting ? <Loader2 className="w-5 h-5 animate-spin" /> : (
                            <>
                                <Trash2 className="w-4 h-4" />
                                Yes, Delete My Account
                            </>
                        )}
                    </Button>
                    <Button variant="secondary" size="md" className="w-full h-12" onClick={onCancel}>
                        Nevermind, keep it
                    </Button>
                </form>
            </div>
        </Modal>
    );
}
