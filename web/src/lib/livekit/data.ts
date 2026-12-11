/** End-to-end encrypted data channel and the ephemeral room chat. */
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'preact/compat';
import {
    Participant,
    Room,
    RoomEvent,
    type RemoteParticipant,
} from 'livekit-client';
import { useKeyManager, useRoomContext } from './context';

// ── Encrypted data channel ───────────────────────────────────────────────────

export interface ReceivedDataMessage {
    payload: Uint8Array;
    topic?: string;
    from?: RemoteParticipant | Participant;
}

export function useDataChannel(topic: string, onMessage?: (msg: ReceivedDataMessage) => void) {
    const room = useRoomContext();
    const km = useKeyManager();
    const handler = useRef(onMessage);
    handler.current = onMessage;

    useEffect(() => {
        const onData = (payload: Uint8Array, participant?: RemoteParticipant, _kind?: unknown, t?: string) => {
            if (t !== topic || !participant) return;
            if (!km) return; // never accept unencrypted data
            void km.decrypt(payload).then(plain => {
                if (plain) handler.current?.({ payload: plain, topic: t, from: participant });
            });
        };
        room.on(RoomEvent.DataReceived, onData);
        return () => {
            room.off(RoomEvent.DataReceived, onData);
        };
    }, [room, km, topic]);

    const send = useCallback(
        async (payload: Uint8Array, options: { reliable?: boolean; destinationIdentities?: string[] } = {}) => {
            if (!km) throw new Error('End-to-end encryption is not ready');
            const sealed = await km.encrypt(payload);
            await room.localParticipant.publishData(sealed, {
                reliable: options.reliable ?? true,
                topic,
                destinationIdentities: options.destinationIdentities,
            });
        },
        [room, km, topic],
    );
    return { send };
}

// ── Encrypted, ephemeral chat ────────────────────────────────────────────────


export interface ReceivedChatMessage {
    id: string;
    message: string;
    timestamp: number;
    from?: Participant;
}

const CHAT_TOPIC = 'voxely-chat';
const MAX_CHAT_LENGTH = 4000;
const MAX_CHAT_HISTORY = 500;

/** Per-room in-memory chat log (cleared when the room component unmounts). */
class ChatLog {
    messages: ReceivedChatMessage[] = [];
    private listeners = new Set<() => void>();
    subscribe = (l: () => void) => {
        this.listeners.add(l);
        return () => this.listeners.delete(l);
    };
    get = () => this.messages;
    private emit() {
        this.listeners.forEach(l => l());
    }
    push(m: ReceivedChatMessage) {
        if (this.messages.some(x => x.id === m.id)) return;
        const next = [...this.messages, m];
        this.messages = next.length > MAX_CHAT_HISTORY ? next.slice(-MAX_CHAT_HISTORY) : next;
        this.emit();
    }
}
const chatLogs = new WeakMap<Room, ChatLog>();

type ChatWire = { id?: unknown; message?: unknown; timestamp?: unknown };

export function useChat() {
    const room = useRoomContext();
    let existing = chatLogs.get(room);
    if (!existing) {
        existing = new ChatLog();
        chatLogs.set(room, existing);
    }
    const chatLog = existing;
    const dec = useMemo(() => new TextDecoder(), []);
    const encd = useMemo(() => new TextEncoder(), []);

    const { send: sendRaw } = useDataChannel(
        CHAT_TOPIC,
        useCallback(
            (msg: ReceivedDataMessage) => {
                try {
                    const obj = JSON.parse(dec.decode(msg.payload)) as ChatWire;
                    // Messages without text (e.g. reactions from v2.4.0) are ignored.
                    if (typeof obj.id !== 'string' || typeof obj.message !== 'string' || obj.id.length > 64) return;
                    chatLog.push({
                        id: obj.id,
                        message: obj.message.slice(0, MAX_CHAT_LENGTH),
                        // never trust a remote clock blindly
                        timestamp: typeof obj.timestamp === 'number' && Math.abs(obj.timestamp - Date.now()) < 300_000 ? obj.timestamp : Date.now(),
                        from: msg.from,
                    });
                } catch {
                    /* ignore malformed */
                }
            },
            [chatLog, dec],
        ),
    );

    const send = useCallback(
        async (text: string) => {
            const message = text.slice(0, MAX_CHAT_LENGTH);
            const entry = { id: crypto.randomUUID(), message, timestamp: Date.now() };
            await sendRaw(encd.encode(JSON.stringify(entry)), { reliable: true });
            chatLog.push({ ...entry, from: room.localParticipant });
            return entry;
        },
        [sendRaw, encd, chatLog, room],
    );

    const chatMessages = useSyncExternalStore(chatLog.subscribe, chatLog.get);
    return { send, chatMessages, isSending: false };
}
