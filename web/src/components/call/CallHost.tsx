/**
 * Keeps the call alive across pages. The room is rendered here (once, at the
 * app root) instead of by the /room/:id route, so navigating to the dashboard
 * or admin page does not unmount – and disconnect – it. On its own route the
 * call fills the page; elsewhere it is minimised (see MiniCall.tsx).
 */
import { lazy, Suspense } from 'preact/compat';
import { useEffect } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { ParamsProvider, usePathname } from '@/lib/router';
import { useCallStore } from '@/store/useCallStore';

const loadRoom = () => import('@/pages/room');
const RoomPage = lazy(loadRoom);

/**
 * Loads the call code in the background once the page is idle, so joining a
 * room or answering a call does not wait for it (the first page stays small).
 */
export function preloadRoom() {
    const run = () => void loadRoom().catch(() => undefined);
    if ('requestIdleCallback' in window) requestIdleCallback(run, { timeout: 5000 });
    else setTimeout(run, 2000);
}

export const ROOM_RE = /^\/room\/([A-Za-z0-9_-]{22})\/?$/;

export function CallHost({ fallback }: { fallback?: ComponentChildren }) {
    const path = usePathname();
    const pathRoomId = ROOM_RE.exec(path)?.[1] ?? null;
    const activeRoomId = useCallStore(s => s.activeRoomId);
    const setActiveRoomId = useCallStore(s => s.setActiveRoomId);

    // Opening a room (link, call, dashboard) makes it the active call;
    // a different room replaces the current one.
    useEffect(() => {
        if (pathRoomId) setActiveRoomId(pathRoomId);
    }, [pathRoomId, setActiveRoomId]);

    const roomId = pathRoomId ?? activeRoomId;
    if (!roomId) return null;
    const mini = pathRoomId !== roomId;

    return (
        <ParamsProvider value={{ roomId }}>
            <Suspense fallback={mini ? null : fallback}>
                <RoomPage key={roomId} mini={mini} />
            </Suspense>
        </ParamsProvider>
    );
}
