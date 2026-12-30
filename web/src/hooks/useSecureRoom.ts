import { useEffect, useMemo, useRef, useState } from 'react';
import { Room } from 'livekit-client';
import { api } from '@/lib/api';
import { realtime } from '@/lib/realtime';
import { getGuestIdentity, getIdentity } from '@/lib/e2ee/identity';
import { useAuthStore } from '@/store/useAuthStore';
import { RoomKeyManager, type MemberInfo } from '@/lib/e2ee/room-keys';
import { useUIStore } from '@/store/useUIStore';
import { toast } from '@/lib/toast';
import { logger } from '@/lib/log';

const log = logger('room');

export type RoomError = 'not_found' | 'forbidden' | 'unsupported' | 'connection' | 'removed';

export interface SecureRoomState {
    keyManager: RoomKeyManager | null;
    livekitToken: string;
    serverUrl: string;
    roomName: string;
    error: RoomError | null;
    retry: () => void;
    /** The media connection could not be made: ends the attempt with an error. */
    connectFailed: () => void;
    /** Rejoins the room over the realtime hub: a new key exchange, media stays connected. */
    rejoin: () => void;
}

/** Versioned path of the vendored LiveKit E2EE worker (set by web/build.sh). */
declare const __E2EE_WORKER_URL__: string;
const E2EE_WORKER_URL = __E2EE_WORKER_URL__;

/**
 * Joins a room end-to-end encrypted:
 *  1. load room metadata (access check)
 *  2. announce our identity public key via the realtime hub (`room:join`)
 *  3. obtain the room key from the current leader (or generate it as leader)
 *  4. enable LiveKit frame encryption with that key
 *  5. only then fetch a LiveKit token and connect
 * No media or chat leaves the browser before step 4 is complete.
 */
export function useSecureRoom(roomId: string, enabled: boolean, buildRoom: (opts: { worker: Worker; keyProvider: RoomKeyManager['provider'] }) => Room) {
    const [keyManager, setKeyManager] = useState<RoomKeyManager | null>(null);
    const [livekitToken, setLivekitToken] = useState('');
    const [serverUrl, setServerUrl] = useState('');
    const [roomName, setRoomName] = useState('');
    const [error, setError] = useState<RoomError | null>(null);
    const [attempt, setAttempt] = useState(0);
    const [room, setRoom] = useState<Room | undefined>(undefined);
    const build = useRef(buildRoom);
    build.current = buildRoom;
    const joinRef = useRef<(() => void) | null>(null);

    useEffect(() => {
        if (!enabled) return;
        let cancelled = false;
        const offs: (() => void)[] = [];
        let km: RoomKeyManager | null = null;
        let worker: Worker | null = null;
        let lkRoom: Room | null = null;

        setError(null);
        setLivekitToken('');

        (async () => {
            if (!window.isSecureContext || !crypto?.subtle || typeof Worker === 'undefined') {
                setError('unsupported');
                return;
            }
            const info = await api<{ room: { id: string; name: string; kind: string } }>(`/api/rooms/${encodeURIComponent(roomId)}`);
            if (cancelled) return;
            if (!info.ok) {
                setError(info.status === 404 ? 'not_found' : info.status === 403 ? 'forbidden' : 'connection');
                return;
            }
            setRoomName(info.data.room.name);
            useUIStore.getState().setRoomKind(info.data.room.kind);

            const identity = await (useAuthStore.getState().guestRoomId ? getGuestIdentity() : getIdentity());
            if (cancelled) return;

            km = new RoomKeyManager(roomId, identity, (event, data) => realtime.emit(event, data));
            worker = new Worker(E2EE_WORKER_URL, { type: 'module' });
            lkRoom = build.current({ worker, keyProvider: km.provider });
            setKeyManager(km);
            setRoom(lkRoom);

            const on = (event: string, fn: (d: any) => void) => offs.push(realtime.on(event, fn)); // eslint-disable-line @typescript-eslint/no-explicit-any
            on('room:joined', (d: { roomId: string; roomName: string; isOpen: boolean; self: MemberInfo; members: MemberInfo[] }) => {
                if (d.roomId !== roomId || !km) return;
                setRoomName(d.roomName);
                useUIStore.getState().setIsRoomOpen(!!d.isOpen);
                void km.handleJoined(d.self, d.members ?? []);
            });
            on('room:member-joined', (m: MemberInfo) => km?.handleMemberJoined(m));
            on('room:member-left', (d: { connId: string }) => km?.handleMemberLeft(d.connId));
            on('e2ee:key', (d: { from: string; keyIndex: number; payload: string }) => km?.handleKey(d.from, d.keyIndex, d.payload));
            on('e2ee:key-requested', (d: { from: string }) => km?.handleKeyRequested(d.from));
            // Removed from the group (or the group was deleted) while inside.
            on('room:removed', (d: { roomId: string }) => {
                if (d.roomId !== roomId) return;
                toast('You are no longer a member of this group', { duration: 5000 });
                setError('removed');
                void lkRoom?.disconnect();
            });
            on('room:error', (d: { roomId: string; code: string }) => {
                if (d.roomId !== roomId) return;
                setError(d.code === 'not_found' ? 'not_found' : d.code === 'forbidden' ? 'forbidden' : 'connection');
            });
            const join = () => realtime.emit('room:join', { roomId, publicKey: identity.publicKeyB64 });
            on('reconnect', join);
            joinRef.current = join;
            join();

            await km.whenReady();
            if (cancelled) return;
            await lkRoom.setE2EEEnabled(true);
            if (cancelled) return;

            const tok = await api<{ token: string; url: string }>('/api/livekit/token', { body: { roomId } });
            if (cancelled) return;
            if (!tok.ok) {
                setError(tok.status === 403 ? 'forbidden' : 'connection');
                return;
            }
            setServerUrl(tok.data.url);
            setLivekitToken(tok.data.token);
        })().catch(err => {
            log.error('setup failed', err);
            if (!cancelled) setError('connection');
        });

        return () => {
            cancelled = true;
            joinRef.current = null;
            offs.forEach(off => off());
            realtime.emit('room:leave', {});
            km?.dispose();
            void lkRoom?.disconnect();
            worker?.terminate();
            setKeyManager(null);
            setRoom(undefined);
            useUIStore.getState().setRoomKind('room');
        };
    }, [roomId, enabled, attempt]);

    const retry = useMemo(() => () => setAttempt(a => a + 1), []);
    const connectFailed = useMemo(() => () => setError('connection'), []);
    const rejoin = useMemo(() => () => joinRef.current?.(), []);
    return { room, keyManager, livekitToken, serverUrl, roomName, error, retry, connectFailed, rejoin };
}
