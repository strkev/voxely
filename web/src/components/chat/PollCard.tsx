import React, { useState } from 'react';
import { ChartColumn, Check } from '@/lib/icons';
import type { PollView } from './utils';

interface PollCardProps {
    question: string;
    poll: PollView;
    /** Inside an own (red) bubble. */
    own: boolean;
    /** New choice (empty: take the vote back). Missing: read only. */
    onVote?: (options: string[]) => void;
}

/**
 * A poll inside a message bubble, WhatsApp style: tap an option to vote, tap
 * it again to take the vote back; with "multiple answers" each option toggles.
 * Bars show each option's share of the voters.
 */
export function PollCard({ question, poll, own, onVote }: PollCardProps) {
    const [showVoters, setShowVoters] = useState(false);
    const max = Math.max(1, ...poll.options.map(o => o.voters.length));

    const choose = (id: string) => {
        if (!onVote) return;
        const picked = poll.mine.includes(id);
        if (poll.multi) onVote(picked ? poll.mine.filter(x => x !== id) : [...poll.mine, id]);
        else onVote(picked ? [] : [id]);
    };

    const muted = own ? 'text-white/75' : 'text-text-muted';

    return (
        <div className="min-w-[14rem] not-italic">
            <p className="font-semibold text-[15px] leading-snug break-words">{question}</p>
            <p className={`flex items-center gap-1 text-[11px] mt-1 mb-2.5 ${muted}`}>
                <ChartColumn className="w-3 h-3" />
                {poll.multi ? 'Poll · select one or more' : 'Poll · select one'}
            </p>

            <div className="space-y-2">
                {poll.options.map(o => {
                    const picked = poll.mine.includes(o.id);
                    const count = o.voters.length;
                    return (
                        <button
                            key={o.id}
                            type="button"
                            onClick={() => choose(o.id)}
                            disabled={!onVote}
                            aria-pressed={picked}
                            title={count ? o.voters.map(v => v.name).join(', ') : undefined}
                            className="w-full text-left group/opt disabled:cursor-default"
                        >
                            <span className="flex items-center gap-2.5">
                                <span
                                    className={`
                                        shrink-0 w-[18px] h-[18px] flex items-center justify-center border-2 transition-colors
                                        ${poll.multi ? 'rounded-md' : 'rounded-full'}
                                        ${picked
                                            ? own ? 'bg-white border-white text-bubble-own' : 'bg-primary border-primary text-white'
                                            : own ? 'border-white/70' : 'border-line group-hover/opt:border-primary'}
                                    `}
                                >
                                    {picked && <Check className="w-3 h-3" strokeWidth={3} />}
                                </span>
                                <span className="flex-1 min-w-0 break-words text-sm">{o.text}</span>
                                <span className={`shrink-0 text-xs tabular-nums ${muted}`}>{count}</span>
                            </span>
                            <span className={`block mt-1.5 ml-[28px] h-1.5 rounded-full overflow-hidden ${own ? 'bg-white/25' : 'bg-tint-strong'}`}>
                                <span
                                    className={`block h-full rounded-full transition-[width] duration-300 ${own ? 'bg-white' : 'bg-primary'}`}
                                    style={{ width: `${(count / max) * 100}%` }}
                                />
                            </span>
                        </button>
                    );
                })}
            </div>

            <div className={`flex items-center justify-between mt-3 text-xs ${muted}`}>
                <span>{poll.voters === 1 ? '1 vote' : `${poll.voters} votes`}</span>
                {poll.voters > 0 && (
                    <button type="button" onClick={() => setShowVoters(v => !v)} className={`font-semibold hover:underline ${own ? 'text-white' : 'text-primary'}`}>
                        {showVoters ? 'Hide votes' : 'View votes'}
                    </button>
                )}
            </div>

            {showVoters && (
                <div className={`mt-2 pt-2 space-y-1.5 border-t text-xs ${own ? 'border-white/25' : 'border-line-subtle'}`}>
                    {poll.options.filter(o => o.voters.length).map(o => (
                        <p key={o.id} className="break-words">
                            <span className="font-semibold">{o.text}:</span> <span className={muted}>{o.voters.map(v => v.name).join(', ')}</span>
                        </p>
                    ))}
                </div>
            )}
        </div>
    );
}
