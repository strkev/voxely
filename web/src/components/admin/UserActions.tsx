import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import toast from '@/lib/toast';
import { Check, Copy, Download, Lock, LogOut, Loader2, Trash2, UserMinus, UserPlus } from '@/lib/icons';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import type { AdminUser } from './types';
import { adminInputClass } from './ui';
import { proofOrPassword } from './password';

/** "Manage" menu of one row in the user list. */
export function UserActions({ user, onChanged, onDelete, onReset }: {
    user: AdminUser; onChanged: () => void; onDelete: () => void; onReset: () => void;
}) {
    const [open, setOpen] = useState(false);
    const [confirmLogout, setConfirmLogout] = useState(false);
    const [busy, setBusy] = useState(false);
    const [pos, setPos] = useState<{ top?: number; bottom?: number; right: number }>({ right: 0 });
    const ref = useRef<HTMLDivElement>(null);
    const btn = useRef<HTMLButtonElement>(null);

    useEffect(() => {
        if (!open) return;
        const close = (e: MouseEvent) => {
            if (ref.current && !ref.current.contains(e.target as Node)) { setOpen(false); setConfirmLogout(false); }
        };
        const dismiss = () => { setOpen(false); setConfirmLogout(false); };
        document.addEventListener('mousedown', close);
        window.addEventListener('scroll', dismiss, true);
        window.addEventListener('resize', dismiss);
        return () => {
            document.removeEventListener('mousedown', close);
            window.removeEventListener('scroll', dismiss, true);
            window.removeEventListener('resize', dismiss);
        };
    }, [open]);

    // The table scrolls horizontally, which would clip an absolutely
    // positioned menu – so it is placed fixed next to the button.
    const toggle = () => {
        const r = btn.current?.getBoundingClientRect();
        if (r) {
            const right = window.innerWidth - r.right;
            setPos(window.innerHeight - r.bottom < 280 ? { bottom: window.innerHeight - r.top + 4, right } : { top: r.bottom + 4, right });
        }
        setOpen(!open);
    };

    const run = async (fn: () => Promise<void>) => {
        setBusy(true);
        try { await fn(); } finally { setBusy(false); setOpen(false); setConfirmLogout(false); }
    };

    const exportData = () => run(async () => {
        const res = await fetch(`/api/admin/users/${user.id}/export`, { credentials: 'same-origin' });
        if (!res.ok) { toast.error('Export failed'); return; }
        const url = URL.createObjectURL(await res.blob());
        const a = document.createElement('a');
        a.href = url;
        a.download = `voxely-export-${user.name}.json`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    });

    const logout = () => run(async () => {
        const r = await api(`/api/admin/users/${user.id}/logout`, { method: 'POST' });
        if (r.ok) toast.success(`${user.name} was signed out everywhere`);
        else toast.error(r.data.error ?? 'Failed');
        onChanged();
    });

    const toggleInvites = () => run(async () => {
        const r = await api(`/api/admin/users/${user.id}/can-invite`, { method: 'PUT', body: { allowed: !user.canInvite } });
        if (r.ok) toast.success(user.canInvite ? `${user.name} can no longer invite` : `${user.name} can now invite friends`);
        else toast.error(r.data.error ?? 'Failed');
        onChanged();
    });

    const item = 'w-full text-left px-4 py-2.5 text-sm flex items-center gap-2.5 text-text-main hover:bg-surface-2 transition-colors disabled:opacity-50';
    return (
        <div ref={ref} className="relative inline-block text-left">
            <button ref={btn} onClick={toggle} disabled={busy}
                className="px-3 py-1 rounded-lg text-xs font-medium border border-line text-text-main hover:bg-surface-2">
                {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : 'Manage'}
            </button>
            {open && (
                <div className="fixed w-60 z-(--z-dropdown) bg-surface border border-line-subtle rounded-xl shadow-xl overflow-hidden py-1" style={pos}>
                    <button className={item} onClick={exportData}><Download className="w-4 h-4 text-text-muted" /> Export data (JSON)</button>
                    <button className={item} onClick={toggleInvites}>
                        {user.canInvite
                            ? <><UserMinus className="w-4 h-4 text-text-muted" /> Withdraw invite right</>
                            : <><UserPlus className="w-4 h-4 text-text-muted" /> Allow inviting friends</>}
                    </button>
                    <button className={item} onClick={() => { setOpen(false); onReset(); }}><Lock className="w-4 h-4 text-text-muted" /> Reset password…</button>
                    {confirmLogout ? (
                        <button className={`${item} text-warning`} onClick={logout}><LogOut className="w-4 h-4" /> Click again to sign out</button>
                    ) : (
                        <button className={item} onClick={() => setConfirmLogout(true)}><LogOut className="w-4 h-4 text-text-muted" /> Sign out everywhere</button>
                    )}
                    <div className="my-1 h-px bg-surface-3" />
                    <button className={`${item} text-danger`} onClick={() => { setOpen(false); onDelete(); }}><Trash2 className="w-4 h-4" /> Delete account…</button>
                </div>
            )}
        </div>
    );
}


