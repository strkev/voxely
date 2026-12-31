import { create } from '@/lib/store';

/**
 * The call the user is in, independent of the page they are on.
 *
 * The room stays connected while the user browses the dashboard, admin etc.;
 * outside /room/:id it is shown minimised: as a floating video window or,
 * smaller, as a call bar (see components/call/MiniCall.tsx).
 */
export type MiniCallMode = 'float' | 'bar';

/** Corner the minimised call is anchored to; it grows and shrinks from there. */
export interface MiniCallCorner {
    h: 'left' | 'right';
    v: 'top' | 'bottom';
}

const MODE_KEY = 'voxely.miniCallMode';
const CORNER_KEY = 'voxely.miniCallCorner';

function load<T>(key: string, valid: (v: unknown) => v is T, fallback: T): T {
    try {
        const raw = localStorage.getItem(key);
        const v = raw ? JSON.parse(raw) : null;
        if (valid(v)) return v;
    } catch { /* storage unavailable */ }
    return fallback;
}
function save(key: string, value: unknown) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* ignore */ }
}

const isMode = (v: unknown): v is MiniCallMode => v === 'float' || v === 'bar';
const isCorner = (v: unknown): v is MiniCallCorner =>
    !!v && typeof v === 'object'
    && ((v as MiniCallCorner).h === 'left' || (v as MiniCallCorner).h === 'right')
    && ((v as MiniCallCorner).v === 'top' || (v as MiniCallCorner).v === 'bottom');

/** Inviting and calling friends into the current call, from any page (set by the room). */
export interface CallPeople {
    invite: (friendId: string) => void;
    call: (friendId: string) => void;
    /** This friend is already in the call. */
    here: (friendId: string) => boolean;
    /** Why calling (or inviting) this friend into the call is not possible. */
    disabledReason: (friendId: string) => string | undefined;
}

interface CallState {
    /** Room the user is connected to (null = no call). */
    activeRoomId: string | null;
    setActiveRoomId: (id: string | null) => void;
    /** When the current call started (for the call timer). */
    startedAt: number | null;
    people: CallPeople | null;
    setPeople: (p: CallPeople | null) => void;
    /** A room opened to meet someone: they are invited once we are in it. */
    inviteOnJoin: { roomId: string; friendId: string } | null;
    setInviteOnJoin: (i: { roomId: string; friendId: string } | null) => void;
    /** Ends the call: the room host unmounts and disconnects. */
    endCall: () => void;
    mode: MiniCallMode;
    setMode: (m: MiniCallMode) => void;
    corner: MiniCallCorner;
    setCorner: (c: MiniCallCorner) => void;
}

export const useCallStore = create<CallState>((set) => ({
    activeRoomId: null,
    setActiveRoomId: (id) => set(s => (s.activeRoomId === id ? {} : { activeRoomId: id, startedAt: id ? Date.now() : null })),
    startedAt: null,
    people: null,
    setPeople: (people) => set({ people }),
    inviteOnJoin: null,
    setInviteOnJoin: (inviteOnJoin) => set({ inviteOnJoin }),
    endCall: () => set({ activeRoomId: null, startedAt: null }),
    mode: load(MODE_KEY, isMode, 'float'),
    setMode: (mode) => { save(MODE_KEY, mode); set({ mode }); },
    corner: load(CORNER_KEY, isCorner, { h: 'right', v: 'bottom' }),
    setCorner: (corner) => { save(CORNER_KEY, corner); set({ corner }); },
}));
