// Voxely mark: five rounded waveform bars in the brand red inside a halo of
// twelve dots. Inline SVG so the dots follow the text color (light/dark mode)
// and the hover animation can move individual parts (styles in utilities.css).

const DOTS: [number, number][] = [
    [45, 24], [42.19, 34.5], [34.5, 42.19], [24, 45], [13.5, 42.19], [5.81, 34.5],
    [3, 24], [5.81, 13.5], [13.5, 5.81], [24, 3], [34.5, 5.81], [42.19, 13.5],
];

const BAR_WIDTH = 3.8;
// [center x, height]
const BARS: [number, number][] = [[13.5, 10], [18.75, 20], [24, 28], [29.25, 16], [34.5, 10]];

type Props = { className?: string; title?: string };

export default function Logo({ className = '', title = 'Voxely Logo' }: Props) {
    return (
        <svg viewBox="0 0 48 48" role="img" aria-label={title} className={`vx-logo ${className}`}>
            <g className="vx-logo-halo">
                {DOTS.map(([cx, cy]) => <circle key={`${cx},${cy}`} cx={cx} cy={cy} r={1.8} />)}
            </g>
            <g className="vx-logo-bars">
                {BARS.map(([x, h]) => (
                    <rect key={x} x={x - BAR_WIDTH / 2} y={24 - h / 2} width={BAR_WIDTH} height={h} rx={BAR_WIDTH / 2} />
                ))}
            </g>
        </svg>
    );
}
