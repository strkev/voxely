import { useState } from 'react';

// Building blocks of the admin panel: cards, numbers, meters, a small chart.

/** Chart series colours: theme tokens, so they follow light and dark mode. */
export const CHART = {
    primary: 'var(--color-primary)',
    blue: 'var(--color-chart-blue)',
    green: 'var(--color-chart-green)',
    amber: 'var(--color-chart-amber)',
    violet: 'var(--color-chart-violet)',
};

export const adminInputClass = 'mt-1.5 w-full px-3 py-2.5 rounded-xl border border-line bg-surface text-text-main text-sm focus:outline-none focus:border-primary';

export function Card({ title, right, children, className = '' }: { title: string; right?: preact.ComponentChildren; children: preact.ComponentChildren; className?: string }) {
    return (
        <section className={`bg-surface border border-line-subtle rounded-2xl shadow-flat overflow-hidden ${className}`}>
            <div className="px-5 py-3.5 border-b border-line-subtle flex items-center justify-between gap-3">
                <h2 className="text-sm font-semibold text-text-main">{title}</h2>
                {right}
            </div>
            <div className="p-5">{children}</div>
        </section>
    );
}

export function Stat({ label, value, hint }: { label: string; value: preact.ComponentChildren; hint?: string }) {
    return (
        <div className="min-w-0">
            <p className="text-xs font-bold text-text-muted uppercase tracking-widest truncate">{label}</p>
            <p className="text-2xl font-semibold text-text-main mt-1 tabular-nums">{value}</p>
            {hint && <p className="text-xs text-text-muted mt-0.5 truncate">{hint}</p>}
        </div>
    );
}

export function Meter({ label, value, max, text }: { label: string; value: number; max: number; text: string }) {
    const p = max > 0 ? Math.min(100, (value / max) * 100) : 0;
    const color = p > 90 ? 'bg-danger-strong' : p > 70 ? 'bg-warning' : 'bg-primary';
    return (
        <div>
            <div className="flex justify-between text-sm mb-1.5">
                <span className="text-text-main font-medium">{label}</span>
                <span className="text-text-muted tabular-nums">{text}</span>
            </div>
            <div className="h-2 rounded-full bg-surface-3 overflow-hidden">
                <div className={`h-full rounded-full ${color} transition-all duration-500`} style={{ width: `${p}%` }} />
            </div>
        </div>
    );
}

export interface Series { label: string; color: string; values: (number | null)[] }

/** Minimal SVG line chart: shared x axis, y from 0 to the maximum. */
export function LineChart({ series, labels, format, height = 140, bars }: {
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
            <div className="flex justify-between text-xs text-text-muted mt-1 tabular-nums">
                <span>{labels[0]}</span>
                <span>max {format(maxV / 1.1)}</span>
                <span>{labels[n - 1]}</span>
            </div>
        </div>
    );
}

