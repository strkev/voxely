import React, { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { Check, Link2, Loader2, Trash2, UserPlus } from '@/lib/icons';

interface Invite {
    code: string;
    link: string;
    createdAt: string;
    expiresAt: string;
    usedBy: string | null;
    usedAt: string | null;
    revokedAt: string | null;
}

interface InvitesResponse {
    allowed: boolean;
    maxOpen?: number;
    ttlHours?: number;
    invites?: Invite[];
}

function status(inv: Invite): { label: string; open: boolean } {
    if (inv.usedAt) return { label: `Used by ${inv.usedBy ?? 'a deleted account'}`, open: false };
    if (inv.revokedAt) return { label: 'Revoked', open: false };
    if (new Date(inv.expiresAt).getTime() < Date.now()) return { label: 'Expired', open: false };
    return { label: `Valid until ${new Date(inv.expiresAt).toLocaleString()}`, open: true };
}

/**
 * Single-use invite codes for friends. Only visible for users the admin
 * allowed (`voxely-admin invites allow <name>`). Whoever registers with a
 * code becomes a friend automatically.
 */
export function InvitesSection() {
    const [data, setData] = useState<InvitesResponse | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [copied, setCopied] = useState<string | null>(null);

    const load = useCallback(async () => {
        const r = await api<InvitesResponse>('/api/invites');
        if (r.ok) setData(r.data);
    }, []);

    useEffect(() => {
        void load();
    }, [load]);

    if (!data?.allowed) return null;

    const invites = data.invites ?? [];
    const openCount = invites.filter(i => status(i).open).length;

    const create = async () => {
        setBusy(true);
        setError('');
        const r = await api<{ link: string }>('/api/invites', { method: 'POST', body: {} });
        setBusy(false);
        if (!r.ok) setError(r.data.error || 'Could not create an invite code');
        await load();
    };

    const revoke = async (code: string) => {
        setError('');
        const r = await api(`/api/invites/${code}`, { method: 'DELETE' });
        if (!r.ok) setError(r.data.error || 'Could not revoke the code');
        await load();
    };

    const copy = async (inv: Invite) => {
        try {
            await navigator.clipboard.writeText(inv.link);
            setCopied(inv.code);
            setTimeout(() => setCopied(c => (c === inv.code ? null : c)), 2000);
        } catch {
            setError('Copy failed – the code is ' + inv.code);
        }
    };

    return (
        <div className="space-y-4">
            <h4 className="text-xs font-bold text-text-muted uppercase tracking-widest px-1">Invite Friends</h4>
            <p className="text-xs text-text-muted px-1 leading-relaxed">
                Each code works once and expires after {Math.round((data.ttlHours ?? 168) / 24)} days. Whoever registers
                with it becomes your friend automatically.
            </p>
            <button
                type="button"
                onClick={create}
                disabled={busy || openCount >= (data.maxOpen ?? 5)}
                className="w-full h-12 rounded-2xl bg-primary text-white text-sm font-bold shadow-lg shadow-primary/20 hover:bg-primary-hover active:scale-[0.98] transition-all disabled:opacity-60 flex items-center justify-center gap-2"
            >
                {busy ? <Loader2 className="w-5 h-5 animate-spin" /> : <UserPlus className="w-5 h-5" />}
                {openCount >= (data.maxOpen ?? 5) ? `Maximum of ${data.maxOpen} open codes reached` : 'Create invite code'}
            </button>
            {invites.length > 0 && (
                <ul className="space-y-2">
                    {invites.slice(0, 20).map(inv => {
                        const st = status(inv);
                        return (
                            <li key={inv.code} className={`flex items-center gap-3 p-3 rounded-2xl border border-line-subtle bg-surface-2 ${st.open ? '' : 'opacity-60'}`}>
                                <div className="min-w-0 flex-1">
                                    <p className="text-sm font-mono font-bold tracking-wider">{inv.code}</p>
                                    <p className="text-xs text-text-muted truncate">{st.label}</p>
                                </div>
                                {st.open && (
                                    <>
                                        <button
                                            type="button"
                                            onClick={() => copy(inv)}
                                            className="h-9 px-3 rounded-xl text-xs font-bold border border-line bg-surface hover:border-primary flex items-center gap-1.5"
                                            aria-label={`Copy invite link ${inv.code}`}
                                        >
                                            {copied === inv.code ? <Check className="w-4 h-4 text-success" /> : <Link2 className="w-4 h-4" />}
                                            {copied === inv.code ? 'Copied' : 'Copy link'}
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => revoke(inv.code)}
                                            className="h-9 w-9 rounded-xl border border-danger-line bg-surface text-danger hover:border-danger flex items-center justify-center"
                                            aria-label={`Revoke ${inv.code}`}
                                            title="Revoke"
                                        >
                                            <Trash2 className="w-4 h-4" />
                                        </button>
                                    </>
                                )}
                            </li>
                        );
                    })}
                </ul>
            )}
            {error && <div className="p-3 bg-danger-soft text-danger rounded-2xl text-xs text-center">{error}</div>}
        </div>
    );
}
