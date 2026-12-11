// Number and time formatting for the admin panel.

export function bytes(n: number): string {
    if (!n) return '0 B';
    const u = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
    return `${(n / 1024 ** i).toFixed(i >= 2 ? 1 : 0)} ${u[i]}`;
}
export function bits(n: number | null | undefined): string {
    if (n == null) return '–';
    if (n < 1e3) return `${n.toFixed(0)} bit/s`;
    if (n < 1e6) return `${(n / 1e3).toFixed(0)} kbit/s`;
    if (n < 1e9) return `${(n / 1e6).toFixed(1)} Mbit/s`;
    return `${(n / 1e9).toFixed(2)} Gbit/s`;
}
export function pct(n: number | null | undefined): string {
    return n == null ? '–' : `${n.toFixed(n < 10 ? 1 : 0)} %`;
}
export function duration(sec: number): string {
    const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
    if (d) return `${d}d ${h}h`;
    if (h) return `${h}h ${m}m`;
    return `${m}m`;
}
export function ago(iso: string | null): string {
    if (!iso) return 'never';
    const s = (Date.now() - new Date(iso).getTime()) / 1000;
    if (s < 60) return 'just now';
    if (s < 3600) return `${Math.floor(s / 60)} min ago`;
    if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
    if (s < 86400 * 30) return `${Math.floor(s / 86400)} d ago`;
    return new Date(iso).toLocaleDateString();
}
export const date = (iso: string) => new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
