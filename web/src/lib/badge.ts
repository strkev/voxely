/** The number on a badge: from 10 on just "9+", the same everywhere. */
export const badgeCount = (n: number) => (n > 9 ? '9+' : String(n));

const TITLE = typeof document === 'undefined' ? '' : document.title;

/** Unread messages where Voxely is not in view: in the tab's title, and on the icon of the installed app. */
export function showUnread(n: number) {
    document.title = n > 0 ? `(${n > 99 ? '99+' : n}) ${TITLE}` : TITLE;
    if (!('setAppBadge' in navigator)) return;
    (n > 0 ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(() => undefined); // not installed
}
