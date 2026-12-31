/** End-to-end encrypted data channel and the ephemeral room chat. */
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'preact/compat';
import {
    Participant,
    Room,
    RoomEvent,
    type RemoteParticipant,
} from 'livekit-client';
import { useKeyManager, useRoomContext } from './context';
import { CHAT_EDIT_WINDOW_MS, cleanCard, cleanMentions, cleanPoll, cleanReply, type CardResponses, type ChatCard, type ChatMention, type ChatPoll, type ChatReply } from '@/lib/chat-message';
import type { ChatExtras } from '@/lib/e2ee/group-chat';
import { cleanEmoji, type Reactions } from '@/lib/reactions';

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
    reply?: ChatReply;
    poll?: ChatPoll;
    card?: ChatCard;
    mentions?: ChatMention[];
    edited?: boolean;
    deleted?: boolean;
}

const CHAT_TOPIC = 'voxely-chat';
const MAX_CHAT_LENGTH = 4000;
const MAX_CHAT_HISTORY = 500;
const MAX_PINS = 3;
const MAX_RESPONSE = 6000; // characters of JSON, like the group chat's limit

/** Per-room in-memory chat log (cleared when the room component unmounts). */
class ChatLog {
    messages: ReceivedChatMessage[] = [];
    /** Pinned message ids, most recently pinned first. */
    pins: string[] = [];
    /** Responses to polls and cards: message id → participant identity → response. */
    responses: Record<string, CardResponses> = {};
    /** Emoji reactions: message id → participant identity → theirs. */
    reactions: Record<string, Reactions> = {};
    private listeners = new Set<() => void>();
    subscribe = (l: () => void) => {
        this.listeners.add(l);
        return () => this.listeners.delete(l);
    };
    get = () => this.messages;
    getPins = () => this.pins;
    getResponses = () => this.responses;
    getReactions = () => this.reactions;
    private emit() {
        this.listeners.forEach(l => l());
    }
    push(m: ReceivedChatMessage) {
        if (this.messages.some(x => x.id === m.id)) return;
        const next = [...this.messages, m];
        this.messages = next.length > MAX_CHAT_HISTORY ? next.slice(-MAX_CHAT_HISTORY) : next;
        this.emit();
    }
    /**
     * Edits or deletes a message, only on behalf of its sender: `identity`
     * is who asked (LiveKit's participant identity, set by the server's token).
     */
    change(id: string, identity: string | undefined, op: 'edit' | 'delete', text?: string): boolean {
        const i = this.messages.findIndex(x => x.id === id);
        const m = this.messages[i];
        if (!m || m.deleted || !identity || m.from?.identity !== identity) return false;
        if (op === 'edit' && Date.now() - m.timestamp > CHAT_EDIT_WINDOW_MS) return false;
        const next = [...this.messages];
        next[i] = op === 'delete' ? { ...m, message: '', reply: undefined, edited: false, deleted: true } : { ...m, message: text ?? m.message, edited: true };
        this.messages = next;
        if (op === 'delete') {
            this.pins = this.pins.filter(p => p !== id);
            const { [id]: _gone, ...rest } = this.responses;
            this.responses = rest;
            const { [id]: _all, ...others } = this.reactions;
            this.reactions = others;
        }
        this.emit();
        return true;
    }
    /** A participant's response to a poll or card (their latest counts; null takes it back). */
    respond(id: string, identity: string | undefined, data: unknown): boolean {
        const m = this.messages.find(x => x.id === id);
        if (!identity || !(m?.poll || m?.card) || m.deleted) return false;
        const current = { ...(this.responses[id] ?? {}) };
        if (data && typeof data === 'object' && !Array.isArray(data)) current[identity] = { data: data as Record<string, unknown>, at: Date.now() };
        else delete current[identity];
        this.responses = { ...this.responses, [id]: current };
        this.emit();
        return true;
    }
    /** A participant's reaction to a message (their latest counts; null takes it back). */
    react(id: string, identity: string | undefined, emoji: string | null): boolean {
        const m = this.messages.find(x => x.id === id);
        if (!identity || !m || m.deleted) return false;
        const all = { ...(this.reactions[id] ?? {}) };
        if (emoji) all[identity] = { emoji, at: Date.now() };
        else delete all[identity];
        this.reactions = { ...this.reactions, [id]: all };
        this.emit();
        return true;
    }
    /** Pins or unpins for everyone in the room (anyone may, as in a group). */
    pin(id: string, pinned: boolean): boolean {
        const m = this.messages.find(x => x.id === id);
        if (pinned && (!m || m.deleted)) return false;
        const rest = this.pins.filter(p => p !== id);
        this.pins = pinned ? [id, ...rest].slice(0, MAX_PINS) : rest;
        this.emit();
        return true;
    }
}
const chatLogs = new WeakMap<Room, ChatLog>();

/**
 * On the wire: a new message { id, message, timestamp, reply? }, or a change
 * of an own message { op: 'edit', id, message } / { op: 'delete', id }, or a
 * pin for everyone { op: 'pin' | 'unpin', id }, or a response to a poll or card
 * { op: 'respond', id, data } (data null: taken back), or an emoji reaction
 * { op: 'react', id, emoji } (null: taken back). A poll is a message with
 * `poll` (its text is the question), a card one with `card` (text: its title).
 * Older clients ignore changes: an edit repeats a known id, a delete has no text.
 */
