/**
 * Persistent, end-to-end encrypted chat of a group or of two friends (see
 * lib/e2ee/group-chat.ts). Loads the history page by page, decrypts it
 * locally and receives new messages live through the realtime hub. In a zero
 * knowledge chat the history is this device's copy (lib/e2ee/local-chat.ts).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { realtime } from '@/lib/realtime';
import { CHAT_EDIT_WINDOW_MS, mentionSpans, type ChatOp } from '@/lib/chat-message';
import { addImported, addLocal, fetchPage } from '@/lib/e2ee/chat-history';
import { Timeline, type TimelineMessage, type TimelineView } from '@/lib/e2ee/chat-timeline';
import { ChatError, openGroupChat, type ChatExtras, type ChatMember, type ChatReminder, type StoredChatResponse, type GroupChatKeys, type StoredChatMessage } from '@/lib/e2ee/group-chat';
import { subscribeContacts } from '@/lib/e2ee/contacts';
import { collect, eraseLocal, onCollected, onImported } from '@/lib/e2ee/local-chat';
import { logger } from '@/lib/log';
import { findChat, friendIn, useGroupsStore } from '@/store/useGroupsStore';

const log = logger('group-chat');

/** Event reminders go off this long before the start. */
export const EVENT_REMINDER_LEAD = 10 * 60 * 1000;

export type GroupChatStatus = 'off' | 'loading' | 'ready' | 'no-keys' | 'error';

export type GroupChatMessage = TimelineMessage;

const EMPTY: TimelineView = { messages: [], pins: [], responses: {}, reactions: {}, hasMore: false, erase: [] };

/** The server does not have the message (any more): change this device's and the others' copies instead. */
const onlyOnDevices = (err: unknown) => err instanceof ChatError && (err.code === 'held' || err.code === 'gone');

/** Whether the page is in view (not a background tab, a minimised window or a locked phone). */
function usePageVisible(): boolean {
    const [visible, setVisible] = useState(() => document.visibilityState === 'visible');
    useEffect(() => {
        const on = () => setVisible(document.visibilityState === 'visible');
        document.addEventListener('visibilitychange', on);
        return () => document.removeEventListener('visibilitychange', on);
    }, []);
    return visible;
}

/**
 * active: the chat is on screen. New messages then count as read (badge and
 * server read position) while the page is in view; otherwise they raise the
 * chat's unread badge.
 */
