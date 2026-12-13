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

const RoomPage = lazy(() => import('@/pages/room'));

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
