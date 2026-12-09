/**
 * Admin panel: server load, realtime usage, account statistics and the list
 * of accounts with actions (export, sign out, invite right, delete). Visible
 * only to users granted with `voxely-admin admins allow <name>` on the
 * server; admin rights themselves are only changed there.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from '@/lib/router';
import { api } from '@/lib/api';
import { useAuthStore } from '@/store/useAuthStore';
import { getContrastColor } from '@/lib/colors';
import { ChevronLeft, Search, ShieldCheck, Loader2, RotateCcw, Download, LogOut, Trash2, UserPlus, UserMinus, ArrowUp, Check, AlertCircle } from '@/lib/icons';
import toast from '@/lib/toast';

// ── API types ────────────────────────────────────────────────────────────────

interface Service { name: string; memory: number; cpu?: number; running: boolean; detected: boolean }
interface System {
    available: boolean; cores: number; cpu: number | null; load: [number, number, number];
    memTotal: number; memUsed: number; swapTotal: number; swapUsed: number;
    diskTotal: number; diskFree: number; netRx: number | null; netTx: number | null;
    uptime: number; services: Service[];
}
interface Sample { at: string; cpu: number | null; memUsed: number; netRx: number | null; netTx: number | null; online: number; inRooms: number; rooms: number }
interface Overview {
    users: {
        total: number; new7d: number; new30d: number; active24h: number; active7d: number;
        rooms: number; openInvites: number; databaseSize: number;
    };
    growth: { day: string; total: number; registered: number }[];
    daily: { day: string; usersTotal: number; activeUsers: number; peakOnline: number; peakInRooms: number; peakRooms: number }[];
    realtime: { onlineUsers: number; connections: number; rooms: number; inRooms: number; ringingCalls: number; activeToday: number };
    system?: System;
    history?: Sample[];
    livekit?: boolean;
    process?: { version: string; goVersion: string; startedAt: string; goroutines: number; heapAlloc: number; sys: number };
}
interface UpdateStatus { state: 'requested' | 'running' | 'done' | 'failed'; from?: string; to?: string; step?: string; message?: string; by?: string; at: string }
interface UpdateInfo {
    current: string; latest?: string; available: boolean; releaseUrl?: string; publishedAt?: string;
    checkedAt?: string; error?: string; helper: boolean; status?: UpdateStatus;
}
interface AdminUser {
    id: string; name: string; avatarColor: string; createdAt: string; lastActiveAt: string | null;
    canInvite: boolean; isAdmin: boolean;
    invitedBy: string | null; online: boolean;
}

// ── Formatting ───────────────────────────────────────────────────────────────

function bytes(n: number): string {
    if (!n) return '0 B';
    const u = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
    return `${(n / 1024 ** i).toFixed(i >= 2 ? 1 : 0)} ${u[i]}`;
}
function bits(n: number | null | undefined): string {
    if (n == null) return '–';
    if (n < 1e3) return `${n.toFixed(0)} bit/s`;
    if (n < 1e6) return `${(n / 1e3).toFixed(0)} kbit/s`;
    if (n < 1e9) return `${(n / 1e6).toFixed(1)} Mbit/s`;
    return `${(n / 1e9).toFixed(2)} Gbit/s`;
}
function pct(n: number | null | undefined): string {
    return n == null ? '–' : `${n.toFixed(n < 10 ? 1 : 0)} %`;
}
function duration(sec: number): string {
    const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
    if (d) return `${d}d ${h}h`;
    if (h) return `${h}h ${m}m`;
    return `${m}m`;
}
function ago(iso: string | null): string {
    if (!iso) return 'never';
    const s = (Date.now() - new Date(iso).getTime()) / 1000;
    if (s < 60) return 'just now';
    if (s < 3600) return `${Math.floor(s / 60)} min ago`;
    if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
    if (s < 86400 * 30) return `${Math.floor(s / 86400)} d ago`;
    return new Date(iso).toLocaleDateString();
}
const date = (iso: string) => new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });

// ── Small building blocks ────────────────────────────────────────────────────

function Card({ title, right, children, className = '' }: { title: string; right?: preact.ComponentChildren; children: preact.ComponentChildren; className?: string }) {
    return (
        <section className={`bg-surface border border-gray-100 rounded-2xl shadow-flat overflow-hidden ${className}`}>
            <div className="px-5 py-3.5 border-b border-gray-100 flex items-center justify-between gap-3">
                <h2 className="text-sm font-semibold text-text-main">{title}</h2>
                {right}
            </div>
            <div className="p-5">{children}</div>
        </section>
    );
}

function Stat({ label, value, hint }: { label: string; value: preact.ComponentChildren; hint?: string }) {
    return (
        <div className="min-w-0">
            <p className="text-[11px] font-bold text-text-muted uppercase tracking-widest truncate">{label}</p>
            <p className="text-2xl font-semibold text-text-main mt-1 tabular-nums">{value}</p>
            {hint && <p className="text-xs text-text-muted mt-0.5 truncate">{hint}</p>}
        </div>
    );
}

function Meter({ label, value, max, text }: { label: string; value: number; max: number; text: string }) {
    const p = max > 0 ? Math.min(100, (value / max) * 100) : 0;
    const color = p > 90 ? 'bg-red-500' : p > 70 ? 'bg-amber-500' : 'bg-primary';
    return (
        <div>
            <div className="flex justify-between text-sm mb-1.5">
                <span className="text-text-main font-medium">{label}</span>
                <span className="text-text-muted tabular-nums">{text}</span>
            </div>
            <div className="h-2 rounded-full bg-gray-100 overflow-hidden">
                <div className={`h-full rounded-full ${color} transition-all duration-500`} style={{ width: `${p}%` }} />
            </div>
        </div>
    );
}

interface Series { label: string; color: string; values: (number | null)[] }

/** Minimal SVG line chart: shared x axis, y from 0 to the maximum. */
function LineChart({ series, labels, format, height = 140, bars }: {
    series: Series[]; labels: string[]; format: (n: number) => string; height?: number; bars?: Series;
}) {
    const [hover, setHover] = useState<number | null>(null);
    const W = 600, H = height, P = { l: 4, r: 4, t: 8, b: 4 };
    const n = labels.length;
    const all = [...series, ...(bars ? [bars] : [])].flatMap(s => s.values.filter((v): v is number => v != null));
    const maxV = Math.max(1, ...all) * 1.1;
    const x = (i: number) => P.l + (n <= 1 ? (W - P.l - P.r) / 2 : (i / (n - 1)) * (W - P.l - P.r));
    const y = (v: number) => P.t + (1 - v / maxV) * (H - P.t - P.b);
    const path = (vals: (number | null)[]) => {
        let d = '', pen = false;
        vals.forEach((v, i) => {
            if (v == null) { pen = false; return; }
            d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
            pen = true;
        });
        return d;
    };
    if (n === 0) return <p className="text-sm text-text-muted">No data yet.</p>;
    const barW = Math.min(24, Math.max(1, ((W - P.l - P.r) / Math.max(n, 1)) * 0.7));
    const hi = hover ?? n - 1;
    return (
        <div>
            <div className="flex flex-wrap gap-x-4 gap-y-1 mb-2 text-xs">
                {[...(bars ? [bars] : []), ...series].map(s => (
                    <span key={s.label} className="flex items-center gap-1.5 text-text-muted">
                        <span className="w-2.5 h-2.5 rounded-sm" style={{ background: s.color }} />
                        {s.label}: <span className="text-text-main font-medium tabular-nums">{s.values[hi] == null ? '–' : format(s.values[hi] as number)}</span>
                    </span>
                ))}
                <span className="text-text-muted ml-auto tabular-nums">{labels[hi]}</span>
            </div>
            <svg
                viewBox={`0 0 ${W} ${H}`}
                preserveAspectRatio="none"
                className="w-full block"
                style={{ height: `${H}px` }}
                onMouseLeave={() => setHover(null)}
                onMouseMove={e => {
                    const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
                    const rel = (e.clientX - r.left) / r.width;
                    setHover(Math.max(0, Math.min(n - 1, Math.round(rel * (n - 1)))));
                }}
            >
                {[0.25, 0.5, 0.75].map(f => (
                    <line key={f} x1={0} x2={W} y1={P.t + f * (H - P.t - P.b)} y2={P.t + f * (H - P.t - P.b)} stroke="currentColor" className="text-text-muted" strokeOpacity={0.15} strokeWidth={1} vectorEffect="non-scaling-stroke" />
                ))}
                {bars && bars.values.map((v, i) => v ? (
                    <rect key={i} x={x(i) - barW / 2} y={y(v)} width={barW} height={H - P.b - y(v)} fill={bars.color} opacity={0.35} />
                ) : null)}
                {series.map(s => (
                    <path key={s.label} d={path(s.values)} fill="none" stroke={s.color} strokeWidth={2} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
                ))}
                {hover != null && <line x1={x(hover)} x2={x(hover)} y1={0} y2={H} stroke="currentColor" className="text-text-muted" strokeOpacity={0.4} strokeWidth={1} vectorEffect="non-scaling-stroke" />}
            </svg>
            {/* Markers as HTML so they stay round although the SVG is stretched. */}
            <div className="relative pointer-events-none" style={{ height: `${H}px`, marginTop: `-${H}px` }}>
                {series.map(s => s.values[hi] != null && (
                    <span key={s.label} className="absolute w-2 h-2 rounded-full -translate-x-1/2 -translate-y-1/2 ring-2 ring-[var(--color-surface)]"
                        style={{ background: s.color, left: `${(x(hi) / W) * 100}%`, top: `${(y(s.values[hi] as number) / H) * 100}%` }} />
                ))}
            </div>
            <div className="flex justify-between text-[11px] text-text-muted mt-1 tabular-nums">
                <span>{labels[0]}</span>
                <span>max {format(maxV / 1.1)}</span>
                <span>{labels[n - 1]}</span>
            </div>
        </div>
    );
}

