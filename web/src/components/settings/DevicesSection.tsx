import React, { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { Loader2, LogOut, Monitor } from '@/lib/icons';
import { Button } from '@/components/ui/Button';

interface Device {
    id: string;
    device: string;
    createdAt: string;
    lastSeenAt: string;
    current: boolean;
    online: boolean;
}

function ago(iso: string): string {
    const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
    if (s < 3600) return 'within the last hour';
    if (s < 86400) return `${Math.round(s / 3600)} h ago`;
    return `${Math.round(s / 86400)} d ago`;
}

/** Signed-in devices with the option to sign out any of them. */
export function DevicesSection({ refreshKey = 0 }: { refreshKey?: number }) {
    const [devices, setDevices] = useState<Device[] | null>(null);
    const [busy, setBusy] = useState<string | null>(null);
    const [error, setError] = useState('');

    const load = useCallback(async () => {
        const r = await api<{ devices: Device[] }>('/api/auth/devices');
        if (r.ok) setDevices(r.data.devices);
        else setError(r.data.error || 'Could not load devices');
    }, []);

    useEffect(() => {
        void load();
    }, [load, refreshKey]);

    const signOut = async (id: string) => {
        setBusy(id);
        setError('');
        const r = await api(`/api/auth/devices/${id}`, { method: 'DELETE' });
        setBusy(null);
        if (!r.ok) setError(r.data.error || 'Could not sign out the device');
        void load();
    };

    const signOutOthers = async () => {
        setBusy('others');
        setError('');
        const r = await api('/api/auth/devices/sign-out-others', { method: 'POST', body: {} });
        setBusy(null);
        if (!r.ok) setError(r.data.error || 'Could not sign out the other devices');
        void load();
    };

    const others = devices?.filter(d => !d.current).length ?? 0;

    return (
        <div className="space-y-4">
            <h4 className="text-xs font-bold text-text-muted uppercase tracking-widest px-1">Signed-in Devices</h4>
            {!devices && !error && <Loader2 className="w-5 h-5 animate-spin text-text-muted" />}
            {devices && (
                <ul className="space-y-2">
                    {devices.map(d => (
                        <li key={d.id} className="flex items-center gap-3 p-3 rounded-2xl border border-line-subtle bg-surface-2">
                            <Monitor className="w-5 h-5 text-text-muted shrink-0" />
                            <div className="min-w-0 flex-1">
                                <p className="text-sm font-semibold truncate">
                                    {d.device || 'Unknown device'}
                                    {d.current && <span className="ml-2 text-xs font-bold text-primary uppercase">This device</span>}
                                </p>
                                <p className="text-xs text-text-muted">
                                    {d.online ? 'Active now' : `Last active ${ago(d.lastSeenAt)}`} · signed in {new Date(d.createdAt).toLocaleDateString()}
                                </p>
                            </div>
                            {!d.current && (
                                <Button
                                    variant="danger-outline"
                                    size="compact"
                                    onClick={() => signOut(d.id)}
                                    disabled={busy !== null}
                                    aria-label={`Sign out ${d.device}`}
                                >
                                    {busy === d.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <LogOut className="w-4 h-4" />}
                                    Sign out
                                </Button>
                            )}
                        </li>
                    ))}
                </ul>
            )}
            {others > 0 && (
                <Button variant="danger-outline" size="md" className="w-full" onClick={signOutOthers} disabled={busy !== null}>
                    {busy === 'others' ? <Loader2 className="w-4 h-4 animate-spin" /> : `Sign out all other devices (${others})`}
                </Button>
            )}
            {error && <div className="p-3 bg-danger-soft text-danger rounded-2xl text-xs text-center">{error}</div>}
        </div>
    );
}
