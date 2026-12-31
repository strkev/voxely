/**
 * What was typed but not sent, per chat. Only in memory: chats are end-to-end
 * encrypted, so their text is not left readable in the browser's storage.
 */
const drafts = new Map<string, string>();

export const draftOf = (chatId: string) => drafts.get(chatId) ?? '';

export function keepDraft(chatId: string, text: string) {
    if (text.trim()) drafts.set(chatId, text);
    else drafts.delete(chatId);
}

export const clearDrafts = () => drafts.clear();