export function useGroupChat(groupId: string | null, userId: string | undefined, active = false) {
    const [status, setStatus] = useState<GroupChatStatus>('off');
    const [error, setError] = useState<string | null>(null);
    const [view, setView] = useState<TimelineView>(EMPTY);
    /** The members with their public keys, as this chat uses them. */
    const [members, setMembers] = useState<ChatMember[]>([]);
    /** Counted up to open the chat again. */
    const [reopen, setReopen] = useState(0);
    const [loadingOlder, setLoadingOlder] = useState(false);
    /** This member's reminders: message id → reminder. */
    const [reminders, setReminders] = useState<Record<string, ChatReminder>>({});
    // Messages whose responses and reactions were fetched (or are being fetched).
    const fetchedCards = useRef(new Set<string>());
    const chatRef = useRef<GroupChatKeys | null>(null);
    const timelineRef = useRef(new Timeline());
    const { messages, pins, responses, reactions, hasMore } = view;

    /** Shows what the timeline has now; erases what was deleted or has disappeared from this device's copy. */
    const expiryTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const publish = useCallback(() => {
        const timeline = timelineRef.current;
        const gone = timeline.expire();
        const next = timeline.view();
        setView(next);
        const chat = chatRef.current;
        const erase = [...gone, ...next.erase];
        if (chat && erase.length) {
            timeline.erased(next.erase);
            eraseLocal(chat.me.userId, chat.groupId, erase).catch(err => log.warn('erase', err));
        }
        clearTimeout(expiryTimer.current);
        const at = timeline.nextExpiry;
        // At most an hour at a time: timers stop while the computer sleeps.
        if (at !== null) expiryTimer.current = setTimeout(() => publish(), Math.min(Math.max(at - Date.now(), 0) + 200, 3_600_000));
    }, []);
    useEffect(() => () => clearTimeout(expiryTimer.current), [groupId]);

    const loadReminders = useCallback(async (chat: GroupChatKeys) => {
        try {
            const list = await chat.reminders();
            if (chatRef.current === chat) setReminders(Object.fromEntries(list.map(r => [r.messageId, r])));
        } catch (err) {
            log.warn('reminders', err);
        }
    }, []);

    const loadPins = useCallback(async (chat: GroupChatKeys) => {
        try {
            const list = await chat.pins();
            if (chatRef.current !== chat) return;
            timelineRef.current.setPins(list.map(m => ({ ...m, history: true })));
            publish();
        } catch (err) {
            log.warn('pins', err);
        }
    }, [publish]);

    // Open the chat: keys, newest page, this device's copy, live events.
    useEffect(() => {
        if (!groupId || !userId) {
            setStatus('off');
            return;
        }
        let cancelled = false;
        chatRef.current = null;
        const timeline = new Timeline();
        timelineRef.current = timeline;
        setView(EMPTY);
        setReminders({});
        setMembers([]);
        fetchedCards.current = new Set();
        setError(null);
        setStatus('loading');

        const load = async () => {
            try {
                const chat = await openGroupChat(groupId, userId, friendIn(findChat(useGroupsStore.getState(), groupId), userId));
                if (cancelled) return;
                if (!chat) {
                    setStatus('no-keys');
                    return;
                }
                // Set before loading, so live messages arriving meanwhile are kept.
                chatRef.current = chat;
                setMembers(chat.members);
                const [page] = await Promise.all([
                    fetchPage(chat),
                    collect(userId, groupId).catch(err => log.warn('collect', err)),
                ]);
                timeline.addPage(page.messages, page.hasMore);
                await addLocal(chat, timeline);
                await addImported(chat, timeline);
                if (cancelled) return;
                publish();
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
            if (cancelled) return;
            timeline.add([{ ...m, history: false }]);
            publish();
        });
        // Edited or deleted (only messages already here: others come with their page).
        const offUpdate = realtime.on('chat:update', async (d: { groupId: string; message: StoredChatMessage }) => {
            const chat = chatRef.current;
            if (!chat || d.groupId !== groupId || !timeline.has(d.message.id)) return;
            const m = await chat.decrypt(d.message);
            if (cancelled) return;
            timeline.add([{ ...m, history: true }]);
            publish();
        });
        const offResponse = realtime.on('chat:response', async (d: { groupId: string; response: StoredChatResponse }) => {
            const chat = chatRef.current;
            if (!chat || d.groupId !== groupId) return;
            const v = await chat.decryptResponse(d.response);
            if (cancelled) return;
            timeline.addResponses([v]);
            publish();
        });
        // Someone deleted what was stored from before a time.
        const offPurged = realtime.on('chat:purged', (d: { groupId: string; before: string }) => {
            if (d.groupId !== groupId || cancelled) return;
            timeline.purge(new Date(d.before).getTime());
            publish();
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
            const chat = chatRef.current;
            chat?.refresh().then(
                () => { if (!cancelled) setMembers(chat.members); },
                err => log.warn('refresh', err),
            );
        };
        // Someone's safety number was checked: what was refused before counts now.
        const offContacts = subscribeContacts(() => { if (chatRef.current?.refused) setReopen(n => n + 1); });
        const offEpoch = realtime.on('chat:epoch', refresh);
        const offGroups = realtime.on('groups:changed', () => refresh());
        // Messages moved from the server to this device.
        const offCollected = onCollected(async id => {
            const chat = chatRef.current;
            if (!chat || id !== groupId) return;
            await addLocal(chat, timeline);
            if (!cancelled) publish();
        });
        const offImported = onImported(async id => {
            const chat = chatRef.current;
            if (!chat || id !== groupId) return;
            timeline.removeImported();
            await addImported(chat, timeline);
            if (!cancelled) publish();
        });
        // After a reconnect, fetch what was missed.
        const offReconnect = realtime.on('reconnect', async () => {
            const chat = chatRef.current;
            if (!chat) return;
            try {
                await chat.refresh();
                const page = await fetchPage(chat);
                await collect(userId, groupId).catch(err => log.warn('collect', err));
                if (cancelled) return;
                timeline.addNewest(page.messages, page.hasMore);
                publish();
                void loadPins(chat);
                void loadReminders(chat);
                // Responses may have changed meanwhile: fetch them all again.
                const known = [...fetchedCards.current].filter(id => timeline.has(id) && !timeline.get(id)?.local);
                if (known.length) {
                    timeline.replaceResponses(known, await chat.responses(known));
                    if (!cancelled) publish();
                }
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
            offPurged();
            offReminder();
            offEpoch();
            offContacts();
            offGroups();
            offCollected();
            offImported();
            offReconnect();
        };
    }, [groupId, userId, reopen, publish, loadPins, loadReminders]);

    // On screen: this chat's messages don't raise the badge, and what is
    // shown is marked read. Not in a background tab: nobody sees them there.
    const seen = usePageVisible() && active;
    useEffect(() => {
        if (!seen || !groupId) return;
        const store = useGroupsStore.getState();
        store.setViewingChat(groupId);
        store.clearUnread(groupId);
        return () => {
            if (useGroupsStore.getState().viewingChat === groupId) useGroupsStore.getState().setViewingChat(null);
        };
    }, [seen, groupId]);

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
            ? (findChat(useGroupsStore.getState(), groupId)?.lastReadSeq ?? null)
            : null;
    }, [active, groupId]);

    const lastMarkedRef = useRef(0);
    useEffect(() => {
        lastMarkedRef.current = 0;
    }, [groupId]);
    let latestSeq = 0;
    for (const m of messages) if (!m.imported && m.seq > latestSeq) latestSeq = m.seq;
    useEffect(() => {
        if (!seen || !groupId || status !== 'ready' || latestSeq <= lastMarkedRef.current) return;
        lastMarkedRef.current = latestSeq;
        useGroupsStore.getState().markRead(groupId, latestSeq);
    }, [seen, groupId, status, latestSeq]);

    /** Shows older messages, from here or with the server's next page. */
    const stepBack = useCallback(async (): Promise<boolean> => {
        const chat = chatRef.current;
        const timeline = timelineRef.current;
        if (!chat) return false;
        if (timeline.needsPage) {
            const page = await fetchPage(chat, timeline.cursor ?? undefined);
            if (timelineRef.current !== timeline) return false;
            timeline.addPage(page.messages, page.hasMore && page.messages.length > 0);
        }
        timeline.showOlder();
        const more = timeline.view().hasMore;
        publish();
        return more;
    }, [publish]);

    const loadOlder = useCallback(async () => {
        if (loadingOlder || !hasMore) return;
        setLoadingOlder(true);
        try {
            await stepBack();
        } catch (err) {
            log.warn('older', err);
        } finally {
            setLoadingOlder(false);
        }
    }, [stepBack, hasMore, loadingOlder]);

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
        setUnreadFrom(messages.find(m => m.seq > read && m.senderId !== userId && !m.deleted && !m.notice && !m.imported)?.id ?? null);
    }, [active, status, unreadFrom, loadingOlder, messages, hasMore, loadOlder, userId]);

    /** Adds a message this browser sent. */
    const addSent = useCallback(async (chat: GroupChatKeys, stored: StoredChatMessage) => {
        const m = await chat.decrypt(stored);
        if (chatRef.current !== chat) return;
        timelineRef.current.add([{ ...m, history: false }]);
        publish();
    }, [publish]);

    /** Runs an action on the open chat; resolves to an error message or null. */
    const act = useCallback(async (what: string, fn: (chat: GroupChatKeys) => Promise<void>): Promise<string | null> => {
        const chat = chatRef.current;
        if (!chat) return 'The chat is not ready yet';
        try {
            await fn(chat);
            return null;
        } catch (err) {
            log.warn(what, err);
            return (err as Error).message;
        }
    }, []);

    /** Changes a message on the server, or as a message to the devices when only they have it. */
    const change = useCallback(async (chat: GroupChatKeys, m: TimelineMessage | undefined, op: ChatOp, onServer: () => Promise<void>) => {
        if (m?.imported) throw new ChatError('Imported messages cannot be changed');
        if (!m?.held && !m?.local) {
            try {
                await onServer();
                return;
            } catch (err) {
                if (!onlyOnDevices(err)) throw err;
            }
        }
        await addSent(chat, await chat.sendOp(op, m?.expiresAt));
    }, [addSent]);

    /** Encrypts and sends. */
    const send = useCallback((text: string, extras?: ChatExtras) => act('send', async chat => {
        const stored = await chat.send(text, extras);
        await addSent(chat, stored);
        // Who sends an event or countdown is reminded of it.
        const c = extras?.card;
        if ((c?.kind === 'event' || c?.kind === 'countdown') && c.at > Date.now() && !stored.held) {
            const at = new Date(c.kind === 'event' ? Math.max(Date.now(), c.at - EVENT_REMINDER_LEAD) : c.at);
            chat.remind(stored.id, c.kind, at).then(
                () => setReminders(prev => ({ ...prev, [stored.id]: { messageId: stored.id, kind: c.kind, at: at.toISOString(), sent: false } })),
                err => log.warn('remind', err),
            );
        }
    }), [act, addSent]);

    /** Re-encrypts an own message with new text. */
    const edit = useCallback((id: string, text: string) => act('edit', async chat => {
        const m = timelineRef.current.view().messages.find(x => x.id === id);
        if (!m) throw new ChatError('The chat is not ready yet');
        if (m.senderId !== chat.me.userId) throw new ChatError('You can only edit your own messages');
        if (Date.now() - new Date(m.createdAt).getTime() > CHAT_EDIT_WINDOW_MS) throw new ChatError('Messages can only be edited for 30 minutes');
        const mentions = m.mentions?.filter(x => mentionSpans(text, [x.name]).length > 0);
        await change(chat, m, { type: 'edit', target: id, text, ...(mentions?.length ? { mentions } : {}) }, async () => {
            const stored = await chat.edit(m, text);
            await addSent(chat, stored);
        });
    }), [act, change, addSent]);

    /** Deletes an own message for everyone. */
    const remove = useCallback((id: string) => act('delete', async chat => {
        const m = timelineRef.current.get(id);
        const onServer = async () => addSent(chat, await chat.remove(id));
        await change(chat, m, { type: 'delete', target: id }, onServer);
        // It may still wait on the server for someone: gone there too, right away.
        if (m?.held || m?.local) {
            await chat.remove(id).catch(err => { if (!onlyOnDevices(err)) throw err; });
        }
    }), [act, change, addSent]);

    /** Pins or unpins for everyone. */
    const pin = useCallback((id: string, pinned: boolean) => act('pin', async chat => {
        await change(chat, timelineRef.current.get(id), { type: 'pin', target: id, pinned }, async () => {
            await chat.pin(id, pinned);
            await loadPins(chat);
        });
    }), [act, change, loadPins]);

    /** Responds to a poll or card (null: takes it back). */
    const respond = useCallback((messageId: string, data: Record<string, unknown> | null) => act('respond', async chat => {
        await change(chat, timelineRef.current.get(messageId), { type: 'response', target: messageId, data }, async () => {
            const stored = await chat.respond(messageId, data);
            timelineRef.current.addResponses([{
                messageId,
                userId: stored.userId,
                response: stored.ciphertext && data ? { data: { ...data, v: 1 }, at: new Date(stored.updatedAt).getTime() } : null,
            }]);
            publish();
        });
    }), [act, change, publish]);

    /** Reacts to a message with an emoji (null: takes it back). */
    const react = useCallback((messageId: string, emoji: string | null) => act('react', async chat => {
        await change(chat, timelineRef.current.get(messageId), { type: 'reaction', target: messageId, emoji }, async () => {
            const stored = await chat.react(messageId, emoji);
            timelineRef.current.addResponses([await chat.decryptResponse(stored)]);
            publish();
        });
    }), [act, change, publish]);

    /** Sets (or with null cancels) a reminder. */
    const remind = useCallback((messageId: string, kind: 'event' | 'countdown', at: Date | null) => act('remind', async chat => {
        await chat.remind(messageId, kind, at);
        setReminders(prev => {
            const { [messageId]: _old, ...rest } = prev;
            return at ? { ...rest, [messageId]: { messageId, kind, at: at.toISOString(), sent: false } } : rest;
        });
    }), [act]);

    /**
     * An event made from a date search counts who ticked that date as going.
     * Their own device turns that into a real answer, with a reminder, once.
     */
    const confirmGoing = useCallback(async (m: GroupChatMessage) => {
        const c = m.card;
        if (!userId || m.imported || c?.kind !== 'event' || !c.going?.includes(userId) || c.at <= Date.now()) return;
        if (await respond(m.id, { rsvp: 'yes' })) return;
        if (!m.held && !m.local) await remind(m.id, 'event', new Date(Math.max(Date.now() + 5000, c.at - EVENT_REMINDER_LEAD)));
    }, [userId, respond, remind]);

    // Fetch the reactions, and the responses of polls and cards, of messages as they appear.
    useEffect(() => {
        const chat = chatRef.current;
        if (!chat || status !== 'ready') return;
        const fresh = messages.filter(m => !m.notice && !m.deleted && !m.imported && !fetchedCards.current.has(m.id));
        if (fresh.length === 0) return;
        fresh.forEach(m => fetchedCards.current.add(m.id));
        const cards = fresh.filter(m => m.poll || m.card);
        const confirm = () => {
            const known = timelineRef.current.view().responses;
            for (const m of cards) if (userId && !known[m.id]?.[userId]) void confirmGoing(m);
        };
        // This device's copy came with its responses, and nobody has reacted to
        // a message that just arrived (what comes later comes live).
        const ids = fresh.filter(m => !m.local && (m.history || m.poll || m.card)).map(m => m.id);
        if (ids.length === 0) {
            confirm();
            return;
        }
        chat.responses(ids).then(
            list => {
                if (chatRef.current !== chat) return;
                timelineRef.current.addResponses(list);
                publish();
                confirm();
            },
            err => {
                ids.forEach(id => fetchedCards.current.delete(id));
                log.warn('responses', err);
            },
        );
    }, [messages, status, publish, confirmGoing, userId]);

    /** Loads older messages until `id` is there (to jump to a pinned message). */
    const loadUntil = useCallback(async (id: string): Promise<boolean> => {
        const shown = () => timelineRef.current.view().messages.some(m => m.id === id);
        for (let i = 0; i < 20; i++) {
            if (shown()) return true;
            if (!(await stepBack())) break;
        }
        return shown();
    }, [stepBack]);

    return {
        unreadFrom, status, error, members, messages, pins, responses, reactions, respond, react, reminders, remind, hasMore, loadingOlder, loadOlder,
        /** Loads one older step (search); resolves to whether still older ones exist. */
        loadOlderPage: stepBack,
        loadUntil, send, edit, remove, pin,
    };
}
