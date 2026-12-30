/**
 * Admin panel: server load, realtime usage, account statistics and the list
 * of accounts with actions (export, sign out, invite right, delete). Visible
 * only to users granted with `voxely-admin admins allow <name>` on the
 * server; admin rights themselves are only changed there.
 *
 * The parts live in components/admin/.
 */
import { useEffect, useState } from 'react';
import { useRouter } from '@/lib/router';
import { api } from '@/lib/api';
import { useAuthStore } from '@/store/useAuthStore';
import { ChevronLeft, ShieldCheck, Loader2 } from '@/lib/icons';
import type { AdminUser, Overview } from '@/components/admin/types';
import { bits, bytes, date, duration, pct } from '@/components/admin/format';
import { CHART, Card, LineChart, Meter, Stat } from '@/components/admin/ui';
import { UpdateCard } from '@/components/admin/UpdateCard';
import { UsersCard } from '@/components/admin/UsersCard';
import { ClientErrorsCard } from '@/components/admin/ClientErrorsCard';
import { DeleteUserModal, ResetPasswordModal } from '@/components/admin/UserActions';

/** The days with guests as numbers, newest first. */
function DayTable({ days }: { days: Overview['guests'] }) {
    const rows = days.filter(d => d.invited || d.joined).reverse();
    return (
        <div className="mt-4 max-h-56 overflow-y-auto">
            <table className="w-full text-sm tabular-nums">
                <thead>
                    <tr className="text-left text-xs text-text-muted">
                        <th className="py-1.5 font-medium">Day</th>
                        <th className="py-1.5 font-medium text-right">Invited</th>
                        <th className="py-1.5 font-medium text-right">Joined</th>
                    </tr>
                </thead>
                <tbody className="divide-y divide-line-subtle text-text-main">
                    {rows.map(d => (
                        <tr key={d.day}>
                            <td className="py-1.5">{date(`${d.day}T00:00`)}</td>
                            <td className="py-1.5 text-right">{d.invited}</td>
                            <td className="py-1.5 text-right">{d.joined}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

export default function AdminPage() {
    const { user, isAdmin, isLoading } = useAuthStore();
    const router = useRouter();
    const [data, setData] = useState<Overview | null>(null);
    const [users, setUsers] = useState<AdminUser[] | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [range, setRange] = useState<30 | 90 | 365>(90);
    const [deleting, setDeleting] = useState<AdminUser | null>(null);
    const [resetting, setResetting] = useState<AdminUser | null>(null);

    useEffect(() => {
        if (isLoading) return;
        if (!user) router.push('/login?redirect=/admin');
        else if (!isAdmin) router.push('/dashboard');
    }, [user, isAdmin, isLoading, router]);

    const loadUsers = async () => {
        const r = await api<{ users: AdminUser[] }>('/api/admin/users');
        if (r.ok) setUsers(r.data.users);
    };

    useEffect(() => {
        if (!user || !isAdmin) return;
        let alive = true;
        const load = async () => {
            if (document.hidden) return;
            const r = await api<Overview>('/api/admin/overview');
            if (!alive) return;
            if (r.ok) { setData(r.data); setError(null); }
            else setError(r.status === 403 ? 'Admin rights were withdrawn.' : r.data.error ?? 'Could not load');
        };
        load();
        loadUsers();
        const t = setInterval(load, 10_000);
        const u = setInterval(loadUsers, 60_000);
        return () => { alive = false; clearInterval(t); clearInterval(u); };
    }, [user, isAdmin]);

    if (!user || !isAdmin) return null;

    const sys = data?.system;
    const hist = data?.history ?? [];
    const histLabels = hist.map(s => new Date(s.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
    const growth = (data?.growth ?? []).slice(-range);
    const guests = (data?.guests ?? []).slice(-range);
    const today = data?.guests.at(-1);
    const services = sys?.services.filter(s => s.detected) ?? [];

    return (
        <div className="flex-1 w-full max-w-6xl mx-auto px-4 py-8 sm:py-12 space-y-6">
            <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                    <button onClick={() => router.back()} className="flex items-center gap-1.5 text-sm text-text-muted hover:text-text-main transition-colors mb-3">
                        <ChevronLeft className="w-4 h-4" /> Back
                    </button>
                    <h1 className="text-2xl font-bold text-text-main flex items-center gap-2">
                        <ShieldCheck className="w-6 h-6 text-primary" /> Admin
                    </h1>
                </div>
                {data?.process && (
                    <div className="text-right text-xs sm:text-xs leading-snug text-text-muted space-y-0.5 shrink-0">
                        <p>Voxely <span className="text-text-main font-medium">{data.process.version}</span><span className="hidden sm:inline"> · {data.process.goVersion}</span></p>
                        <p>running for {duration((Date.now() - new Date(data.process.startedAt).getTime()) / 1000)}</p>
                        {sys?.uptime ? <p>server up {duration(sys.uptime)}</p> : null}
                        <p className="flex items-center justify-end gap-1.5">
                            <span className={`w-2 h-2 rounded-full ${data.livekit ? 'bg-status-online' : 'bg-danger-strong'}`} />
                            Media server {data.livekit ? 'reachable' : 'not reachable'}
                        </p>
                    </div>
                )}
            </div>

            {error && <div className="p-3 bg-danger-soft text-danger rounded-xl text-sm">{error}</div>}
            {!data && !error && (
                <div className="flex justify-center py-20"><Loader2 className="w-6 h-6 animate-spin text-primary" /></div>
            )}

            {data && <UpdateCard />}

            {data && (
                <>
                    {/* Live usage */}
                    <Card title="Right now" right={<span className="text-xs text-text-muted">updates every 10 s</span>}>
                        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-5">
                            <Stat label="Online" value={data.realtime.onlineUsers} hint={`${data.realtime.connections} connections`} />
                            <Stat label="In rooms" value={data.realtime.inRooms} hint={data.realtime.guests ? `${data.realtime.guests} without an account` : undefined} />
                            <Stat label="Rooms in use" value={data.realtime.rooms} />
                            <Stat label="Ringing calls" value={data.realtime.ringingCalls} />
                            <Stat label="Active today" value={data.realtime.activeToday} hint="had the app open" />
                            <Stat label="Accounts" value={data.users.total} hint={`+${data.users.new7d} in 7 days`} />
                        </div>
                    </Card>

                    {/* Server load */}
                    <div className="grid lg:grid-cols-2 gap-6">
                        <Card title="Server load">
                            {sys?.available ? (
                                <div className="space-y-4">
                                    <Meter label={`CPU (${sys.cores} cores)`} value={sys.cpu ?? 0} max={100}
                                        text={`${pct(sys.cpu)} · load ${sys.load.map(l => l.toFixed(2)).join(' ')}`} />
                                    <Meter label="Memory" value={sys.memUsed} max={sys.memTotal} text={`${bytes(sys.memUsed)} of ${bytes(sys.memTotal)}`} />
                                    {sys.swapTotal > 0 && <Meter label="Swap" value={sys.swapUsed} max={sys.swapTotal} text={`${bytes(sys.swapUsed)} of ${bytes(sys.swapTotal)}`} />}
                                    {sys.diskTotal > 0 && <Meter label="Disk /" value={sys.diskTotal - sys.diskFree} max={sys.diskTotal} text={`${bytes(sys.diskFree)} free of ${bytes(sys.diskTotal)}`} />}
                                </div>
                            ) : (
                                <p className="text-sm text-text-muted">
                                    System values are not available here. They are read from <code>/proc</code> and only exist on the Linux server.
                                    If this is the server: remove <code>ProcSubset=pid</code> from <code>voxely.service</code> (see BETRIEB.md).
                                </p>
                            )}
                        </Card>

                        <Card title="Services">
                            {services.length > 0 ? (
                                <div className="divide-y divide-line-subtle -my-2">
                                    {services.map(s => (
                                        <div key={s.name} className="flex items-center justify-between py-3 text-sm">
                                            <span className="flex items-center gap-2 text-text-main font-medium">
                                                <span className={`w-2 h-2 rounded-full ${s.running ? 'bg-status-online' : 'bg-danger-strong'}`} />
                                                {s.name}
                                            </span>
                                            <span className="text-text-muted tabular-nums">{bytes(s.memory)} RAM · {pct(s.cpu)} CPU</span>
                                        </div>
                                    ))}
                                </div>
                            ) : (
                                <p className="text-sm text-text-muted">Per-service values come from the systemd cgroups and are only available on the server.</p>
                            )}
                            {data.process && (
                                <p className="text-xs text-text-muted mt-4">
                                    Voxely process: {bytes(data.process.heapAlloc)} heap · {bytes(data.process.sys)} from OS · {data.process.goroutines} goroutines ·
                                    database {bytes(data.users.databaseSize)}
                                </p>
                            )}
                        </Card>
                    </div>

                    {hist.length > 1 && (
                        <div className="grid lg:grid-cols-2 gap-6">
                            <Card title="Last hour – CPU and memory">
                                <LineChart labels={histLabels} format={n => `${n.toFixed(0)} %`} series={[
                                    { label: 'CPU', color: CHART.primary, values: hist.map(s => s.cpu) },
                                    { label: 'Memory', color: CHART.blue, values: hist.map(s => (sys?.memTotal ? (s.memUsed / sys.memTotal) * 100 : null)) },
                                ]} />
                            </Card>
                            <Card title="Last hour – network">
                                <LineChart labels={histLabels} format={bits} series={[
                                    { label: 'In', color: CHART.green, values: hist.map(s => s.netRx) },
                                    { label: 'Out', color: CHART.violet, values: hist.map(s => s.netTx) },
                                ]} />
                            </Card>
                            <Card title="Last hour – usage" className="lg:col-span-2">
                                <LineChart labels={histLabels} format={n => n.toFixed(0)} height={110} series={[
                                    { label: 'Online', color: CHART.primary, values: hist.map(s => s.online) },
                                    { label: 'In rooms', color: CHART.blue, values: hist.map(s => s.inRooms) },
                                    { label: 'Rooms', color: CHART.amber, values: hist.map(s => s.rooms) },
                                ]} />
                            </Card>
                        </div>
                    )}

                    {/* Accounts */}
                    <Card title="Accounts">
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-5">
                            <Stat label="Total" value={data.users.total} hint={`+${data.users.new30d} in 30 days`} />
                            <Stat label="Active 24 h" value={data.users.active24h} hint={`${data.users.active7d} in 7 days`} />
                            <Stat label="Saved rooms" value={data.users.rooms} />
                            <Stat label="Open invite codes" value={data.users.openInvites} />
                        </div>
                    </Card>

                    <div className="grid gap-6">
                        <Card title="Accounts over time" right={
                            <div className="flex gap-1">
                                {([30, 90, 365] as const).map(d => (
                                    <button key={d} onClick={() => setRange(d)}
                                        className={`px-2.5 py-1 rounded-lg text-xs font-medium ${range === d ? 'bg-primary text-white' : 'text-text-muted hover:bg-surface-3'}`}>
                                        {d === 365 ? '1 y' : `${d} d`}
                                    </button>
                                ))}
                            </div>
                        }>
                            <LineChart labels={growth.map(g => g.day)} format={n => n.toFixed(0)}
                                series={[{ label: 'Accounts', color: CHART.primary, values: growth.map(g => g.total) }]}
                                bars={{ label: 'Registered', color: CHART.blue, values: growth.map(g => g.registered) }} />
                            <p className="text-xs text-text-muted mt-3">From the registration dates of existing accounts – deleted accounts do not appear here.</p>
                        </Card>
                        <Card title="Guests per day" right={
                            <span className="text-xs text-text-muted tabular-nums">today: {today?.invited ?? 0} invited, {today?.joined ?? 0} joined</span>
                        }>
                            {guests.length > 0 ? (
                                <>
                                    <LineChart labels={guests.map(g => g.day)} format={n => n.toFixed(0)}
                                        series={[{ label: 'Joined', color: CHART.primary, values: guests.map(g => g.joined) }]}
                                        bars={{ label: 'Invited', color: CHART.blue, values: guests.map(g => g.invited) }} />
                                    <DayTable days={guests} />
                                </>
                            ) : (
                                <p className="text-sm text-text-muted">Nobody without an account has been invited yet.</p>
                            )}
                            <p className="text-xs text-text-muted mt-3">
                                Invited: guest links created. Joined: links that were used. Only these numbers are stored, no names.
                            </p>
                        </Card>
                    </div>

                    <ClientErrorsCard />

                    <UsersCard users={users} me={user.id} onReload={loadUsers} onDelete={setDeleting} onReset={setResetting} />
                </>
            )}
            {resetting && <ResetPasswordModal user={resetting} onClose={() => setResetting(null)} />}
            {deleting && (
                <DeleteUserModal user={deleting} onClose={() => setDeleting(null)} onDeleted={() => { setDeleting(null); loadUsers(); }} />
            )}
        </div>
    );
}
