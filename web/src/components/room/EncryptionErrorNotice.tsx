import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { RoomEvent, type Participant } from 'livekit-client';
import { useKeyManager, useRoomContext } from '@/lib/livekit-react';
import { ShieldAlert } from '@/lib/icons';
import { logger } from '@/lib/log';

const log = logger('e2ee');

/** First reaction to decryption errors: ask for / hand out the key again. */
const RESYNC_EVERY_MS = 10_000;
/** Errors this long after a resync mean it did not help: tell the user. */
const SHOW_AFTER_RESYNC_MS = 3_000;
/**
 * The E2EE worker reports at most five errors per minute and person, so a
 * quiet spell is no proof the problem is gone. Hide only after a full window.
 */
const HIDE_AFTER_QUIET_MS = 70_000;
const noop = () => () => {};

/**
 * Shown when audio/video of someone in the room cannot be decrypted (the
 * keys do not match): black video, silence. A key resync is tried first,
 * silently; if errors continue, the user can rejoin the key exchange.
 */
export function EncryptionErrorNotice({ onReconnect }: { onReconnect: () => void }) {
    const room = useRoomContext();
    const km = useKeyManager();
    const keyIndex = useSyncExternalStore(km?.subscribe ?? noop, () => km?.getSnapshot().keyIndex ?? -1);
    const [names, setNames] = useState<string[]>([]);
    const failing = useRef(new Map<string, string>()); // identity → name
    const lastResync = useRef(0);
    const lastError = useRef(0);

    useEffect(() => {
        const onError = (err: Error, participant?: Participant) => {
            const now = Date.now();
            lastError.current = now;
            if (participant?.isLocal) {
                log.warn('local encryption error', err.message);
                return;
            }
            const id = participant?.identity ?? '?';
            failing.current.set(id, participant?.name || participant?.identity || 'someone');
            if (now - lastResync.current > RESYNC_EVERY_MS) {
                lastResync.current = now;
                log.warn('decryption error, resyncing key', id, err.message);
                void km?.resync();
                return;
            }
            if (now - lastResync.current >= SHOW_AFTER_RESYNC_MS) {
                setNames([...new Set(failing.current.values())]);
            }
        };
        room.on(RoomEvent.EncryptionError, onError);
        const quiet = setInterval(() => {
            if (failing.current.size && Date.now() - lastError.current > HIDE_AFTER_QUIET_MS) {
                failing.current.clear();
                setNames([]);
            }
        }, 10_000);
        return () => {
            room.off(RoomEvent.EncryptionError, onError);
            clearInterval(quiet);
        };
    }, [room, km]);

    // A new key may have fixed it; if not, the next errors bring the notice back.
    useEffect(() => {
        failing.current.clear();
        setNames([]);
    }, [keyIndex]);

    if (names.length === 0) return null;

    const dismiss = () => {
        failing.current.clear();
        setNames([]);
    };
    return (
        <div role="alert" className="pointer-events-auto w-[min(36rem,calc(100vw-2rem))] flex items-start gap-3 p-3 rounded-2xl bg-raised border border-warning-line shadow-lg animate-in">
            <ShieldAlert className="w-5 h-5 shrink-0 text-warning mt-0.5" />
            <div className="flex-1 min-w-0 text-sm text-text-main">
                <p className="font-semibold">Can't decrypt audio/video from {names.join(', ')}</p>
                <p className="text-text-muted mt-0.5">The encryption keys don't match. Reconnecting exchanges them again; the call keeps running.</p>
                <div className="flex gap-2 mt-2">
                    <button
                        onClick={() => {
                            dismiss();
                            lastResync.current = Date.now();
                            onReconnect();
                        }}
                        className="h-8 px-3 rounded-lg text-xs font-semibold bg-primary text-white hover:bg-primary-hover"
                    >
                        Reconnect
                    </button>
                    <button onClick={dismiss} className="h-8 px-3 rounded-lg text-xs font-semibold border border-line text-text-muted hover:bg-surface-2">Dismiss</button>
                </div>
            </div>
        </div>
    );
}
