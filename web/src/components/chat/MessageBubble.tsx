import React, { useEffect, useRef } from 'react';
import type { ChatMessage } from '@/components/room/RoomTopbar';
import { Check, CheckCheck, ChevronDown, CircleSlash, Pin, Smile, Timer } from '@/lib/icons';
import { renderText, formatTime, previewText } from './utils';
import { PollCard } from './PollCard';
import { ReactionChips } from './Reactions';
import { ChatCardView } from './cards/ChatCardView';
import { useKeepInView } from './cards/keepInView';

const LONG_PRESS_MS = 450;

interface BubbleBodyProps {
    msg: ChatMessage;
    isOwn: boolean;
    currentUserId: string;
    /** The quoted message, when it is loaded (shows its current text, or that it was deleted). */
    quoted?: ChatMessage;
    /** Scrolls to the quoted message. */
    onJumpTo?: (id: string) => void;
    pinned?: boolean;
    /** Polls: a new choice of this user (empty: take the vote back). */
    onVote?: (pollId: string, options: string[]) => void;
    /** Search term to mark in the text. */
    query?: string;
}

/** The coloured bubble: quote, text, and "edited · time" at the bottom right. */
export function BubbleBody({ msg, isOwn, currentUserId, quoted, onJumpTo, pinned, onVote, query }: BubbleBodyProps) {
    // The quote: the loaded original if there is one, else the sender's snapshot.
    const reply = msg.reply;
    const quoteName = quoted ? quoted.name : reply?.name;
    const quoteUser = quoted ? quoted.userId : reply?.senderId;
    const quoteText = quoted ? (quoted.deleted ? 'This message was deleted' : previewText(quoted)) : reply?.text;
    const own = isOwn && !msg.deleted;

    return (
        <>
            {reply && !msg.deleted && (
                <button
                    type="button"
                    onClick={() => quoted && onJumpTo?.(quoted.id)}
                    disabled={!quoted}
                    title={quoted ? 'Show the original message' : undefined}
                    className={`
                        block w-full text-left mb-1.5 px-3 py-1.5 rounded-2xl text-xs not-italic
                        ${own ? 'bg-black/15' : 'bg-tint-strong'}
                        ${quoted ? 'cursor-pointer hover:opacity-80' : 'cursor-default'}
                    `}
                >
                    <span className={`block font-semibold ${own ? 'text-white' : 'text-primary'}`}>
                        {quoteUser === currentUserId ? 'You' : quoteName}
                    </span>
                    <span className={`block line-clamp-2 break-words ${own ? 'text-white/85' : 'text-text-muted'} ${quoted?.deleted ? 'italic' : ''}`}>
                        {quoteText}
                    </span>
                </button>
            )}

            {msg.deleted ? (
                <span className="inline-flex items-center gap-1.5">
                    <CircleSlash className="w-3.5 h-3.5 shrink-0" />
                    {isOwn ? 'You deleted this message' : 'This message was deleted'}
                </span>
            ) : msg.poll ? (
                <KeptInView><PollCard question={msg.text} poll={msg.poll} own={isOwn} onVote={onVote ? options => onVote(msg.id, options) : undefined} /></KeptInView>
            ) : msg.card ? (
                <ChatCardView msg={msg} own={isOwn} />
            ) : (
                renderText(msg.text, { mentions: msg.mentions, myId: currentUserId, own: isOwn, query })
            )}

            {/* Time, and whether it was edited or is pinned (WhatsApp style, bottom right) */}
            <span
                className={`flex items-center justify-end gap-1 text-[11px] leading-none mt-1 not-italic ${own ? 'text-white/75' : 'text-text-muted'}`}
                title={new Date(msg.timestamp).toLocaleString()}
            >
                {pinned && <Pin className="w-3 h-3" aria-label="Pinned" />}
                {msg.imported && <span title="From a backup file on this device">imported · </span>}
                {msg.edited && 'edited · '}
                {msg.expiresAt && <span className="inline-flex" title={`Disappears ${new Date(msg.expiresAt).toLocaleString()}`}><Timer className="w-3 h-3" aria-label="Disappearing message" /></span>}
                {formatTime(msg.timestamp)}
                {msg.receipt && <Receipt {...msg.receipt} />}
            </span>
        </>
    );
}

/** One mark: sent. Two: read by everyone who shares it. */
function Receipt({ readBy, all }: { readBy: string[]; all: boolean }) {
    const label = all ? 'Read' : readBy.length ? `Read by ${readBy.join(', ')}` : 'Sent';
    const Icon = all ? CheckCheck : Check;
    return <span className="inline-flex" title={label} data-receipt={all ? 'read' : 'sent'}><Icon className={`w-3.5 h-3.5 ${all ? 'text-white' : ''}`} aria-label={label} /></span>;
}

/** Classes of the bubble itself (shared with the copy shown above the menu). */
export function bubbleClass(msg: ChatMessage, isOwn: boolean): string {
    return `
        px-4 py-2.5 rounded-3xl text-sm leading-snug break-words
        ${msg.undecryptable ? 'italic opacity-70' : ''}
        ${msg.deleted
            ? 'bg-tint text-text-muted italic'
            : isOwn
                ? 'bg-bubble-own text-white shadow-md shadow-bubble-own/10'
                : 'bg-surface border border-line-subtle text-text-main shadow-sm'
        }
    `;
}

