import React from 'react';
import type { ChatMessage } from '@/components/room/RoomTopbar';
import { parseLinks, formatTime } from './utils';

interface MessageBubbleProps {
    msg: ChatMessage;
    isOwn: boolean;
    currentUserId: string;
}

export function MessageBubble({ msg, isOwn }: MessageBubbleProps) {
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
                        ${msg.undecryptable ? 'italic opacity-70' : ''}
                        ${isOwn
                            ? 'bg-primary text-white shadow-md shadow-primary/10'
                            : 'bg-surface border border-line-subtle text-text-main shadow-sm hover:shadow-md'
                        }
                    `}
                >
                    {parseLinks(msg.text)}
                </div>
            </div>
        </div>
    );
}
