import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import toast from '@/lib/toast';
import { AlertCircle, ArrowUp, Check, Loader2, RotateCcw } from '@/lib/icons';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import type { UpdateInfo } from './types';
import { ago, date } from './format';
import { Card, adminInputClass } from './ui';
import { proofOrPassword } from './password';

/** Installed vs. latest release, and starting a self-update. */
export function UpdateCard() {
    const [info, setInfo] = useState<UpdateInfo | null>(null);
    const [checking, setChecking] = useState(false);
    const [confirm, setConfirm] = useState(false);
    const [unreachable, setUnreachable] = useState(false);

    const busy = info?.status && (info.status.state === 'requested' || info.status.state === 'running')
        && Date.now() - new Date(info.status.at).getTime() < 15 * 60_000;

    const load = async () => {
        const r = await api<UpdateInfo>('/api/admin/update');
        if (r.ok) { setInfo(r.data); setUnreachable(false); }
        else if (r.status === 0 || r.status >= 500) setUnreachable(true); // restarting
    };

    useEffect(() => {
        load();
        const t = setInterval(load, busy || unreachable ? 3000 : 60_000);
        return () => clearInterval(t);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [busy, unreachable]);

    // The page still runs the old code after an update: reload once it is done.
    useEffect(() => {
        if (info?.status?.state === 'done' && info.status.to === info.current && sessionStorage.getItem('voxely-updating') === info.status.to) {
            sessionStorage.removeItem('voxely-updating');
            toast.success(`Updated to ${info.current}`);
            setTimeout(() => window.location.reload(), 1500);
        }
    }, [info]);

    const check = async () => {
        setChecking(true);
        const r = await api<UpdateInfo>('/api/admin/update/check', { method: 'POST' });
        setChecking(false);
        if (r.ok) {
            setInfo(r.data);
            if (r.data.error) toast.error(`Check failed: ${r.data.error}`);
            else if (!r.data.available) toast.success('Voxely is up to date');
        } else toast.error(r.data.error ?? 'Check failed');
    };

    if (!info) return null;
    const st = info.status;
    const showStatus = st && (busy || Date.now() - new Date(st.at).getTime() < 24 * 3600_000);

    return (
        <Card title="Updates" right={
            <button onClick={check} disabled={checking || !!busy}
                className="flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-medium border border-line text-text-main hover:bg-surface-2 disabled:opacity-50">
                {checking ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RotateCcw className="w-3.5 h-3.5" />} Check now
            </button>
        }>
            <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="text-sm space-y-1">
                    <p className="text-text-main">
                        Installed <span className="font-semibold">{info.current}</span>
                        {info.latest && <> · latest release{' '}
                            {info.releaseUrl
                                ? <a href={info.releaseUrl} target="_blank" rel="noopener noreferrer" className="font-semibold text-primary hover:underline">{info.latest}</a>
                                : <span className="font-semibold">{info.latest}</span>}
                        </>}
                    </p>
                    <p className="text-xs text-text-muted">
                        {info.error ? <span className="text-danger">Last check failed: {info.error}</span>
                            : info.checkedAt ? `Checked ${ago(info.checkedAt)}${info.publishedAt ? ` · released ${date(info.publishedAt)}` : ''}` : 'Not checked yet'}
                    </p>
                </div>
                {info.available && !busy && (
                    info.helper ? (
                        <Button size="md" onClick={() => setConfirm(true)}>
                            <ArrowUp className="w-4 h-4" /> Update to {info.latest}
                        </Button>
                    ) : (
                        <p className="text-xs text-text-muted max-w-sm">
                            Update available. To start it from here, install the update helper once (see BETRIEB.md), or run
                            <code className="mx-1">sudo voxely-self-update</code> on the server.
                        </p>
                    )
                )}
                {!info.available && info.latest && !info.error && !busy && (
                    /^v\d+\.\d+\.\d+$/.test(info.current)
                        ? <span className="flex items-center gap-1.5 text-sm text-success"><Check className="w-4 h-4" /> Up to date</span>
                        : <span className="text-xs text-text-muted">Development build – no updates offered</span>
                )}
            </div>

            {(showStatus || unreachable) && (
                <div className={`mt-4 p-3 rounded-xl text-sm flex items-start gap-2 ${
                    st?.state === 'failed' ? 'bg-danger-soft text-danger' : st?.state === 'done' && !unreachable ? 'bg-success-soft text-success' : 'bg-surface-2 text-text-main'
                }`}>
                    {unreachable || busy ? <Loader2 className="w-4 h-4 animate-spin shrink-0 mt-0.5" />
                        : st?.state === 'failed' ? <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" /> : <Check className="w-4 h-4 shrink-0 mt-0.5" />}
                    <div>
                        {unreachable ? 'Voxely is restarting…' : (
                            <>
                                <p className="font-medium">
                                    {st!.state === 'requested' ? `Update to ${st!.to} requested – waiting for the helper…`
                                        : st!.state === 'running' ? `Updating ${st!.from} → ${st!.to}: ${st!.step}`
                                            : st!.state === 'done' ? (st!.step === 'up to date' ? 'Already up to date' : `Updated ${st!.from} → ${st!.to}`)
                                                : `Update to ${st!.to || 'the latest release'} failed`}
                                </p>
                                {st!.message && <p className="text-xs opacity-80 mt-0.5">{st!.message}</p>}
                                <p className="text-xs opacity-60 mt-0.5">{st!.by ? `by ${st!.by} · ` : ''}{ago(st!.at)}</p>
                            </>
                        )}
                    </div>
                </div>
            )}

            {confirm && info.latest && (
                <UpdateConfirmModal version={info.latest} current={info.current} onClose={() => setConfirm(false)}
                    onStarted={i => { setConfirm(false); setInfo(i); sessionStorage.setItem('voxely-updating', info.latest!); }} />
            )}
        </Card>
    );
}

function UpdateConfirmModal({ version, current, onClose, onStarted }: { version: string; current: string; onClose: () => void; onStarted: (i: UpdateInfo) => void }) {
    const [password, setPassword] = useState('');
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);

    const submit = async (e: Event) => {
        e.preventDefault();
        if (!password) return;
        setBusy(true);
        setError(null);
        const r = await api<UpdateInfo>('/api/admin/update', { method: 'POST', body: { version, password: await proofOrPassword(password) } });
        setBusy(false);
        if (!r.ok) { setError(r.data.error ?? 'Could not start the update'); return; }
        onStarted(r.data);
    };

    return (
        <Modal onClose={busy ? undefined : onClose} labelledBy="admin-update-title" className="bg-surface shadow-2xl max-w-sm">
            <form onSubmit={submit} className="p-7 space-y-4">
                <div className="flex items-center justify-center w-14 h-14 rounded-2xl bg-primary/10 mx-auto">
                    <ArrowUp className="w-7 h-7 text-primary" />
                </div>
                <h2 id="admin-update-title" className="text-xl font-bold text-text-main text-center">Update to {version}?</h2>
                <p className="text-sm text-text-muted text-center leading-relaxed">
                    The server downloads {version} from GitHub, checks it and restarts Voxely ({current} → {version}).
                    Running calls drop for a few seconds. If the new version does not start, {current} is restored automatically.
                </p>
                {error && <div className="p-3 bg-danger-soft text-danger rounded-xl text-sm text-center">{error}</div>}
                <label className="block text-xs text-text-muted">
                    Your password
                    <input type="password" autoComplete="current-password" value={password} onInput={e => setPassword((e.target as HTMLInputElement).value)}
                        className={adminInputClass} />
                </label>
                <div className="flex gap-2 pt-1">
                    <Button variant="secondary" size="md" className="flex-1" onClick={onClose}>Cancel</Button>
                    <Button type="submit" size="md" className="flex-1" disabled={!password || busy}>
                        {busy && <Loader2 className="w-4 h-4 animate-spin" />} Update
                    </Button>
                </div>
            </form>
        </Modal>
    );
}
