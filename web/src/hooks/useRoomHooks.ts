import { useState, useEffect } from 'react';
import { useFriendsStore } from '@/store/useFriendsStore';

export function useWindowWidth(defaultWidth: number = 1200) {
    const [windowWidth, setWindowWidth] = useState(typeof window !== 'undefined' ? window.innerWidth : defaultWidth);
    
    useEffect(() => {
        if (typeof window === 'undefined') return;
        const handleResize = () => setWindowWidth(window.innerWidth);
        window.addEventListener('resize', handleResize);
        return () => window.removeEventListener('resize', handleResize);
    }, []);
    
    return windowWidth;
}

/**
 * Narrowest the room may get next to a right-hand panel (chat, encryption,
 * group settings): the control bar with its labels needs about 660px.
 */
export const MIN_ROOM_WIDTH = 700;

/**
 * Width of the right-hand panel. If the room next to it would be narrower
 * than MIN_ROOM_WIDTH, the panel takes the whole width instead of squeezing
 * the room (phones always get the full width this way).
 */
export function useRightPanelLayout(width: number) {
    const windowWidth = useWindowWidth();
    const full = windowWidth - width < MIN_ROOM_WIDTH;
    return { full, width: full ? windowWidth : width };
}

/** Width of the docked friends list (on phones it is an overlay). */
export function useFriendsListWidth() {
    const windowWidth = useWindowWidth(1200);
    const collapsed = useFriendsStore(s => s.isSidebarCollapsed);
    return windowWidth < 640 ? 0 : collapsed ? 40 : 260;
}

export function useThemeBackground(theme: string, enabled = true) {
    useEffect(() => {
        if (typeof document === 'undefined' || !enabled) return;
        const bodyBg = document.body.style.backgroundColor;
        const htmlBg = document.documentElement.style.backgroundColor;

        // The theme token: ThemeProvider sets .dark on <html>, so this follows light/dark.
        const bgVal = 'var(--color-background)';

        document.body.style.setProperty('background-color', bgVal, 'important');
        document.documentElement.style.setProperty('background-color', bgVal, 'important');
        return () => {
            document.body.style.backgroundColor = bodyBg;
            document.documentElement.style.backgroundColor = htmlBg;
        };
    }, [theme, enabled]);
}

export function usePreventTabClose(isActive: boolean) {
    useEffect(() => {
        if (!isActive) return; // Only warn if connected to room
        const handleBeforeUnload = (e: BeforeUnloadEvent) => {
            e.preventDefault();
        };
        window.addEventListener('beforeunload', handleBeforeUnload);
        return () => window.removeEventListener('beforeunload', handleBeforeUnload);
    }, [isActive]);
}

const TOUCH_QUERY = '(hover: none) and (pointer: coarse)';

/**
 * Keeps a phone's or tablet's screen on during a call: once it goes dark, the
 * system may slow down or cut the connection. The browser lets go whenever the
 * page is hidden (another app, screen locked by hand), so ask again after that.
 */
export function useKeepScreenOn(isActive: boolean) {
    useEffect(() => {
        if (!isActive || !('wakeLock' in navigator) || !window.matchMedia(TOUCH_QUERY).matches) return;
        let lock: WakeLockSentinel | null = null;
        let stopped = false;
        const ask = async () => {
            if (document.visibilityState !== 'visible' || (lock && !lock.released)) return;
            try {
                const got = await navigator.wakeLock.request('screen');
                if (stopped) void got.release();
                else lock = got;
            } catch {
                /* e.g. battery saver: the screen goes off as usual */
            }
        };
        void ask();
        document.addEventListener('visibilitychange', ask);
        return () => {
            stopped = true;
            document.removeEventListener('visibilitychange', ask);
            void lock?.release();
        };
    }, [isActive]);
}

/**
 * Phone-style controls: on touch screens (no hover) and in narrow windows.
 * Controls are then always visible, bigger and fewer.
 */
export function useCompactUI(): boolean {
    const width = useWindowWidth();
    const [touch, setTouch] = useState(() => typeof window !== 'undefined' && window.matchMedia(TOUCH_QUERY).matches);
    useEffect(() => {
        const mq = window.matchMedia(TOUCH_QUERY);
        const on = () => setTouch(mq.matches);
        mq.addEventListener('change', on);
        return () => mq.removeEventListener('change', on);
    }, []);
    return touch || width < 640;
}
