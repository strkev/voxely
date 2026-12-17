import React, { useEffect, useRef } from 'react';
import { ChevronDown, ChevronUp, Loader2, Search, X } from '@/lib/icons';
import type { ChatMessage } from '@/components/room/RoomTopbar';

/** What a search looks at in a message: its text, poll options, card items, file name. */
export function searchableText(m: ChatMessage): string {
    if (m.deleted || m.undecryptable) return '';
    if (m.fileTransfer) return String(m.fileTransfer.fileName ?? '');
    const parts = [m.text];
    if (m.poll) parts.push(...m.poll.options.map(o => o.text));
    const card = m.card?.card;
    if (card?.kind === 'checklist') parts.push(...card.items.map(i => i.text));
    if ((card?.kind === 'event' || card?.kind === 'when') && card.place) parts.push(card.place);
    return parts.join('\n');
}

interface ChatSearchBarProps {
    query: string;
    onQuery: (q: string) => void;
    /** Position of the shown hit (1 = newest) and how many are loaded. */
    position: number;
    count: number;
    /** Older messages exist that are not loaded yet (count may grow). */
    more: boolean;
    status: 'idle' | 'searching' | 'none-older';
    onOlder: () => void;
    onNewer: () => void;
    onClose: () => void;
}

/** The search row under the chat header. Enter: older hit, Shift+Enter: newer. */
export function ChatSearchBar({ query, onQuery, position, count, more, status, onOlder, onNewer, onClose }: ChatSearchBarProps) {
    const input = useRef<HTMLInputElement>(null);
    useEffect(() => input.current?.focus(), []);
    const active = query.trim().length >= 2;

    return (
        <div className="shrink-0 border-b border-line-subtle bg-surface px-3 py-2">
            <div className="flex items-center gap-2">
                <div className="flex-1 min-w-0 flex items-center gap-2 px-3 h-9 rounded-xl bg-tint">
                    <Search className="w-4 h-4 text-text-muted shrink-0" />
                    <input
                        ref={input}
                        value={query}
                        onChange={e => onQuery(e.currentTarget.value.slice(0, 100))}
                        onKeyDown={e => {
                            if (e.key === 'Escape') {
                                e.preventDefault();
                                e.stopPropagation(); // the dashboard chat would close
                                onClose();
                            } else if (e.key === 'Enter') {
                                e.preventDefault();
                                if (e.shiftKey) onNewer();
                                else onOlder();
                            }
                        }}
                        placeholder="Search in chat"
                        aria-label="Search in chat"
                        className="flex-1 min-w-0 bg-transparent text-sm text-text-main outline-none placeholder:text-text-muted"
                    />
                    {active && (
                        <span className="text-xs text-text-muted tabular-nums shrink-0" aria-live="polite">
                            {status === 'searching' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : count ? `${position} of ${count}${more ? '+' : ''}` : 'No results'}
                        </span>
                    )}
                </div>
                <button
                    type="button"
                    onClick={onOlder}
                    disabled={!active || status === 'searching' || (position >= count && !more)}
                    aria-label="Older result"
                    title="Older result (Enter)"
                    className="w-8 h-8 rounded-lg flex items-center justify-center text-text-muted hover:bg-tint hover:text-text-main disabled:opacity-40 disabled:hover:bg-transparent"
                >
                    <ChevronUp className="w-4 h-4" />
                </button>
                <button
                    type="button"
                    onClick={onNewer}
                    disabled={!active || position <= 1}
                    aria-label="Newer result"
                    title="Newer result (Shift+Enter)"
                    className="w-8 h-8 rounded-lg flex items-center justify-center text-text-muted hover:bg-tint hover:text-text-main disabled:opacity-40 disabled:hover:bg-transparent"
                >
                    <ChevronDown className="w-4 h-4" />
                </button>
                <button
                    type="button"
                    onClick={onClose}
                    aria-label="Close search"
                    className="w-8 h-8 rounded-lg flex items-center justify-center text-text-muted hover:bg-tint hover:text-text-main"
                >
                    <X className="w-4 h-4" />
                </button>
            </div>
            {active && status === 'none-older' && (
                <p className="text-[11px] text-text-muted mt-1.5 px-1">No older messages match.</p>
            )}
            {active && !count && more && status === 'idle' && (
                <p className="text-[11px] text-text-muted mt-1.5 px-1">
                    Nothing in the loaded messages. <button type="button" onClick={onOlder} className="font-semibold text-primary hover:underline">Search older messages</button>
                </p>
            )}
        </div>
    );
}