export function DeleteUserModal({ user, onClose, onDeleted }: { user: AdminUser; onClose: () => void; onDeleted: () => void }) {
    const [name, setName] = useState('');
    const [password, setPassword] = useState('');
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const ready = name === user.name && password.length > 0;

    const submit = async (e: Event) => {
        e.preventDefault();
        if (!ready) return;
        setBusy(true);
        setError(null);
        const r = await api(`/api/admin/users/${user.id}`, { method: 'DELETE', body: { password: await proofOrPassword(password) } });
        setBusy(false);
        if (!r.ok) { setError(r.data.error ?? 'Could not delete'); return; }
        toast.success(`Account ${user.name} deleted`);
        onDeleted();
    };

    return (
        <Modal onClose={busy ? undefined : onClose} labelledBy="admin-delete-title" className="bg-surface shadow-2xl max-w-sm">
            <form onSubmit={submit} className="p-7 space-y-4">
                <div className="flex items-center justify-center w-14 h-14 rounded-2xl bg-danger-soft mx-auto">
                    <Trash2 className="w-7 h-7 text-danger" />
                </div>
                <h2 id="admin-delete-title" className="text-xl font-bold text-text-main text-center">Delete {user.name}?</h2>
                <p className="text-sm text-text-muted text-center leading-relaxed">
                    The account, its friendships, requests, devices and access to calls are deleted permanently. This <strong>cannot be undone</strong>.
                    Export the data first if the user asked for it.
                </p>
                {error && <div className="p-3 bg-danger-soft text-danger rounded-xl text-sm text-center">{error}</div>}
                <label className="block text-xs text-text-muted">
                    Type <strong className="text-text-main">{user.name}</strong> to confirm
                    <input value={name} onInput={e => setName((e.target as HTMLInputElement).value)} autoComplete="off"
                        className={`${adminInputClass} focus:border-danger-strong`} />
                </label>
                <label className="block text-xs text-text-muted">
                    Your password
                    <input type="password" autoComplete="current-password" value={password} onInput={e => setPassword((e.target as HTMLInputElement).value)}
                        className={`${adminInputClass} focus:border-danger-strong`} />
                </label>
                <div className="flex gap-2 pt-1">
                    <Button variant="secondary" size="md" className="flex-1" onClick={onClose}>Cancel</Button>
                    <Button type="submit" variant="danger" size="md" className="flex-1" disabled={!ready || busy}>
                        {busy && <Loader2 className="w-4 h-4 animate-spin" />} Delete
                    </Button>
                </div>
            </form>
        </Modal>
    );
}

/** Makes a one-time link with which someone who forgot their password sets a new one. */
export function ResetPasswordModal({ user, onClose }: { user: AdminUser; onClose: () => void }) {
    const [password, setPassword] = useState('');
    const [link, setLink] = useState('');
    const [copied, setCopied] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const input = useRef<HTMLInputElement>(null);

    const submit = async (e: Event) => {
        e.preventDefault();
        if (!password || busy) return;
        setBusy(true);
        setError(null);
        const r = await api<{ link: string }>(`/api/admin/users/${user.id}/password-reset`, { body: { password: await proofOrPassword(password) } });
        setBusy(false);
        setPassword('');
        if (r.ok) setLink(r.data.link);
        else setError(r.data.error ?? 'Could not create the link');
    };

    const copy = async () => {
        try {
            await navigator.clipboard.writeText(link);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        } catch {
            input.current?.select();
            setError('Copying failed. The link is selected, copy it by hand.');
        }
    };

    return (
        <Modal onClose={busy ? undefined : onClose} labelledBy="admin-reset-title" className="bg-surface shadow-2xl max-w-sm">
            <form onSubmit={submit} className="p-7 space-y-4">
                <h2 id="admin-reset-title" className="text-xl font-bold text-text-main text-center">Reset password of {user.name}</h2>
                <p className="text-sm text-text-muted text-center leading-relaxed">
                    {link
                        ? <>Send this link only to {user.name}: whoever opens it can take over the account. It works once, for 24 hours, and is not shown again.</>
                        : <>Creates a one-time link to choose a new password. Until it is used, nothing changes. Afterwards {user.name} is signed out everywhere else and can <strong>no longer read earlier group messages</strong>.</>}
                </p>
                {error && <div role="alert" className="p-3 bg-danger-soft text-danger rounded-xl text-sm text-center">{error}</div>}
                {link ? (
                    <>
                        <input ref={input} readOnly value={link} aria-label="Reset link" onFocus={e => e.currentTarget.select()} className={adminInputClass} />
                        <div className="flex gap-2 pt-1">
                            <Button variant="secondary" size="md" className="flex-1" onClick={onClose}>Done</Button>
                            <Button size="md" className="flex-1" onClick={copy}>
                                {copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />} {copied ? 'Copied' : 'Copy link'}
                            </Button>
                        </div>
                    </>
                ) : (
                    <>
                        <label className="block text-xs text-text-muted">
                            Your password
                            <input type="password" autoComplete="current-password" value={password} onInput={e => setPassword((e.target as HTMLInputElement).value)}
                                className={adminInputClass} />
                        </label>
                        <div className="flex gap-2 pt-1">
                            <Button variant="secondary" size="md" className="flex-1" onClick={onClose}>Cancel</Button>
                            <Button type="submit" size="md" className="flex-1" disabled={!password || busy}>
                                {busy && <Loader2 className="w-4 h-4 animate-spin" />} Create link
                            </Button>
                        </div>
                    </>
                )}
            </form>
        </Modal>
    );
}