type ChatWire = { op?: unknown; id?: unknown; message?: unknown; timestamp?: unknown; reply?: unknown; poll?: unknown; card?: unknown; mentions?: unknown; data?: unknown; emoji?: unknown };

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
                    if (obj.op === 'respond') {
                        if (typeof obj.id === 'string' && msg.payload.length <= MAX_RESPONSE + 200) chatLog.respond(obj.id, msg.from?.identity, obj.data);
                        return;
                    }
                    if (obj.op === 'react') {
                        const emoji = obj.emoji === null ? null : cleanEmoji(obj.emoji);
                        if (typeof obj.id === 'string' && emoji !== undefined) chatLog.react(obj.id, msg.from?.identity, emoji);
                        return;
                    }
                    if (obj.op === 'pin' || obj.op === 'unpin') {
                        if (typeof obj.id === 'string') chatLog.pin(obj.id, obj.op === 'pin');
                        return;
                    }
                    if (obj.op === 'edit' || obj.op === 'delete') {
                        if (typeof obj.id !== 'string') return;
                        if (obj.op === 'edit' && (typeof obj.message !== 'string' || !obj.message.trim())) return;
                        const text = typeof obj.message === 'string' ? obj.message.slice(0, MAX_CHAT_LENGTH) : undefined;
                        chatLog.change(obj.id, msg.from?.identity, obj.op, text);
                        return;
                    }
                    // Messages without text (e.g. reactions from v2.4.0) are ignored.
                    if (typeof obj.id !== 'string' || typeof obj.message !== 'string' || obj.id.length > 64) return;
                    chatLog.push({
                        id: obj.id,
                        message: obj.message.slice(0, MAX_CHAT_LENGTH),
                        // never trust a remote clock blindly
                        timestamp: typeof obj.timestamp === 'number' && Math.abs(obj.timestamp - Date.now()) < 300_000 ? obj.timestamp : Date.now(),
                        from: msg.from,
                        reply: cleanReply(obj.reply),
                        poll: cleanPoll(obj.poll),
                        card: cleanCard(obj.card),
                        mentions: cleanMentions(obj.mentions),
                    });
                } catch {
                    /* ignore malformed */
                }
            },
            [chatLog, dec],
        ),
    );

    const send = useCallback(
        async (text: string, { reply, poll, card, mentions }: ChatExtras = {}) => {
            const message = text.slice(0, MAX_CHAT_LENGTH);
            const entry = {
                id: crypto.randomUUID(), message, timestamp: Date.now(), ...(reply ? { reply } : {}), ...(poll ? { poll } : {}), ...(card ? { card } : {}),
                ...(mentions?.length ? { mentions } : {}),
            };
            await sendRaw(encd.encode(JSON.stringify(entry)), { reliable: true });
            chatLog.push({ ...entry, from: room.localParticipant });
            return entry;
        },
        [sendRaw, encd, chatLog, room],
    );

    /** Edits (within 30 minutes) or deletes an own message for everyone in the room. */
    const change = useCallback(
        async (id: string, op: 'edit' | 'delete', text?: string) => {
            const message = text?.slice(0, MAX_CHAT_LENGTH);
            if (!chatLog.change(id, room.localParticipant.identity, op, message)) {
                throw new Error(op === 'edit' ? 'Messages can only be edited for 30 minutes' : 'Message could not be deleted');
            }
            await sendRaw(encd.encode(JSON.stringify(op === 'edit' ? { op, id, message } : { op, id })), { reliable: true });
        },
        [sendRaw, encd, chatLog, room],
    );

    const pin = useCallback(
        async (id: string, pinned: boolean) => {
            if (!chatLog.pin(id, pinned)) throw new Error('Message could not be pinned');
            await sendRaw(encd.encode(JSON.stringify({ op: pinned ? 'pin' : 'unpin', id })), { reliable: true });
        },
        [sendRaw, encd, chatLog],
    );

    const respond = useCallback(
        async (id: string, data: Record<string, unknown> | null) => {
            const wire = JSON.stringify({ op: 'respond', id, data });
            if (wire.length > MAX_RESPONSE) throw new Error('That is too much for one card');
            if (!chatLog.respond(id, room.localParticipant.identity, data)) throw new Error('Could not be saved');
            await sendRaw(encd.encode(wire), { reliable: true });
        },
        [sendRaw, encd, chatLog, room],
    );

    const react = useCallback(
        async (id: string, emoji: string | null) => {
            if (!chatLog.react(id, room.localParticipant.identity, emoji)) throw new Error('Could not be saved');
            await sendRaw(encd.encode(JSON.stringify({ op: 'react', id, emoji })), { reliable: true });
        },
        [sendRaw, encd, chatLog, room],
    );

    const chatMessages = useSyncExternalStore(chatLog.subscribe, chatLog.get);
    const responses = useSyncExternalStore(chatLog.subscribe, chatLog.getResponses);
    const pins = useSyncExternalStore(chatLog.subscribe, chatLog.getPins);
    const reactions = useSyncExternalStore(chatLog.subscribe, chatLog.getReactions);
    return { send, change, pin, respond, react, chatMessages, pins, responses, reactions, isSending: false };
}