interface MessageBubbleProps extends BubbleBodyProps {
    /** Opens the actions menu (long press, right click, or the arrow on hover). */
    onOpenMenu?: (msg: ChatMessage, bubble: HTMLElement) => void;
    /** Opens the emoji picker next to the bubble. */
    onOpenReactions?: (msg: ChatMessage, bubble: HTMLElement) => void;
    /** Reacts with an emoji (null: takes it back). */
    onReact?: (id: string, emoji: string | null) => void;
    /** The menu is open for this message: its copy floats above the blur. */
    menuOpen?: boolean;
    /** Briefly marked after jumping to it from a quote or a pin. */
    highlighted?: boolean;
}

const hoverButton = `
    w-6 h-7 flex items-center justify-center rounded-full
    text-text-muted hover:text-primary hover:bg-tint transition-opacity duration-150
    opacity-0 group-hover:opacity-100 focus-visible:opacity-100
`;

export function MessageBubble({ onOpenMenu, onOpenReactions, onReact, menuOpen, highlighted, ...body }: MessageBubbleProps) {
    const { msg, isOwn } = body;
    const mentionsMe = !isOwn && !msg.deleted && !!msg.mentions?.some(m => m.id === body.currentUserId);
    const bubbleRef = useRef<HTMLDivElement>(null);
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const start = useRef<{ x: number; y: number } | null>(null);
    const fired = useRef(false);

    const cancel = () => {
        if (timer.current) clearTimeout(timer.current);
        timer.current = null;
        start.current = null;
    };
    useEffect(() => cancel, []);

    const open = () => {
        if (onOpenMenu && bubbleRef.current) onOpenMenu(msg, bubbleRef.current);
    };

    return (
        <div
            id={`chat-msg-${msg.id}`}
            className="flex flex-col gap-0.5 group relative w-full"
        >
            {/* Sender name */}
            <div className={`flex items-baseline gap-2 mb-1 text-xs text-text-muted px-2 ${isOwn ? 'flex-row-reverse' : 'flex-row'}`}>
                <span className="font-bold text-text-main hover:underline cursor-pointer">{msg.name}</span>
            </div>

            <div className={`flex items-center gap-1.5 relative ${isOwn ? 'flex-row-reverse' : 'flex-row'}`}>
                <div
                    ref={bubbleRef}
                    // Long press (touch and mouse) or right click opens the menu, as on iOS.
                    onPointerDown={e => {
                        if (!onOpenMenu || e.button !== 0) return;
                        fired.current = false;
                        start.current = { x: e.clientX, y: e.clientY };
                        timer.current = setTimeout(() => {
                            fired.current = true;
                            timer.current = null;
                            navigator.vibrate?.(10);
                            open();
                        }, LONG_PRESS_MS);
                    }}
                    onPointerMove={e => {
                        const s = start.current;
                        if (s && Math.hypot(e.clientX - s.x, e.clientY - s.y) > 8) cancel();
                    }}
                    onPointerUp={cancel}
                    onPointerLeave={cancel}
                    onPointerCancel={cancel}
                    onContextMenu={e => {
                        if (!onOpenMenu) return;
                        e.preventDefault();
                        cancel();
                        open();
                    }}
                    // A long press must not also follow a link or a quote.
                    onClickCapture={e => {
                        if (fired.current) {
                            e.preventDefault();
                            e.stopPropagation();
                            fired.current = false;
                        }
                    }}
                    className={`
                        relative max-w-[85%] select-none [-webkit-touch-callout:none] transition-all duration-200
                        ${bubbleClass(msg, isOwn)}
                        ${!msg.deleted && !isOwn ? 'hover:shadow-md' : ''}
                        ${menuOpen ? 'invisible' : ''}
                        ${highlighted ? 'animate-chat-flash' : ''}
                        ${mentionsMe ? 'ring-2 ring-primary/50' : ''}
                    `}
                >
                    <BubbleBody {...body} />
                </div>

                {/* With a mouse: next to the bubble, react or open the same menu. */}
                {onOpenMenu && (
                    <div className={`hidden [@media(hover:hover)]:flex shrink-0 ${isOwn ? 'flex-row-reverse' : ''}`}>
                        {onOpenReactions && (
                            <button type="button" onClick={() => bubbleRef.current && onOpenReactions(msg, bubbleRef.current)} aria-label="React" title="React" className={hoverButton}>
                                <Smile className="w-4 h-4" />
                            </button>
                        )}
                        <button type="button" onClick={open} aria-label="Message actions" title="More" className={hoverButton}>
                            <ChevronDown className="w-4 h-4" />
                        </button>
                    </div>
                )}
            </div>
            {!!msg.reactions?.length && <ReactionChips groups={msg.reactions} isOwn={isOwn} onReact={onReact && (emoji => onReact(msg.id, emoji))} />}
        </div>
    );
}

/** Polls grow too (voters shown): keep them in view like cards. */
function KeptInView({ children }: { children: React.ReactNode }) {
    const ref = useRef<HTMLDivElement>(null);
    useKeepInView(ref);
    return <div ref={ref}>{children}</div>;
}
