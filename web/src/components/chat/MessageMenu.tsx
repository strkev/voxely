import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ChatMessage } from '@/components/room/RoomTopbar';
import { Copy, Pencil, Pin, PinOff, Reply, Trash2 } from '@/lib/icons';
import type { LucideIcon } from '@/lib/icons';
import { BubbleBody, bubbleClass } from './MessageBubble';
import { ReactionBar } from './Reactions';

const MARGIN = 12;
const GAP = 8;
const MENU_WIDTH = 240;

export interface MessageMenuActions {
    onReply?: () => void;
    onCopy?: () => void;
    onEdit?: () => void;
    /** Pin or unpin (by the `pinned` flag). */
    onPin?: () => void;
    onDelete?: () => void;
    /** Reacts with an emoji (null: takes it back). */
    onReact?: (emoji: string | null) => void;
}

interface MessageMenuProps extends MessageMenuActions {
    msg: ChatMessage;
    isOwn: boolean;
    currentUserId: string;
    quoted?: ChatMessage;
    pinned: boolean;
    /** Where the bubble is on screen. */
    anchor: DOMRect;
    /** The bubble in the chat: measured again when the window or panel changes size. */
    source?: HTMLElement;
    /** The chat panel, which the blur covers. */
    container: HTMLElement;
    onClose: () => void;
}

interface Item {
    label: string;
    icon?: LucideIcon;
    run: () => void;
    danger?: boolean;
}

/**
 * The actions of one message, as on iOS: the chat behind is blurred, the
 * message stays where it was, with the emojis above it and the menu below
 * (moved up or down when there is no room). Closes on a tap outside, on Escape, and after an action.
 */
