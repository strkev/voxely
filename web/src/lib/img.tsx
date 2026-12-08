/** Drop-in for next/image: a plain <img> with explicit dimensions. */
import type { HTMLAttributes } from 'preact';

type Props = Omit<HTMLAttributes<HTMLImageElement>, 'loading'> & {
    src: string;
    alt: string;
    width?: number;
    height?: number;
    priority?: boolean;
    unoptimized?: boolean;
    fill?: boolean;
};

export default function Image({ priority, unoptimized: _u, fill: _f, ...rest }: Props) {
    return <img decoding="async" loading={priority ? 'eager' : 'lazy'} {...(rest as Record<string, unknown>)} />;
}
