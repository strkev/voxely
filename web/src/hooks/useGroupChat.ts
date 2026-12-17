/**
 * Persistent, end-to-end encrypted chat of a group room (see
 * lib/e2ee/group-chat.ts). Loads the history page by page, decrypts it
 * locally and receives new messages live through the realtime hub.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { realtime } from '@/lib/realtime';
import type { CardResponses } from '@/lib/chat-message';
import { ChatError, openGroupChat, type ChatExtras, type ChatReminder, type DecryptedChatMessage, type DecryptedChatResponse, type StoredChatResponse, type GroupChatKeys, type StoredChatMessage } from '@/lib/e2ee/group-chat';
import { logger } from '@/lib/log';
import { useGroupsStore } from '@/store/useGroupsStore';

const log = logger('group-chat');

const PAGE = 50;

/** Event reminders go off this long before the start. */
export const EVENT_REMINDER_LEAD = 10 * 60 * 1000;

export type GroupChatStatus = 'off' | 'loading' | 'ready' | 'no-keys' | 'error';

export interface GroupChatMessage extends DecryptedChatMessage {
    /** Loaded with the history (no toast / unread count for these). */
    history: boolean;
}

/**
 * active: the chat is on screen. New messages then count as read (badge and
 * server read position); otherwise they raise the group's unread badge.
 */