const C = { primary: '#FF5A5F', blue: '#3B82F6', green: '#10B981', amber: '#F59E0B', violet: '#8B5CF6' };

// ── Page ─────────────────────────────────────────────────────────────────────

export default function AdminPage() {
    const { user, isAdmin, isLoading } = useAuthStore();
    const router = useRouter();
    const [data, setData] = useState<Overview | null>(null);
    const [users, setUsers] = useState<AdminUser[] | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [query, setQuery] = useState('');
    const [range, setRange] = useState<30 | 90 | 365>(90);
    const [deleting, setDeleting] = useState<AdminUser | null>(null);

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

    const filtered = useMemo(() => {
        const q = query.trim().toLowerCase();
        return (users ?? []).filter(u => !q || u.name.toLowerCase().includes(q) || (u.invitedBy ?? '').toLowerCase().includes(q));
    }, [users, query]);

    if (!user || !isAdmin) return null;

    const sys = data?.system;
    const hist = data?.history ?? [];
    const histLabels = hist.map(s => new Date(s.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
    const growth = (data?.growth ?? []).slice(-range);
    const daily = data?.daily ?? [];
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
                    <div className="text-right text-[11px] sm:text-xs leading-snug text-text-muted space-y-0.5 shrink-0">
                        <p>Voxely <span className="text-text-main font-medium">{data.process.version}</span><span className="hidden sm:inline"> · {data.process.goVersion}</span></p>
                        <p>running for {duration((Date.now() - new Date(data.process.startedAt).getTime()) / 1000)}</p>
                        {sys?.uptime ? <p>server up {duration(sys.uptime)}</p> : null}
                        <p className="flex items-center justify-end gap-1.5">
                            <span className={`w-2 h-2 rounded-full ${data.livekit ? 'bg-green-500' : 'bg-red-500'}`} />
                            Media server {data.livekit ? 'reachable' : 'not reachable'}
                        </p>
                    </div>
                )}
            </div>

            {error && <div className="p-3 bg-red-50 text-red-600 rounded-xl text-sm">{error}</div>}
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
                            <Stat label="In rooms" value={data.realtime.inRooms} />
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
                                    <div className="grid grid-cols-2 gap-4 pt-1">
                                        <Stat label="Network in" value={<span className="text-lg">{bits(sys.netRx)}</span>} />
                                        <Stat label="Network out" value={<span className="text-lg">{bits(sys.netTx)}</span>} hint="media to participants" />
                                    </div>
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
                                <div className="divide-y divide-gray-100 -my-2">
                                    {services.map(s => (
                                        <div key={s.name} className="flex items-center justify-between py-3 text-sm">
                                            <span className="flex items-center gap-2 text-text-main font-medium">
                                                <span className={`w-2 h-2 rounded-full ${s.running ? 'bg-green-500' : 'bg-red-500'}`} />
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
                                    { label: 'CPU', color: C.primary, values: hist.map(s => s.cpu) },
                                    { label: 'Memory', color: C.blue, values: hist.map(s => (sys?.memTotal ? (s.memUsed / sys.memTotal) * 100 : null)) },
                                ]} />
                            </Card>
                            <Card title="Last hour – network">
                                <LineChart labels={histLabels} format={bits} series={[
                                    { label: 'In', color: C.green, values: hist.map(s => s.netRx) },
                                    { label: 'Out', color: C.violet, values: hist.map(s => s.netTx) },
                                ]} />
                            </Card>
                            <Card title="Last hour – usage" className="lg:col-span-2">
                                <LineChart labels={histLabels} format={n => n.toFixed(0)} height={110} series={[
                                    { label: 'Online', color: C.primary, values: hist.map(s => s.online) },
                                    { label: 'In rooms', color: C.blue, values: hist.map(s => s.inRooms) },
                                    { label: 'Rooms', color: C.amber, values: hist.map(s => s.rooms) },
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

                    <div className="grid lg:grid-cols-2 gap-6">
                        <Card title="Accounts over time" right={
                            <div className="flex gap-1">
                                {([30, 90, 365] as const).map(d => (
                                    <button key={d} onClick={() => setRange(d)}
                                        className={`px-2.5 py-1 rounded-lg text-xs font-medium ${range === d ? 'bg-primary text-white' : 'text-text-muted hover:bg-gray-100'}`}>
                                        {d === 365 ? '1 y' : `${d} d`}
                                    </button>
                                ))}
                            </div>
                        }>
                            <LineChart labels={growth.map(g => g.day)} format={n => n.toFixed(0)}
                                series={[{ label: 'Accounts', color: C.primary, values: growth.map(g => g.total) }]}
                                bars={{ label: 'Registered', color: C.blue, values: growth.map(g => g.registered) }} />
                            <p className="text-xs text-text-muted mt-3">From the registration dates of existing accounts – deleted accounts do not appear here.</p>
                        </Card>
                        <Card title="Activity per day">
                            {daily.length > 0 ? (
                                <LineChart labels={daily.map(d => d.day)} format={n => n.toFixed(0)} series={[
                                    { label: 'Active users', color: C.primary, values: daily.map(d => d.activeUsers) },
                                    { label: 'Peak online', color: C.blue, values: daily.map(d => d.peakOnline) },
                                    { label: 'Peak in rooms', color: C.amber, values: daily.map(d => d.peakInRooms) },
                                    { label: 'Accounts', color: C.green, values: daily.map(d => d.usersTotal) },
                                ]} />
                            ) : <p className="text-sm text-text-muted">Recorded from now on (saved every 5 minutes).</p>}
                        </Card>
                    </div>

                    {/* User list */}
                    <Card title={`Users${users ? ` (${users.length})` : ''}`} right={
                        <div className="flex items-center gap-2">
                            <div className="relative">
                                <Search className="w-4 h-4 text-text-muted absolute left-2.5 top-1/2 -translate-y-1/2" />
                                <input value={query} onInput={e => setQuery((e.target as HTMLInputElement).value)} placeholder="Search"
                                    className="pl-8 pr-3 py-1.5 text-sm rounded-xl border border-gray-200 bg-surface text-text-main w-40 sm:w-56 focus:outline-none focus:border-primary" />
                            </div>
                            <button onClick={loadUsers} title="Reload" className="p-1.5 rounded-lg text-text-muted hover:bg-gray-100"><RotateCcw className="w-4 h-4" /></button>
                        </div>
                    }>
                        {!users ? (
                            <div className="flex justify-center py-6"><Loader2 className="w-5 h-5 animate-spin text-primary" /></div>
                        ) : (
                            <div className="overflow-x-auto -mx-5 -my-5">
                                <table className="w-full text-sm">
                                    <thead>
                                        <tr className="text-left text-[11px] font-bold text-text-muted uppercase tracking-widest border-b border-gray-100">
                                            <th className="px-5 py-3">Name</th>
                                            <th className="px-3 py-3">Registered</th>
                                            <th className="px-3 py-3">Last active</th>
                                            <th className="px-3 py-3">Invited by</th>
                                            <th className="px-3 py-3">Rights</th>
                                            <th className="px-5 py-3 text-right">Actions</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-gray-100">
                                        {filtered.map(u => (
                                            <tr key={u.id} className="text-text-main">
                                                <td className="px-5 py-2.5">
                                                    <div className="flex items-center gap-2.5 min-w-0">
                                                        <span className="relative shrink-0">
                                                            <span className="w-7 h-7 rounded-full flex items-center justify-center text-[11px] font-bold"
                                                                style={{ background: u.avatarColor, color: getContrastColor(u.avatarColor) }}>
                                                                {u.name.slice(0, 2).toUpperCase()}
                                                            </span>
                                                            {u.online && <span className="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-green-500 border-2 border-white" />}
                                                        </span>
                                                        <span className="font-medium truncate" title={u.id}>{u.name}</span>
                                                    </div>
                                                </td>
                                                <td className="px-3 py-2.5 text-text-muted whitespace-nowrap">{date(u.createdAt)}</td>
                                                <td className="px-3 py-2.5 text-text-muted whitespace-nowrap">{u.online ? <span className="text-green-600">online</span> : ago(u.lastActiveAt)}</td>
                                                <td className="px-3 py-2.5 text-text-muted">{u.invitedBy ?? '–'}</td>
                                                <td className="px-3 py-2.5 whitespace-nowrap">
                                                    {u.isAdmin && <span className="inline-block px-2 py-0.5 rounded-md text-[11px] font-semibold bg-primary/10 text-primary mr-1">admin</span>}
                                                    {u.canInvite && <span className="inline-block px-2 py-0.5 rounded-md text-[11px] font-semibold bg-gray-100 text-text-muted">invites</span>}
                                                </td>
                                                <td className="px-5 py-2.5 text-right">
                                                    {u.id === user.id || u.isAdmin ? (
                                                        <span className="text-xs text-text-muted" title={u.id === user.id ? 'Use the account settings for your own account' : 'Admins can only be changed on the server (voxely-admin)'}>–</span>
                                                    ) : (
                                                        <UserActions user={u} onChanged={loadUsers} onDelete={() => setDeleting(u)} />
                                                    )}
                                                </td>
                                            </tr>
                                        ))}
                                        {filtered.length === 0 && (
                                            <tr><td colSpan={6} className="px-5 py-6 text-center text-text-muted">No users found.</td></tr>
                                        )}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </Card>
                </>
            )}
            {deleting && (
                <DeleteUserModal user={deleting} onClose={() => setDeleting(null)} onDeleted={() => { setDeleting(null); loadUsers(); }} />
            )}
        </div>
    );
}

// ── User actions ─────────────────────────────────────────────────────────────

function UserActions({ user, onChanged, onDelete }: { user: AdminUser; onChanged: () => void; onDelete: () => void }) {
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
            setPos(window.innerHeight - r.bottom < 240 ? { bottom: window.innerHeight - r.top + 4, right } : { top: r.bottom + 4, right });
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

    const item = 'w-full text-left px-4 py-2.5 text-sm flex items-center gap-2.5 text-text-main hover:bg-gray-50 transition-colors disabled:opacity-50';
    return (
        <div ref={ref} className="relative inline-block text-left">
            <button ref={btn} onClick={toggle} disabled={busy}
                className="px-3 py-1 rounded-lg text-xs font-medium border border-gray-200 text-text-main hover:bg-gray-50">
                {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : 'Manage'}
            </button>
            {open && (
                <div className="fixed w-60 z-[1000] bg-surface border border-gray-100 rounded-xl shadow-xl overflow-hidden py-1" style={pos}>
                    <button className={item} onClick={exportData}><Download className="w-4 h-4 text-text-muted" /> Export data (JSON)</button>
                    <button className={item} onClick={toggleInvites}>
                        {user.canInvite
                            ? <><UserMinus className="w-4 h-4 text-text-muted" /> Withdraw invite right</>
                            : <><UserPlus className="w-4 h-4 text-text-muted" /> Allow inviting friends</>}
                    </button>
                    {confirmLogout ? (
                        <button className={`${item} text-amber-600`} onClick={logout}><LogOut className="w-4 h-4" /> Click again to sign out</button>
                    ) : (
                        <button className={item} onClick={() => setConfirmLogout(true)}><LogOut className="w-4 h-4 text-text-muted" /> Sign out everywhere</button>
                    )}
                    <div className="my-1 h-px bg-gray-100" />
                    <button className={`${item} text-red-600`} onClick={() => { setOpen(false); onDelete(); }}><Trash2 className="w-4 h-4" /> Delete account…</button>
                </div>
            )}
        </div>
    );
}

function DeleteUserModal({ user, onClose, onDeleted }: { user: AdminUser; onClose: () => void; onDeleted: () => void }) {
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
        const r = await api(`/api/admin/users/${user.id}`, { method: 'DELETE', body: { password } });
        setBusy(false);
        if (!r.ok) { setError(r.data.error ?? 'Could not delete'); return; }
        toast.success(`Account ${user.name} deleted`);
        onDeleted();
    };

    return (
        <div className="fixed inset-0 z-[2000] flex items-center justify-center bg-black/40 backdrop-blur-sm p-4" onMouseDown={e => e.target === e.currentTarget && onClose()}>
            <form onSubmit={submit} className="bg-surface rounded-3xl shadow-2xl border border-gray-100 max-w-sm w-full p-7 space-y-4">
                <div className="flex items-center justify-center w-14 h-14 rounded-2xl bg-red-50 mx-auto">
                    <Trash2 className="w-7 h-7 text-red-500" />
                </div>
                <h2 className="text-xl font-bold text-text-main text-center">Delete {user.name}?</h2>
                <p className="text-sm text-text-muted text-center leading-relaxed">
                    The account, its friendships, requests, devices and room access are deleted permanently. This <strong>cannot be undone</strong>.
                    Export the data first if the user asked for it.
                </p>
                {error && <div className="p-3 bg-red-50 text-red-600 rounded-xl text-sm text-center">{error}</div>}
                <label className="block text-xs text-text-muted">
                    Type <strong className="text-text-main">{user.name}</strong> to confirm
                    <input value={name} onInput={e => setName((e.target as HTMLInputElement).value)} autoFocus
                        className="mt-1.5 w-full px-3 py-2.5 rounded-xl border border-gray-200 bg-surface text-text-main text-sm focus:outline-none focus:border-red-400" />
                </label>
                <label className="block text-xs text-text-muted">
                    Your password
                    <input type="password" autoComplete="current-password" value={password} onInput={e => setPassword((e.target as HTMLInputElement).value)}
                        className="mt-1.5 w-full px-3 py-2.5 rounded-xl border border-gray-200 bg-surface text-text-main text-sm focus:outline-none focus:border-red-400" />
                </label>
                <div className="flex gap-2 pt-1">
                    <button type="button" onClick={onClose} className="flex-1 py-2.5 rounded-xl border border-gray-200 text-sm font-medium text-text-main hover:bg-gray-50">Cancel</button>
                    <button type="submit" disabled={!ready || busy}
                        className="flex-1 py-2.5 rounded-xl bg-red-500 text-white text-sm font-semibold hover:bg-red-600 disabled:opacity-40 flex items-center justify-center gap-2">
                        {busy && <Loader2 className="w-4 h-4 animate-spin" />} Delete
                    </button>
                </div>
            </form>
        </div>
    );
}

// ── Updates ──────────────────────────────────────────────────────────────────

function UpdateCard() {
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
                className="flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-medium border border-gray-200 text-text-main hover:bg-gray-50 disabled:opacity-50">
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
                        {info.error ? <span className="text-red-500">Last check failed: {info.error}</span>
                            : info.checkedAt ? `Checked ${ago(info.checkedAt)}${info.publishedAt ? ` · released ${date(info.publishedAt)}` : ''}` : 'Not checked yet'}
                    </p>
                </div>
                {info.available && !busy && (
                    info.helper ? (
                        <button onClick={() => setConfirm(true)}
                            className="flex items-center gap-2 px-4 py-2 rounded-xl bg-primary text-white text-sm font-semibold hover:opacity-90">
                            <ArrowUp className="w-4 h-4" /> Update to {info.latest}
                        </button>
                    ) : (
                        <p className="text-xs text-text-muted max-w-sm">
                            Update available. To start it from here, install the update helper once (see BETRIEB.md), or run
                            <code className="mx-1">sudo voxely-self-update</code> on the server.
                        </p>
                    )
                )}
                {!info.available && info.latest && !info.error && !busy && (
                    /^v\d+\.\d+\.\d+$/.test(info.current)
                        ? <span className="flex items-center gap-1.5 text-sm text-green-600"><Check className="w-4 h-4" /> Up to date</span>
                        : <span className="text-xs text-text-muted">Development build – no updates offered</span>
                )}
            </div>

            {(showStatus || unreachable) && (
                <div className={`mt-4 p-3 rounded-xl text-sm flex items-start gap-2 ${
                    st?.state === 'failed' ? 'bg-red-50 text-red-600' : st?.state === 'done' && !unreachable ? 'bg-green-50 text-green-700' : 'bg-gray-50 text-text-main'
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
        const r = await api<UpdateInfo>('/api/admin/update', { method: 'POST', body: { version, password } });
        setBusy(false);
        if (!r.ok) { setError(r.data.error ?? 'Could not start the update'); return; }
        onStarted(r.data);
    };

    return (
        <div className="fixed inset-0 z-[2000] flex items-center justify-center bg-black/40 backdrop-blur-sm p-4" onMouseDown={e => e.target === e.currentTarget && onClose()}>
            <form onSubmit={submit} className="bg-surface rounded-3xl shadow-2xl border border-gray-100 max-w-sm w-full p-7 space-y-4">
                <div className="flex items-center justify-center w-14 h-14 rounded-2xl bg-primary/10 mx-auto">
                    <ArrowUp className="w-7 h-7 text-primary" />
                </div>
                <h2 className="text-xl font-bold text-text-main text-center">Update to {version}?</h2>
                <p className="text-sm text-text-muted text-center leading-relaxed">
                    The server downloads {version} from GitHub, checks it and restarts Voxely ({current} → {version}).
                    Running calls drop for a few seconds. If the new version does not start, {current} is restored automatically.
                </p>
                {error && <div className="p-3 bg-red-50 text-red-600 rounded-xl text-sm text-center">{error}</div>}
                <label className="block text-xs text-text-muted">
                    Your password
                    <input type="password" autoComplete="current-password" autoFocus value={password} onInput={e => setPassword((e.target as HTMLInputElement).value)}
                        className="mt-1.5 w-full px-3 py-2.5 rounded-xl border border-gray-200 bg-surface text-text-main text-sm focus:outline-none focus:border-primary" />
                </label>
                <div className="flex gap-2 pt-1">
                    <button type="button" onClick={onClose} className="flex-1 py-2.5 rounded-xl border border-gray-200 text-sm font-medium text-text-main hover:bg-gray-50">Cancel</button>
                    <button type="submit" disabled={!password || busy}
                        className="flex-1 py-2.5 rounded-xl bg-primary text-white text-sm font-semibold hover:opacity-90 disabled:opacity-40 flex items-center justify-center gap-2">
                        {busy && <Loader2 className="w-4 h-4 animate-spin" />} Update
                    </button>
                </div>
            </form>
        </div>
    );
}
