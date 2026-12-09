import React, { useEffect, useRef, useState } from 'react';
import type { ChatMessage } from '@/components/room/RoomTopbar';
import { REACTIONS } from '@/lib/reactions';
import { Smile } from '@/lib/icons';
import { parseLinks, formatTime } from './utils';

interface MessageBubbleProps {
    msg: ChatMessage;
    isOwn: boolean;
    currentUserId: string;
    onReact?: (messageId: string, index: number) => void;
}

function reactorLabel(names: string[]): string {
    if (names.length <= 3) return names.join(', ');
    return `${names.slice(0, 3).join(', ')} and ${names.length - 3} more`;
}

export function MessageBubble({ msg, isOwn, onReact }: MessageBubbleProps) {
    const [pickerOpen, setPickerOpen] = useState(false);
    const pickerRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!pickerOpen) return;
        const close = (e: MouseEvent) => {
            if (!pickerRef.current?.contains(e.target as Node)) setPickerOpen(false);
        };
        document.addEventListener('mousedown', close);
        return () => document.removeEventListener('mousedown', close);
    }, [pickerOpen]);

    const reactions = (msg.reactions ?? []).filter(r => r.names.length > 0).sort((a, b) => a.index - b.index);

    return (
        <div className="flex flex-col gap-0.5 group relative w-full">
            {/* Sender name + time */}
            <div className={`flex items-baseline gap-2 mb-1 text-xs text-text-muted px-2 ${isOwn ? 'flex-row-reverse' : 'flex-row'}`}>
                <span className="font-bold text-text-main hover:underline cursor-pointer">{msg.name}</span>
                <span className="text-xs opacity-70">{formatTime(msg.timestamp)}</span>
            </div>

            <div className={`flex items-center gap-1.5 relative ${isOwn ? 'flex-row-reverse' : 'flex-row'}`}>
                {/* Bubble */}
                <div
                    className={`
                        max-w-[85%] px-4 py-2.5 rounded-[22px] text-sm leading-snug break-words relative transition-all duration-200
                        ${isOwn
                            ? 'bg-primary text-white shadow-md shadow-primary/10'
                            : 'bg-surface border border-line-subtle text-text-main shadow-sm hover:shadow-md'
                        }
                    `}
                >
                    {parseLinks(msg.text)}
                </div>

                {/* React button: on hover with a mouse, always faintly visible on touch screens */}
                {onReact && (
                    <div ref={pickerRef} className="relative shrink-0">
                        <button
                            onClick={() => setPickerOpen(o => !o)}
                            aria-label="React to message"
                            aria-expanded={pickerOpen}
                            className={`w-7 h-7 rounded-full flex items-center justify-center text-text-muted hover:text-text-main hover:bg-tint transition-opacity focus-visible:opacity-100
                                ${pickerOpen ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 pointer-coarse:opacity-60'}`}
                        >
                            <Smile className="w-4 h-4" />
                        </button>
                        {pickerOpen && (
                            <div
                                role="menu"
                                aria-label="Reactions"
                                className={`absolute bottom-full mb-1 z-20 flex gap-0.5 p-1 rounded-full bg-raised border border-line shadow-lg animate-in ${isOwn ? 'left-0' : 'right-0'}`}
                            >
                                {REACTIONS.map((emoji, i) => (
                                    <button
                                        key={emoji}
                                        role="menuitem"
                                        aria-label={`React with ${emoji}`}
                                        onClick={() => { onReact(msg.id, i); setPickerOpen(false); }}
                                        className="w-8 h-8 rounded-full text-lg leading-none flex items-center justify-center hover:bg-tint hover:scale-110 transition-transform"
                                    >
                                        {emoji}
                                    </button>
                                ))}
                            </div>
                        )}
                    </div>
                )}
            </div>

            {/* Reaction chips */}
            {reactions.length > 0 && (
                <div className={`flex flex-wrap gap-1 mt-1 px-1 ${isOwn ? 'justify-end' : 'justify-start'}`}>
                    {reactions.map(r => (
                        <button
                            key={r.index}
                            onClick={() => onReact?.(msg.id, r.index)}
                            title={reactorLabel(r.names)}
                            aria-label={`${REACTIONS[r.index]} ${r.names.length}, ${reactorLabel(r.names)}${r.mine ? '. Click to remove yours' : ''}`}
                            aria-pressed={r.mine}
                            className={`h-6 px-2 rounded-full border text-xs flex items-center gap-1 transition-colors
                                ${r.mine
                                    ? 'bg-primary/10 border-primary/40 text-text-main'
                                    : 'bg-surface border-line-subtle text-text-muted hover:border-line'}`}
                        >
                            <span className="text-sm leading-none">{REACTIONS[r.index]}</span>
                            <span className="font-semibold">{r.names.length}</span>
                        </button>
                    ))}
                </div>
            )}
        </div>
    );
}
