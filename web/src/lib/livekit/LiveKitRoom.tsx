/** <LiveKitRoom>: connects a Room and provides it to the tree. */
import { type ComponentChildren, type HTMLAttributes } from 'preact';
import { useEffect, useMemo, useRef } from 'preact/compat';
import {
    Room,
    RoomEvent,
} from 'livekit-client';
import { RoomContext } from './context';
import { logger } from '@/lib/log';

const log = logger('livekit');

// ── <LiveKitRoom> ────────────────────────────────────────────────────────────

type LiveKitRoomProps = Omit<HTMLAttributes<HTMLDivElement>, 'onError'> & {
    room?: Room;
    token?: string;
    serverUrl?: string;
    audio?: boolean;
    video?: boolean;
    /** Join with the microphone ready but muted (push-to-talk). */
    startMuted?: boolean;
    connect?: boolean;
    onConnected?: () => void;
    /** reason: a LiveKit DisconnectReason */
    onDisconnected?: (reason?: number) => void;
    /** The connection could not be made (onDisconnected is not called then). */
    onError?: (err: Error) => void;
    children?: ComponentChildren;
};

export function LiveKitRoom({
    room: roomProp,
    token,
    serverUrl,
    audio = false,
    video = false,
    startMuted = false,
    connect = true,
    onConnected,
    onDisconnected,
    onError,
    children,
    ...rest
}: LiveKitRoomProps) {
    const room = useMemo(() => roomProp ?? new Room(), [roomProp]);
    const cb = useRef({ onConnected, onDisconnected, onError });
    cb.current = { onConnected, onDisconnected, onError };

    const connected = useRef(false);
    useEffect(() => {
        connected.current = false;
        const onDisc = (reason?: number) => {
            // A failed attempt ends in `Disconnected` too: that is onError's.
            if (connected.current) cb.current.onDisconnected?.(reason);
        };
        room.on(RoomEvent.Disconnected, onDisc);
        return () => {
            room.off(RoomEvent.Disconnected, onDisc);
        };
    }, [room]);

    useEffect(() => {
        if (!connect || !token || !serverUrl) return;
        let cancelled = false;
        room
            .connect(serverUrl, token)
            .then(async () => {
                if (cancelled) return;
                connected.current = true;
                cb.current.onConnected?.();
                try {
                    // Both at once = a single browser permission prompt.
                    if (audio && video) await room.localParticipant.enableCameraAndMicrophone();
                    else if (audio && startMuted) {
                        // Muted before it is published: nothing is heard, and talking starts at once later.
                        for (const track of await room.localParticipant.createTracks({ audio: true })) {
                            await track.mute();
                            await room.localParticipant.publishTrack(track);
                        }
                    } else if (audio) await room.localParticipant.setMicrophoneEnabled(true);
                    else if (video) await room.localParticipant.setCameraEnabled(true);
                } catch (err) {
                    log.warn('could not enable local media', err);
                }
            })
            .catch((err: Error) => {
                if (cancelled) return;
                log.error('connect failed', err);
                cb.current.onError?.(err);
            });
        return () => {
            cancelled = true;
        };
        // audio/video/startMuted are only applied on connect – matches components-react
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [room, token, serverUrl, connect]);

    useEffect(() => {
        return () => {
            void room.disconnect();
        };
    }, [room]);

    return (
        <RoomContext.Provider value={room}>
            <div class="lk-room-container" {...rest}>
                {children}
            </div>
        </RoomContext.Provider>
    );
}
