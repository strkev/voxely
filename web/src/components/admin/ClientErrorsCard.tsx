import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import toast from '@/lib/toast';
import { Check, ChevronDown, Loader2, RotateCcw, Trash2 } from '@/lib/icons';
import { Button } from '@/components/ui/Button';
import type { ClientError } from './types';
import { ago } from './format';
import { Card } from './ui';

/**
 * JavaScript errors reported by browsers (lib/error-report.ts). Anonymous and
 * kept only in the server's memory, so the list starts empty after a restart.
 */
export function ClientErrorsCard() {
    const [errors, setErrors] = useState<ClientError[] | null>(null);
    const [max, setMax] = useState(100);
    const [open, setOpen] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);

    const load = async () => {
        const r = await api<{ errors: ClientError[]; max: number }>('/api/admin/client-errors');
        if (r.ok) { setErrors(r.data.errors); setMax(r.data.max); }
    };

    useEffect(() => {
        load();
        const t = setInterval(() => { if (!document.hidden) load(); }, 60_000);
        return () => clearInterval(t);
    }, []);

    const clear = async () => {
        setBusy(true);
        const r = await api('/api/admin/client-errors', { method: 'DELETE' });
        setBusy(false);
        if (r.ok) { setErrors([]); toast.success('Error list cleared'); }
        else toast.error(r.data.error ?? 'Could not clear');
    };

    const total = errors?.reduce((n, e) => n + e.count, 0) ?? 0;

    return (
        <Card title={`App errors${errors?.length ? ` (${errors.length})` : ''}`} right={
            <div className="flex items-center gap-1">
                {!!errors?.length && (
                    <Button variant="ghost" size="compact" onClick={clear} disabled={busy}>
                        {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />} Clear
                    </Button>
                )}
                <button onClick={load} title="Reload" aria-label="Reload errors" className="p-1.5 rounded-lg text-text-muted hover:bg-surface-3">
                    <RotateCcw className="w-4 h-4" />
                </button>
            </div>
        }>
            {!errors ? (
                <div className="flex justify-center py-6"><Loader2 className="w-5 h-5 animate-spin text-primary" /></div>
            ) : errors.length === 0 ? (
                <p className="flex items-center gap-2 text-sm text-text-muted">
                    <Check className="w-4 h-4 text-success" /> No errors reported since the last restart.
                </p>
            ) : (
                <>
                    <ul className="divide-y divide-line-subtle -my-2">
                        {errors.map(e => {
                            const expanded = open === e.id;
                            return (
                                <li key={e.id} className="py-3">
                                    <button
                                        type="button"
                                        onClick={() => setOpen(expanded ? null : e.id)}
                                        aria-expanded={expanded}
                                        className="w-full flex items-start gap-3 text-left"
                                    >
                                        <span className="shrink-0 min-w-9 px-1.5 py-0.5 rounded-md bg-danger-soft text-danger text-xs font-semibold text-center tabular-nums">
                                            {e.count}×
                                        </span>
                                        <span className="min-w-0 flex-1">
                                            <span className="block text-sm text-text-main font-medium break-words">{e.message}</span>
                                            <span className="block text-xs text-text-muted mt-0.5">
                                                {e.source} · {(e.pages ?? []).join(', ') || '–'} · last {ago(e.lastSeen)}
                                            </span>
                                        </span>
                                        <ChevronDown className={`w-4 h-4 text-text-muted shrink-0 mt-0.5 transition-transform ${expanded ? 'rotate-180' : ''}`} />
                                    </button>
                                    {expanded && (
                                        <div className="mt-2 ml-12 space-y-2 text-xs text-text-muted">
                                            <p>First {ago(e.firstSeen)} · {(e.browsers ?? []).join(', ') || 'unknown browser'}</p>
                                            {e.stack && (
                                                <pre className="p-3 rounded-xl bg-surface-2 border border-line-subtle text-text-main overflow-x-auto whitespace-pre text-[11px] leading-relaxed">{e.stack}</pre>
                                            )}
                                        </div>
                                    )}
                                </li>
                            );
                        })}
                    </ul>
                    <p className="text-xs text-text-muted mt-4">
                        {total} reports. Anonymous and kept only in memory (at most {max} different errors); a restart empties the list.
                    </p>
                </>
            )}
        </Card>
    );
}
