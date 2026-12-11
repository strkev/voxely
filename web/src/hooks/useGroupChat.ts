/**
 * Persistent, end-to-end encrypted chat of a group room (see
 * lib/e2ee/group-chat.ts). Loads the history page by page, decrypts it
 * locally and receives new messages live through the realtime hub.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { realtime } from '@/lib/realtime';
import { ChatError, openGroupChat, type DecryptedChatMessage, type GroupChatKeys, type StoredChatMessage } from '@/lib/e2ee/group-chat';
import { logger } from '@/lib/log';
import { useGroupsStore } from '@/store/useGroupsStore';

const log = logger('group-chat');

const PAGE = 50;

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
    const chatRef = useRef<GroupChatKeys | null>(null);

    /** Adds messages, keeping one per id, ordered by the server's sequence. */
    const merge = useCallback((incoming: GroupChatMessage[]) => {
        if (incoming.length === 0) return;
        setMessages(prev => {
            const byId = new Map(prev.map(m => [m.id, m]));
            for (const m of incoming) if (!byId.has(m.id)) byId.set(m.id, m);
            return [...byId.values()].sort((a, b) => a.seq - b.seq);
        });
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
            } catch (err) {
                log.warn('catch up', err);
            }
        });
        return () => {
            cancelled = true;
            offMessage();
            offEpoch();
            offGroups();
            offReconnect();
        };
    }, [groupId, userId, fetchPage, merge]);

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

    /** Encrypts and sends; resolves to an error message or null. */
    const send = useCallback(
        async (text: string): Promise<string | null> => {
            const chat = chatRef.current;
            if (!chat) return 'The chat is not ready yet';
            try {
                const stored = await chat.send(text);
                merge([{ ...(await chat.decrypt(stored)), history: false }]);
                return null;
            } catch (err) {
                log.error('send', err);
                return (err as Error).message;
            }
        },
        [merge],
    );

    return { status, error, messages, hasMore, loadingOlder, loadOlder, send };
}
