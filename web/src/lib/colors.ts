/** Avatar colour of a user who never picked one: the brand red. */
export const DEFAULT_AVATAR_COLOR = '#EB5D63';

/** Avatar colours users can pick (stored per account, so not theme tokens). */
export const PRESET_COLORS = [
    '#FF5A5F', // Coral red (existing avatars use it)
    '#00A699', // Teal
    '#FC642D', // Orange
    '#7B519D', // Purple
    '#2B2B2B', // Dark Grey
    '#1B1B1B', // Darker Grey
    '#D23556', // Rose
    '#484848', // Medium Grey
];

export function getContrastColor(hexColor: string): string {
    // If not hex (e.g. rgba), default to white
    if (!/^#[0-9A-F]{6}$/i.test(hexColor)) return '#FFFFFF';

    // Parse hex to RGB
    const hex = hexColor.replace('#', '');
    const r = parseInt(hex.substring(0, 2), 16);
    const g = parseInt(hex.substring(2, 4), 16);
    const b = parseInt(hex.substring(4, 6), 16);

    // YIQ formula to calculate brightness
    const yiq = ((r * 299) + (g * 587) + (b * 114)) / 1000;

    // Light colors -> black text, Dark colors -> white text
    return (yiq >= 128) ? '#000000' : '#FFFFFF';
}
