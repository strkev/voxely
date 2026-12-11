/** Room and key-manager context, and hooks that re-render on LiveKit events. */
import { createContext } from 'preact';
import { useContext, useEffect, useState } from 'preact/compat';
import {
    Participant,
    ParticipantEvent,
    Room,
    RoomEvent,
} from 'livekit-client';
import type { RoomKeyManager } from '@/lib/e2ee/room-keys';
import { LiveKitRoom } from './LiveKitRoom';

// ── Contexts ─────────────────────────────────────────────────────────────────

export const RoomContext = createContext<Room | undefined>(undefined);
export const KeyManagerContext = createContext<RoomKeyManager | undefined>(undefined);
export const KeyManagerProvider = KeyManagerContext.Provider;

export function useMaybeRoomContext(): Room | undefined {
    return useContext(RoomContext);
}

export function useRoomContext(): Room {
    const room = useContext(RoomContext);
    if (!room) throw new Error('useRoomContext must be used inside <LiveKitRoom>');
    return room;
}

export function useKeyManager(): RoomKeyManager | undefined {
    return useContext(KeyManagerContext);
}

/** Loosely typed view on livekit's typed event emitters (we only bump a counter). */
export type LooseEmitter = { on(event: string, fn: (...args: unknown[]) => void): unknown; off(event: string, fn: (...args: unknown[]) => void): unknown };
export const loose = (e: unknown) => e as LooseEmitter;

/** Re-renders whenever one of the given room events fires. */
export function useRoomEvents(room: Room | undefined, events: RoomEvent[]): number {
    const [n, setN] = useState(0);
    useEffect(() => {
        if (!room) return;
        const bump = () => setN(x => x + 1);
        events.forEach(e => loose(room).on(e, bump));
        return () => {
            events.forEach(e => loose(room).off(e, bump));
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [room]);
    return n;
}

export function useParticipantEvents(p: Participant | undefined, events: ParticipantEvent[]): number {
    const [n, setN] = useState(0);
    useEffect(() => {
        if (!p) return;
        const bump = () => setN(x => x + 1);
        events.forEach(e => loose(p).on(e, bump));
        return () => {
            events.forEach(e => loose(p).off(e, bump));
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [p]);
    return n;
}