export function MessageMenu({
    msg,
    isOwn,
    currentUserId,
    quoted,
    pinned,
    anchor: initialAnchor,
    source,
    container,
    onClose,
    onReply,
    onCopy,
    onEdit,
    onPin,
    onDelete,
    onReact,
}: MessageMenuProps) {
    const [confirmDelete, setConfirmDelete] = useState(false);
    const [shown, setShown] = useState(false);
    const bubbleRef = useRef<HTMLDivElement>(null);
    const menuRef = useRef<HTMLDivElement>(null);
    const barRef = useRef<HTMLDivElement>(null);
    /** All emojis to choose from, in place of the actions. */
    const [more, setMore] = useState(false);
    const [layout, setLayout] = useState<{ barTop: number; barLeft: number; bubbleTop: number; menuTop: number; maxBubble?: number } | null>(null);

    // Window or panel resized: the chat reflows, so keep the message in view
    // and measure it again (the copy and menu then follow it).
    const [anchor, setAnchor] = useState(initialAnchor);
    const [, setSize] = useState(0);
    useEffect(() => {
        let raf = 0;
        const remeasure = () => {
            cancelAnimationFrame(raf);
            raf = requestAnimationFrame(() => {
                if (source?.isConnected) {
                    source.scrollIntoView({ block: 'nearest' });
                    setAnchor(source.getBoundingClientRect());
                }
                setSize(n => n + 1);
            });
        };
        const ro = new ResizeObserver(remeasure);
        ro.observe(container);
        window.addEventListener('resize', remeasure);
        return () => {
            cancelAnimationFrame(raf);
            ro.disconnect();
            window.removeEventListener('resize', remeasure);
        };
    }, [container, source]);

    const box = container.getBoundingClientRect();
    // Never wider than the panel, never past its edges.
    const width = Math.min(anchor.width, box.width - 2 * MARGIN);
    const left = Math.max(MARGIN, Math.min(anchor.left - box.left, box.width - width - MARGIN));
    const right = Math.max(MARGIN, box.width - left - width);

    // Place bubble and menu inside the panel, measured once they exist.
    useLayoutEffect(() => {
        const bubbleH = bubbleRef.current?.offsetHeight ?? anchor.height;
        const menuH = menuRef.current ? menuRef.current.offsetHeight + GAP : 0;
        const barW = barRef.current?.offsetWidth ?? 0;
        const barH = barRef.current ? barRef.current.offsetHeight + GAP : 0;
        const first = MARGIN + barH;
        let bubbleTop = Math.max(first, anchor.top - box.top);
        let maxBubble: number | undefined;
        const overflow = bubbleTop + bubbleH + menuH - (box.height - MARGIN);
        if (overflow > 0) bubbleTop -= overflow;
        if (bubbleTop < first) {
            bubbleTop = first;
            const room = box.height - first - MARGIN - menuH;
            if (bubbleH > room) maxBubble = Math.max(room, 48);
        }
        const menuTop = bubbleTop + Math.min(bubbleH, maxBubble ?? bubbleH) + GAP;
        const barLeft = Math.max(MARGIN, Math.min(isOwn ? left + width - barW : left, box.width - barW - MARGIN));
        setLayout({ barTop: bubbleTop - barH, barLeft, bubbleTop, menuTop, maxBubble });
    }, [confirmDelete, more, anchor, box.width, box.height]); // eslint-disable-line react-hooks/exhaustive-deps

    useEffect(() => {
        // Take the focus from the chat box, so typing or Enter don't go there.
        menuRef.current?.querySelector('button')?.focus({ preventScroll: true });
        const raf = requestAnimationFrame(() => setShown(true));
        // Capture: Escape closes only the menu, not the chat panel behind it.
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== 'Escape') return;
            e.preventDefault();
            e.stopImmediatePropagation();
            onClose();
        };
        window.addEventListener('keydown', onKey, true);
        return () => {
            cancelAnimationFrame(raf);
            window.removeEventListener('keydown', onKey, true);
        };
    }, [onClose]);

    const act = (fn?: () => void) => () => {
        fn?.();
        onClose();
    };

    const groups: Item[][] = confirmDelete
        ? [
              [{ label: 'Delete for everyone', icon: Trash2, run: act(onDelete), danger: true }],
              [{ label: 'Cancel', run: () => setConfirmDelete(false) }],
          ]
        : [
              onReply ? [{ label: 'Reply', icon: Reply, run: act(onReply) }] : [],
              [
                  ...(onCopy ? [{ label: 'Copy', icon: Copy, run: act(onCopy) }] : []),
                  ...(onEdit ? [{ label: 'Edit', icon: Pencil, run: act(onEdit) }] : []),
                  ...(onPin ? [{ label: pinned ? 'Unpin' : 'Pin', icon: pinned ? PinOff : Pin, run: act(onPin) }] : []),
              ],
              onDelete ? [{ label: 'Delete', icon: Trash2, run: () => setConfirmDelete(true), danger: true }] : [],
          ].filter(g => g.length > 0);

    // Own messages sit on the right: the menu lines up with their right edge.
    const menuSide = isOwn
        ? { right: Math.max(MARGIN, Math.min(right, box.width - MENU_WIDTH - MARGIN)) }
        : { left: Math.max(MARGIN, Math.min(left, box.width - MENU_WIDTH - MARGIN)) };

    return (
        <div className="absolute inset-0 z-30" role="dialog" aria-label="Message actions">
            {/* Blurred chat */}
            <div
                onClick={onClose}
                className={`absolute inset-0 bg-black/30 backdrop-blur-md transition-opacity duration-200 ${shown ? 'opacity-100' : 'opacity-0'}`}
            />

            {onReact && !confirmDelete && (
                <div
                    ref={barRef}
                    className={`absolute z-10 transition-opacity duration-200 ${shown && layout ? 'opacity-100' : 'opacity-0'}`}
                    style={{ top: layout?.barTop ?? 0, left: layout?.barLeft ?? MARGIN }}
                >
                    <ReactionBar mine={msg.reactions?.find(r => r.mine)?.emoji} onPick={emoji => act(() => onReact(emoji))()} more={more} onMore={() => setMore(true)} />
                </div>
            )}

            {/* The message, lifted above the blur */}
            <div
                ref={bubbleRef}
                className={`absolute ${bubbleClass(msg, isOwn)} overflow-hidden transition-transform duration-200 ${shown ? 'scale-[1.02]' : 'scale-100'}`}
                style={{
                    top: layout?.bubbleTop ?? anchor.top - box.top,
                    left,
                    width,
                    maxHeight: layout?.maxBubble,
                    transformOrigin: isOwn ? 'right center' : 'left center',
                    visibility: layout ? 'visible' : 'hidden',
                }}
            >
                <BubbleBody msg={msg} isOwn={isOwn} currentUserId={currentUserId} quoted={quoted} pinned={pinned} />
            </div>

            {/* Actions */}
            {!more && <div
                ref={menuRef}
                className={`
                    absolute rounded-2xl overflow-hidden bg-surface/95 backdrop-blur-xl border border-line-subtle shadow-2xl
                    transition-all duration-200 ${shown && layout ? 'opacity-100 scale-100' : 'opacity-0 scale-95'}
                `}
                style={{
                    top: layout?.menuTop ?? anchor.bottom - box.top + GAP,
                    width: MENU_WIDTH,
                    ...menuSide,
                    transformOrigin: isOwn ? 'top right' : 'top left',
                }}
            >
                {confirmDelete && (
                    <p className="px-4 pt-3 pb-2 text-xs text-text-muted text-center">This message will be deleted for everyone in the chat.</p>
                )}
                {groups.map((group, gi) => (
                    <div key={gi} className={gi > 0 ? 'border-t-[6px] border-tint-strong' : ''}>
                        {group.map((item, ii) => {
                            const Icon = item.icon;
                            return (
                                <button
                                    key={item.label}
                                    type="button"
                                    onClick={item.run}
                                    className={`
                                        w-full flex items-center justify-between gap-3 px-4 py-3 text-sm text-left
                                        hover:bg-tint focus-visible:bg-tint outline-none transition-colors
                                        ${ii > 0 ? 'border-t border-line-subtle' : ''}
                                        ${item.danger ? 'text-danger font-medium' : 'text-text-main'}
                                    `}
                                >
                                    {item.label}
                                    {Icon && <Icon className="w-4 h-4 shrink-0" />}
                                </button>
                            );
                        })}
                    </div>
                ))}
                {!confirmDelete && !!msg.receipt?.readBy.length && (
                    <p className="px-4 py-2.5 border-t-[6px] border-tint-strong text-xs text-text-muted">Read by {msg.receipt.readBy.join(', ')}</p>
                )}
            </div>}
        </div>
    );
}
