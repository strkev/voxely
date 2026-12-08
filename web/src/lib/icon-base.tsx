import { h, type JSX, type SVGAttributes } from 'preact';
import { forwardRef } from 'preact/compat';

export type LucideProps = Omit<SVGAttributes<SVGSVGElement>, 'size'> & {
    size?: number | string;
    strokeWidth?: number | string;
    absoluteStrokeWidth?: boolean;
    className?: string;
    color?: string;
};
export type LucideIcon = (props: LucideProps) => JSX.Element;

type IconNode = [string, Record<string, string>][];

/** Minimal re-implementation of lucide-react's icon component. */
export function createIcon(name: string, nodes: IconNode): LucideIcon {
    const Icon = forwardRef<SVGSVGElement, LucideProps>(function Icon(
        { size = 24, strokeWidth = 2, color = 'currentColor', className = '', class: cls, children, ...rest },
        ref,
    ) {
        return h(
            'svg',
            {
                ref,
                xmlns: 'http://www.w3.org/2000/svg',
                width: size,
                height: size,
                viewBox: '0 0 24 24',
                fill: 'none',
                stroke: color,
                'stroke-width': strokeWidth,
                'stroke-linecap': 'round',
                'stroke-linejoin': 'round',
                class: ['lucide', `lucide-${name}`, className, cls].filter(Boolean).join(' '),
                'aria-hidden': rest['aria-label'] ? undefined : 'true',
                ...rest,
            },
            nodes.map(([tag, attrs], i) => h(tag, { key: i, ...attrs })),
            children,
        );
    });
    (Icon as { displayName?: string }).displayName = name;
    return Icon as unknown as LucideIcon;
}
