import { useState, useEffect } from 'react';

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

export function useThemeBackground(theme: string) {
    useEffect(() => {
        if (typeof document === 'undefined') return;
        const bodyBg = document.body.style.backgroundColor;
        const htmlBg = document.documentElement.style.backgroundColor;

        // Use theme-aware background colors
        const isDark = theme === 'dark' || (theme === 'system' && typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches);
        const bgVal = isDark ? '#030712' : '#F7F7F7';

        document.body.style.setProperty('background-color', bgVal, 'important');
        document.documentElement.style.setProperty('background-color', bgVal, 'important');
        return () => {
            document.body.style.backgroundColor = bodyBg;
            document.documentElement.style.backgroundColor = htmlBg;
        };
    }, [theme]);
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
