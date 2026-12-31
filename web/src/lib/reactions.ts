/**
 * Emoji reactions: floating ones in a call and those on chat messages.
 *
 * In a call only the index into REACTIONS travels over the wire. On a message
 * it is the emoji itself, so everything received goes through cleanEmoji():
 * nobody can put other text below a message.
 */
export const REACTIONS = ['👍', '❤️', '😂', '😮', '👏', '🎉'] as const;

/** Behind "more" in the picker for messages. */
export const MORE_REACTIONS = [
    '👎', '🙏', '👌', '🤝', '💪', '🙌', '👀',
    '😀', '😅', '🤣', '😊', '😍', '🥰', '😘',
    '😎', '🤔', '🙄', '😬', '😴', '🤯', '🥳',
    '😢', '😭', '😱', '😡', '🤡', '💀', '👻',
    '🔥', '✨', '💯', '✅', '❌', '❓', '❗',
    '🍕', '🍻', '☕', '🎮', '🎵', '🚀', '🏆',
] as const;

export function isReactionIndex(v: unknown): v is number {
    return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < REACTIONS.length;
}

const PART = '\\p{Extended_Pictographic}(?:\\uFE0F|\\p{Emoji_Modifier})?';
const ONE_EMOJI = new RegExp(`^(?:\\p{Regional_Indicator}{2}|${PART}(?:\\u200D${PART})*)$`, 'u');

/** A single emoji, or undefined. */
export const cleanEmoji = (v: unknown): string | undefined => (typeof v === 'string' && v.length <= 32 && ONE_EMOJI.test(v) ? v : undefined);

/** One person's reaction to a message. */
export interface Reaction {
    emoji: string;
    /** When (ms); the chips stand in this order. */
    at: number;
}

/** Reactions to one message: member id → theirs (one each, the latest). */
export type Reactions = Record<string, Reaction>;

/** Reactions to a message, counted per emoji. */
export interface ReactionGroup {
    emoji: string;
    /** Who, in order. */
    people: { id: string; name: string }[];
    mine: boolean;
}

export function groupReactions(reactions: Reactions | undefined, myId: string, nameOf: (id: string) => string): ReactionGroup[] {
    const groups = new Map<string, ReactionGroup>();
    for (const [id, r] of Object.entries(reactions ?? {}).sort((a, b) => a[1].at - b[1].at)) {
        const g = groups.get(r.emoji) ?? { emoji: r.emoji, people: [], mine: false };
        g.people.push({ id, name: id === myId ? 'You' : nameOf(id) });
        if (id === myId) g.mine = true;
        groups.set(r.emoji, g);
    }
    return [...groups.values()];
}
