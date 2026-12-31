import { useCallback, useEffect, useRef, useState } from 'react';
import { realtime } from '@/lib/realtime';

/** Told to the others again at most this often while someone keeps typing. */
const REPEAT_MS = 3000;
/** Without news for this long someone stopped (or their connection is gone). */
const TIMEOUT_MS = 6000;

/** Who else is typing in a stored chat, and telling them that we are. */
export function useTyping(groupId: string | null, nameOf: (id: string) => string) {
    const [ids, setIds] = useState<string[]>([]);
    const lastSent = useRef(0);

    useEffect(() => {
        setIds([]);
        lastSent.current = 0;
        if (!groupId) return;
        const timers = new Map<string, ReturnType<typeof setTimeout>>();
        const stop = (id: string) => {
            clearTimeout(timers.get(id));
            timers.delete(id);
            setIds(prev => (prev.includes(id) ? prev.filter(x => x !== id) : prev));
        };
        const offTyping = realtime.on('chat:typing', (d: { groupId: string; userId: string; typing: boolean }) => {
            if (d?.groupId !== groupId || typeof d.userId !== 'string') return;
            if (!d.typing) {
                stop(d.userId);
                return;
            }
            clearTimeout(timers.get(d.userId));
            timers.set(d.userId, setTimeout(() => stop(d.userId), TIMEOUT_MS));
            setIds(prev => (prev.includes(d.userId) ? prev : [...prev, d.userId]));
        });
        // Sent: no longer typing.
        const offMessage = realtime.on('chat:message', (d: { groupId: string; message?: { senderId?: string; silent?: boolean } }) => {
            if (d?.groupId === groupId && d.message?.senderId && !d.message.silent) stop(d.message.senderId);
        });
        return () => {
            offTyping();
            offMessage();
            timers.forEach(clearTimeout);
            if (lastSent.current) realtime.emit('chat:typing', { groupId, typing: false });
        };
    }, [groupId]);

    const sendTyping = useCallback((typing: boolean) => {
        if (!groupId) return;
        const now = Date.now();
        if (typing ? now - lastSent.current < REPEAT_MS : !lastSent.current) return;
        lastSent.current = typing ? now : 0;
        realtime.emit('chat:typing', { groupId, typing });
    }, [groupId]);

    return { typingUsers: ids.map(id => ({ userId: id, name: nameOf(id) })), sendTyping };
}
