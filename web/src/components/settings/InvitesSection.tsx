import React, { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { Check, Link2, Loader2, Trash2, UserPlus, X } from '@/lib/icons';
import { Button } from '@/components/ui/Button';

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

    const hide = async (code: string) => {
        setError('');
        // Optimistic: the entry disappears at once.
        setData(d => (d ? { ...d, invites: d.invites?.filter(i => i.code !== code) } : d));
        const r = await api(`/api/invites/${code}/hide`, { method: 'POST' });
        if (!r.ok) {
            setError(r.data.error || 'Could not remove the code');
            await load();
        }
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
            <Button size="md" className="w-full" onClick={create} disabled={busy || openCount >= (data.maxOpen ?? 5)}>
                {busy ? <Loader2 className="w-5 h-5 animate-spin" /> : <UserPlus className="w-5 h-5" />}
                {openCount >= (data.maxOpen ?? 5) ? `Maximum of ${data.maxOpen} open codes reached` : 'Create invite code'}
            </Button>
            {invites.length > 0 && (
                <ul className="space-y-2">
                    {invites.slice(0, 20).map(inv => {
                        const st = status(inv);
                        return (
                            <li key={inv.code} className="flex items-center gap-3 p-3 rounded-2xl border border-line-subtle bg-surface-2">
                                <div className={`min-w-0 flex-1 ${st.open ? '' : 'opacity-60'}`}>
                                    <p className="text-sm font-mono font-bold tracking-wider">{inv.code}</p>
                                    <p className="text-xs text-text-muted truncate">{st.label}</p>
                                </div>
                                {st.open && (
                                    <>
                                        <Button
                                            variant="secondary"
                                            size="compact"
                                            onClick={() => copy(inv)}
                                            aria-label={`Copy invite link ${inv.code}`}
                                        >
                                            {copied === inv.code ? <Check className="w-4 h-4 text-success" /> : <Link2 className="w-4 h-4" />}
                                            {copied === inv.code ? 'Copied' : 'Copy link'}
                                        </Button>
                                        <Button
                                            variant="danger-outline"
                                            size="compact"
                                            className="w-9 px-0"
                                            onClick={() => revoke(inv.code)}
                                            aria-label={`Revoke ${inv.code}`}
                                            title="Revoke"
                                        >
                                            <Trash2 className="w-4 h-4" />
                                        </Button>
                                    </>
                                )}
                                {!st.open && (
                                    <button
                                        type="button"
                                        onClick={() => hide(inv.code)}
                                        aria-label={`Remove ${inv.code} from the list`}
                                        title="Remove from list"
                                        className="w-8 h-8 shrink-0 flex items-center justify-center rounded-lg text-text-muted hover:text-text-main hover:bg-tint transition-colors"
                                    >
                                        <X className="w-4 h-4" />
                                    </button>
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
