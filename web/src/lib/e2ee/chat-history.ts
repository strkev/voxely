/** Loading a chat from the server, this device's copy and imports (used by the chat and by export). */
import { api } from '@/lib/api';
import { logger } from '@/lib/log';
import { readArchive } from './chat-archive';
import { PAGE, Timeline, type TimelineMessage } from './chat-timeline';
import { ChatError, type GroupChatKeys, type StoredChatMessage } from './group-chat';
import { collect, readImport, readLocalChat } from './local-chat';

const log = logger('chat-history');

/** One page of the server's history, oldest first. */
export async function fetchPage(chat: GroupChatKeys, before?: number, limit = PAGE): Promise<{ messages: TimelineMessage[]; hasMore: boolean }> {
    const r = await api<{ messages: StoredChatMessage[]; hasMore: boolean }>(
        `/api/groups/${chat.groupId}/chat/messages?limit=${limit}${before ? `&before=${before}` : ''}`);
    if (!r.ok) throw new ChatError(r.data.error || 'Could not load messages');
    const messages = await Promise.all((r.data.messages ?? []).map(m => chat.decrypt(m)));
    return { messages: messages.map(m => ({ ...m, history: true })), hasMore: r.data.hasMore };
}

/** Adds this device's copy to the timeline (only what is not in it yet). */
export async function addLocal(chat: GroupChatKeys, timeline: Timeline): Promise<void> {
    try {
        const { messages, responses } = await readLocalChat(chat.me.userId, chat.groupId);
        const fresh = messages.filter(m => !timeline.get(m.id)?.local);
        timeline.addResponses(await Promise.all(responses.map(r => chat.decryptResponse(r))));
        timeline.add((await Promise.all(fresh.map(m => chat.decrypt(m)))).map(m => ({ ...m, history: true, local: true })));
    } catch (err) {
        log.warn('no local copy', err); // private window: the server keeps the messages
    }
}

/** Adds imported messages; resolves to how many there are. */
export async function addImported(chat: GroupChatKeys, timeline: Timeline): Promise<number> {
    const data = await readImport(chat.me, chat.groupId);
    if (!data) return 0;
    const archive = readArchive(data);
    timeline.add(archive.messages);
    // Imported responses only for imported messages: real ones have their own.
    timeline.addResponses(archive.responses.filter(r => timeline.get(r.messageId)?.imported));
    return archive.messages.length;
}

/** Everything there is of a chat, for the export. */
export async function loadWholeChat(chat: GroupChatKeys, onProgress?: (messages: number) => void): Promise<Timeline> {
    const timeline = new Timeline();
    await collect(chat.me.userId, chat.groupId).catch(err => log.warn('collect', err));
    let n = 0;
    for (let before: number | undefined; ;) {
        const page = await fetchPage(chat, before, 100);
        timeline.addPage(page.messages, page.hasMore);
        n += page.messages.length;
        onProgress?.(n);
        if (!page.hasMore || page.messages.length === 0) {
            timeline.addPage([], false);
            break;
        }
        before = Math.min(...page.messages.map(m => m.seq));
    }
    await addLocal(chat, timeline);
    await addImported(chat, timeline);
    timeline.expire();
    timeline.showAll();
    const onServer = timeline.view().messages.filter(m => !m.notice && !m.deleted && !m.local && !m.imported).map(m => m.id);
    if (onServer.length) timeline.addResponses(await chat.responses(onServer));
    timeline.setPins((await chat.pins()).map(m => ({ ...m, history: true })));
    return timeline;
}