export function useGroupChat(groupId: string | null, userId: string | undefined, active = false) {
    const [status, setStatus] = useState<GroupChatStatus>('off');
    const [error, setError] = useState<string | null>(null);
    const [messages, setMessages] = useState<GroupChatMessage[]>([]);
    const [hasMore, setHasMore] = useState(false);
    const [loadingOlder, setLoadingOlder] = useState(false);
    /** Pinned messages, most recently pinned first. */
    const [pins, setPins] = useState<DecryptedChatMessage[]>([]);
    /** Responses to polls and cards: message id → member id → response. */
    const [responses, setResponses] = useState<Record<string, CardResponses>>({});
    /** This member's reminders: message id → reminder. */
    const [reminders, setReminders] = useState<Record<string, ChatReminder>>({});
    // Polls and cards whose responses were fetched (or are being fetched).
    const fetchedCards = useRef(new Set<string>());

    const applyResponses = useCallback((list: DecryptedChatResponse[]) => {
        if (list.length === 0) return;
        setResponses(prev => {
            const next = { ...prev };
            for (const v of list) {
                const card = { ...(next[v.messageId] ?? {}) };
                if (v.response) card[v.userId] = v.response;
                else delete card[v.userId];
                next[v.messageId] = card;
            }
            return next;
        });
    }, []);
    const loadReminders = useCallback(async (chat: GroupChatKeys) => {
        try {
            const list = await chat.reminders();
            if (chatRef.current === chat) setReminders(Object.fromEntries(list.map(r => [r.messageId, r])));
        } catch (err) {
            log.warn('reminders', err);
        }
    }, []);
    const chatRef = useRef<GroupChatKeys | null>(null);

    /**
     * Adds or updates messages (edits, deletions, a reloaded page), one per
     * id, ordered by the server's sequence. A known message keeps its
     * history flag, so an update never counts as a new message.
     */
    const merge = useCallback((incoming: GroupChatMessage[]) => {
        if (incoming.length === 0) return;
        setMessages(prev => {
            const byId = new Map(prev.map(m => [m.id, m]));
            for (const m of incoming) {
                const known = byId.get(m.id);
                byId.set(m.id, known ? { ...m, history: known.history } : m);
            }
            return [...byId.values()].sort((a, b) => a.seq - b.seq);
        });
    }, []);

    /** Replaces a message that is already shown (also in the pins; a deleted one leaves them). */
    const update = useCallback((m: DecryptedChatMessage) => {
        setMessages(prev => prev.map(x => (x.id === m.id ? { ...m, history: x.history } : x)));
        setPins(prev => (m.deleted ? prev.filter(x => x.id !== m.id) : prev.map(x => (x.id === m.id ? m : x))));
    }, []);

    const loadPins = useCallback(async (chat: GroupChatKeys) => {
        try {
            const list = await chat.pins();
            if (chatRef.current === chat) setPins(list);
        } catch (err) {
            log.warn('pins', err);
        }
    }, []);

    const fetchPage = useCallback(async (chat: GroupChatKeys, before?: number) => {
        const q = `?limit=${PAGE}${before ? `&before=${before}` : ''}`;
        const r = await api<{ messages: StoredChatMessage[]; hasMore: boolean }>(`/api/groups/${chat.groupId}/chat/messages${q}`);
        if (!r.ok) throw new ChatError(r.data.error || 'Could not load messages');
        const decrypted = await Promise.all((r.data.messages ?? []).map(m => chat.decrypt(m)));
        return { messages: decrypted.map(m => ({ ...m, history: true })), hasMore: r.data.hasMore };
    }, []);

    // Open the chat: keys, newest page, live events.
    useEffect(() => {
        if (!groupId || !userId) {
            setStatus('off');
            return;
        }
        let cancelled = false;
        chatRef.current = null;
        setMessages([]);
        setPins([]);
        setResponses({});
        setReminders({});
        fetchedCards.current = new Set();
        setHasMore(false);
        setError(null);
        setStatus('loading');

        const load = async () => {
            try {
                const chat = await openGroupChat(groupId, userId);
                if (cancelled) return;
                if (!chat) {
                    setStatus('no-keys');
                    return;
                }
                // Set before loading, so live messages arriving meanwhile are kept.
                chatRef.current = chat;
                const page = await fetchPage(chat);
                if (cancelled) return;
                merge(page.messages);
                setHasMore(page.hasMore);
                setStatus('ready');
                void loadPins(chat);
                void loadReminders(chat);
            } catch (err) {
                if (cancelled) return;
                log.error('open', err);
                setError((err as Error).message);
                setStatus('error');
            }
        };
        void load();

        const offMessage = realtime.on('chat:message', async (d: { groupId: string; message: StoredChatMessage }) => {
            const chat = chatRef.current;
            if (!chat || d.groupId !== groupId) return;
            const m = await chat.decrypt(d.message);
            if (!cancelled) merge([{ ...m, history: false }]);
        });
        // Edited or deleted (only messages already here: others come with their page).
        const offUpdate = realtime.on('chat:update', async (d: { groupId: string; message: StoredChatMessage }) => {
            const chat = chatRef.current;
            if (!chat || d.groupId !== groupId) return;
            const m = await chat.decrypt(d.message);
            if (!cancelled) update(m);
        });
        const offResponse = realtime.on('chat:response', async (d: { groupId: string; response: StoredChatResponse }) => {
            const chat = chatRef.current;
            if (!chat || d.groupId !== groupId) return;
            const v = await chat.decryptResponse(d.response);
            if (!cancelled) applyResponses([v]);
        });
        // A reminder went off (the toast is shown app-wide): mark it sent.
        const offReminder = realtime.on('chat:reminder', (d: { groupId: string; messageId: string }) => {
            if (d.groupId !== groupId) return;
            setReminders(prev => (prev[d.messageId] ? { ...prev, [d.messageId]: { ...prev[d.messageId], sent: true } } : prev));
        });
        const offPins = realtime.on('chat:pins', (d: { groupId: string }) => {
            const chat = chatRef.current;
            if (chat && d.groupId === groupId) void loadPins(chat);
        });
        // New epoch or new members: fetch keys (also our key for a new epoch).
        const refresh = (d?: { groupId?: string }) => {
            if (d?.groupId && d.groupId !== groupId) return;
            chatRef.current?.refresh().catch(err => log.warn('refresh', err));
        };
        const offEpoch = realtime.on('chat:epoch', refresh);
        const offGroups = realtime.on('groups:changed', () => refresh());
        // After a reconnect, fetch what was missed.
        const offReconnect = realtime.on('reconnect', async () => {
            const chat = chatRef.current;
            if (!chat) return;
            try {
                await chat.refresh();
                const page = await fetchPage(chat);
                if (!cancelled) merge(page.messages);
                void loadPins(chat);
                void loadReminders(chat);
                // Responses may have changed meanwhile: fetch them all again.
                const cards = [...fetchedCards.current];
                if (cards.length) applyResponses(await chat.responses(cards));
            } catch (err) {
                log.warn('catch up', err);
            }
        });
        return () => {
            cancelled = true;
            offMessage();
            offUpdate();
            offPins();
            offResponse();
            offReminder();
            offEpoch();
            offGroups();
            offReconnect();
        };
    }, [groupId, userId, fetchPage, merge, update, loadPins, loadReminders, applyResponses]);

    // On screen: this chat's messages don't raise the badge, and what is
    // shown is marked read.
    useEffect(() => {
        if (!active || !groupId) return;
        const store = useGroupsStore.getState();
        store.setViewingChat(groupId);
        store.clearUnread(groupId);
        return () => {
            if (useGroupsStore.getState().viewingChat === groupId) useGroupsStore.getState().setViewingChat(null);
        };
    }, [active, groupId]);

    // "New messages": the read position when the chat comes on screen (before
    // it is marked read), and the first message from others after it. Decided
    // once per opening; older pages load first if it is not loaded yet.
    // undefined: not decided yet.
    const [unreadFrom, setUnreadFrom] = useState<string | null | undefined>(undefined);
    const readAtOpen = useRef<number | null>(null);
    const unreadPages = useRef(0);
    useEffect(() => {
        setUnreadFrom(undefined);
        unreadPages.current = 0;
        readAtOpen.current = active && groupId
            ? (useGroupsStore.getState().groups.find(g => g.id === groupId)?.lastReadSeq ?? null)
            : null;
    }, [active, groupId]);

    const lastMarkedRef = useRef(0);
    useEffect(() => {
        lastMarkedRef.current = 0;
    }, [groupId]);
    const latestSeq = messages.length ? messages[messages.length - 1].seq : 0;
    useEffect(() => {
        if (!active || !groupId || status !== 'ready' || latestSeq <= lastMarkedRef.current) return;
        lastMarkedRef.current = latestSeq;
        useGroupsStore.getState().markRead(groupId, latestSeq);
    }, [active, groupId, status, latestSeq]);

    const loadOlder = useCallback(async () => {
        const chat = chatRef.current;
        if (!chat || loadingOlder || !hasMore) return;
        setLoadingOlder(true);
        try {
            const oldest = messages[0]?.seq;
            const page = await fetchPage(chat, oldest);
            merge(page.messages);
            setHasMore(page.hasMore);
        } catch (err) {
            log.warn('older', err);
        } finally {
            setLoadingOlder(false);
        }
    }, [fetchPage, merge, messages, hasMore, loadingOlder]);

    useEffect(() => {
        if (!active || status !== 'ready' || unreadFrom !== undefined || loadingOlder) return;
        const read = readAtOpen.current;
        if (read === null) {
            setUnreadFrom(null);
            return;
        }
        // Not everything after the read position loaded yet: an older page first.
        if ((messages[0]?.seq ?? Infinity) > read + 1 && hasMore && unreadPages.current < 5) {
            unreadPages.current++;
            void loadOlder();
            return;
        }
        setUnreadFrom(messages.find(m => m.seq > read && m.senderId !== userId && !m.deleted)?.id ?? null);
    }, [active, status, unreadFrom, loadingOlder, messages, hasMore, loadOlder, userId]);

    /** Encrypts and sends; resolves to an error message or null. */
    const send = useCallback(
        async (text: string, extras?: ChatExtras): Promise<string | null> => {
            const chat = chatRef.current;
            if (!chat) return 'The chat is not ready yet';
            try {
                const stored = await chat.send(text, extras);
                merge([{ ...(await chat.decrypt(stored)), history: false }]);
                // Who sends an event or countdown is reminded of it.
                const c = extras?.card;
                if ((c?.kind === 'event' || c?.kind === 'countdown') && c.at > Date.now()) {
                    const at = new Date(c.kind === 'event' ? Math.max(Date.now(), c.at - EVENT_REMINDER_LEAD) : c.at);
                    chat.remind(stored.id, c.kind, at).then(
                        () => setReminders(prev => ({ ...prev, [stored.id]: { messageId: stored.id, kind: c.kind, at: at.toISOString(), sent: false } })),
                        err => log.warn('remind', err),
                    );
                }
                return null;
            } catch (err) {
                log.error('send', err);
                return (err as Error).message;
            }
        },
        [merge],
    );

    // Latest list for edit (which needs the message's epoch and quote).
    const messagesRef = useRef(messages);
    messagesRef.current = messages;

    /** Re-encrypts an own message with new text; resolves to an error message or null. */
    const edit = useCallback(
        async (id: string, text: string): Promise<string | null> => {
            const chat = chatRef.current;
            const m = messagesRef.current.find(x => x.id === id);
            if (!chat || !m) return 'The chat is not ready yet';
            try {
                update(await chat.decrypt(await chat.edit(m, text)));
                return null;
            } catch (err) {
                log.warn('edit', err);
                return (err as Error).message;
            }
        },
        [update],
    );

    /** Deletes an own message for everyone; resolves to an error message or null. */
    const remove = useCallback(
        async (id: string): Promise<string | null> => {
            const chat = chatRef.current;
            if (!chat) return 'The chat is not ready yet';
            try {
                update(await chat.decrypt(await chat.remove(id)));
                return null;
            } catch (err) {
                log.warn('delete', err);
                return (err as Error).message;
            }
        },
        [update],
    );

    /** Pins or unpins for the whole group; resolves to an error message or null. */
    const pin = useCallback(
        async (id: string, pinned: boolean): Promise<string | null> => {
            const chat = chatRef.current;
            if (!chat) return 'The chat is not ready yet';
            try {
                await chat.pin(id, pinned);
                await loadPins(chat);
                return null;
            } catch (err) {
                log.warn('pin', err);
                return (err as Error).message;
            }
        },
        [loadPins],
    );

    /** Responds to a poll or card (null: takes it back); resolves to an error message or null. */
    const respond = useCallback(
        async (messageId: string, data: Record<string, unknown> | null): Promise<string | null> => {
            const chat = chatRef.current;
            if (!chat) return 'The chat is not ready yet';
            try {
                const stored = await chat.respond(messageId, data);
                applyResponses([{
                    messageId,
                    userId: stored.userId,
                    response: stored.ciphertext && data ? { data: { ...data, v: 1 }, at: new Date(stored.updatedAt).getTime() } : null,
                }]);
                return null;
            } catch (err) {
                log.warn('respond', err);
                return (err as Error).message;
            }
        },
        [applyResponses],
    );

    /** Sets (or with null cancels) a reminder; resolves to an error message or null. */
    const remind = useCallback(
        async (messageId: string, kind: 'event' | 'countdown', at: Date | null): Promise<string | null> => {
            const chat = chatRef.current;
            if (!chat) return 'The chat is not ready yet';
            try {
                await chat.remind(messageId, kind, at);
                setReminders(prev => {
                    const { [messageId]: _old, ...rest } = prev;
                    return at ? { ...rest, [messageId]: { messageId, kind, at: at.toISOString(), sent: false } } : rest;
                });
                return null;
            } catch (err) {
                log.warn('remind', err);
                return (err as Error).message;
            }
        },
        [],
    );

    /**
     * An event made from a date search counts who ticked that date as going.
     * Their own device turns that into a real answer, with a reminder, once.
     */
    const confirmGoing = useCallback(async (m: GroupChatMessage) => {
        const c = m.card;
        if (!userId || c?.kind !== 'event' || !c.going?.includes(userId) || c.at <= Date.now()) return;
        if (await respond(m.id, { rsvp: 'yes' })) return;
        await remind(m.id, 'event', new Date(Math.max(Date.now() + 5000, c.at - EVENT_REMINDER_LEAD)));
    }, [userId, respond, remind]);

    // Fetch the responses of polls and cards as they appear (history pages, new messages).
    useEffect(() => {
        const chat = chatRef.current;
        if (!chat || status !== 'ready') return;
        const fresh = messages.filter(m => (m.poll || m.card) && !m.deleted && !fetchedCards.current.has(m.id)).map(m => m.id);
        if (fresh.length === 0) return;
        fresh.forEach(id => fetchedCards.current.add(id));
        chat.responses(fresh).then(
            list => {
                if (chatRef.current !== chat) return;
                applyResponses(list);
                for (const m of messages) if (fresh.includes(m.id) && !list.some(r => r.messageId === m.id && r.userId === userId)) void confirmGoing(m);
            },
            err => {
                fresh.forEach(id => fetchedCards.current.delete(id));
                log.warn('responses', err);
            },
        );
    }, [messages, status, applyResponses, confirmGoing, userId]);

    const hasMoreRef = useRef(hasMore);
    hasMoreRef.current = hasMore;

    /** Loads older pages until message `id` is there (to jump to a pinned message). */
    const loadUntil = useCallback(
        async (id: string): Promise<boolean> => {
            const chat = chatRef.current;
            if (!chat) return false;
            if (messagesRef.current.some(m => m.id === id)) return true;
            let oldest = messagesRef.current[0]?.seq;
            let more = hasMoreRef.current;
            for (let i = 0; i < 20 && more; i++) {
                const page = await fetchPage(chat, oldest);
                merge(page.messages);
                setHasMore(page.hasMore);
                more = page.hasMore;
                if (page.messages.some(m => m.id === id)) return true;
                if (page.messages.length === 0) break;
                oldest = Math.min(...page.messages.map(m => m.seq));
            }
            return false;
        },
        [fetchPage, merge],
    );

    /** Loads one older page (search); resolves to whether still older ones exist. */
    const loadOlderPage = useCallback(async (): Promise<boolean> => {
        const chat = chatRef.current;
        if (!chat || !hasMoreRef.current) return false;
        const seqs = messagesRef.current.map(m => m.seq);
        const page = await fetchPage(chat, seqs.length ? Math.min(...seqs) : undefined);
        merge(page.messages);
        setHasMore(page.hasMore);
        hasMoreRef.current = page.hasMore;
        return page.hasMore && page.messages.length > 0;
    }, [fetchPage, merge]);

    return { unreadFrom, status, error, messages, pins, responses, respond, reminders, remind, hasMore, loadingOlder, loadOlder, loadOlderPage, loadUntil, send, edit, remove, pin };
}
