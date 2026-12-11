import { useState } from 'react';
import { Trash2, Loader2 } from '@/lib/icons';

interface DeleteAccountModalProps {
    onConfirm: (password: string) => void;
    onCancel: () => void;
    deleting: boolean;
    error?: string | null;
}

export function DeleteAccountModal({ onConfirm, onCancel, deleting, error }: DeleteAccountModalProps) {
    const [password, setPassword] = useState('');
    return (
        <div className="fixed inset-0 z-(--z-modal-nested) flex items-center justify-center bg-black/40 backdrop-blur-sm p-4">
            <div className="bg-raised rounded-3xl shadow-2xl border border-line-subtle max-w-sm w-full p-8 animate-in zoom-in duration-300 relative overflow-hidden">
                {/* Decorative background element */}
                <div className="absolute -right-12 -top-12 w-48 h-48 bg-danger-strong/5 rounded-full blur-3xl pointer-events-none" />

                <div className="relative">
                    <div className="flex items-center justify-center w-20 h-20 rounded-3xl bg-danger-soft mx-auto mb-6 shadow-sm border border-danger-line">
                        <Trash2 className="w-10 h-10 text-danger transition-transform hover:scale-110 duration-300" />
                    </div>
                    <h2 className="text-2xl font-bold text-text-main text-center mb-3">Wait! Are you sure?</h2>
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
                        <button
                            type="submit"
                            disabled={deleting || !password}
                            className="w-full py-4 rounded-2xl bg-danger-strong text-white text-sm font-bold shadow-lg shadow-danger-strong/20 hover:bg-danger-strong-hover active:scale-[0.98] transition-all disabled:opacity-60 flex items-center justify-center gap-2"
                        >
                            {deleting ? <Loader2 className="w-5 h-5 animate-spin" /> : (
                                <>
                                    <Trash2 className="w-4 h-4" />
                                    Yes, Delete My Account
                                </>
                            )}
                        </button>
                        <button
                            type="button"
                            onClick={onCancel}
                            className="w-full py-4 rounded-2xl border border-line-subtle text-sm font-bold text-text-muted hover:text-text-main hover:bg-tint transition-all"
                        >
                            Nevermind, keep it
                        </button>
                    </form>
                </div>
            </div>
        </div>
    );
}
