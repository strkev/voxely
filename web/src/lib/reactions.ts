/**
 * The emojis Voxely can send as reactions, in the room and on chat messages.
 * Only the index travels over the wire, so a peer can never inject other text.
 */
export const REACTIONS = ['👍', '❤️', '😂', '😮', '👏', '🎉'] as const;

export function isReactionIndex(v: unknown): v is number {
    return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < REACTIONS.length;
}
