type ClassValue = string | number | null | undefined | false | ClassValue[] | Record<string, unknown>;

function flatten(v: ClassValue, out: string[]) {
    if (!v) return;
    if (typeof v === 'string' || typeof v === 'number') out.push(...String(v).split(/\s+/).filter(Boolean));
    else if (Array.isArray(v)) v.forEach(x => flatten(x, out));
    else for (const [k, on] of Object.entries(v)) if (on) out.push(...k.split(/\s+/).filter(Boolean));
}

const SIMPLE_GROUPS = new Set([
    'h', 'w', 'min-h', 'min-w', 'max-h', 'max-w', 'p', 'px', 'py', 'pt', 'pb', 'pl', 'pr', 'm', 'mx', 'my', 'mt', 'mb',
    'ml', 'mr', 'gap', 'rounded', 'shadow', 'transition', 'opacity', 'z', 'top', 'left', 'right', 'bottom', 'inset',
]);
const TEXT_SIZES = /^(xs|sm|base|lg|xl|[2-9]xl|\[.+\])$/;

/** Conflict group of a Tailwind class (tiny subset of tailwind-merge). */
function groupOf(cls: string): string | null {
    const i = cls.lastIndexOf(':');
    const variant = i >= 0 ? cls.slice(0, i + 1) : '';
    const util = (i >= 0 ? cls.slice(i + 1) : cls).replace(/^!/, '');
    if (util.startsWith('text-')) return variant + (TEXT_SIZES.test(util.slice(5)) ? 'text-size' : 'text-color');
    if (util.startsWith('bg-opacity')) return variant + 'bg-opacity';
    if (/^bg-(?!gradient|clip|cover|contain|center|no-repeat|fixed)/.test(util)) return variant + 'bg';
    for (const g of ['min-h', 'min-w', 'max-h', 'max-w']) if (util.startsWith(g + '-')) return variant + g;
    const dash = util.indexOf('-');
    const head = dash < 0 ? util : util.slice(0, dash);
    if (SIMPLE_GROUPS.has(head)) return variant + head;
    return null;
}

/** Joins class names (clsx-compatible); a later class wins over an earlier one of the same group. */
export function cn(...inputs: ClassValue[]): string {
    const list: string[] = [];
    inputs.forEach(i => flatten(i, list));
    const seen = new Set<string>();
    const out: string[] = [];
    for (let i = list.length - 1; i >= 0; i--) {
        const g = groupOf(list[i]);
        if (g) {
            if (seen.has(g)) continue;
            seen.add(g);
        }
        out.push(list[i]);
    }
    return out.reverse().join(' ');
}
