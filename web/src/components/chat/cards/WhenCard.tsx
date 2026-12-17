import React, { useState } from 'react';
import { CalendarDays, CalendarSearch, Check, MapPin } from '@/lib/icons';
import { whenAnswers, type CardResponses, type ChatCard } from '@/lib/chat-message';
import { CardHeader, cardStyle, formatWhen, useCardActions, useName, useNow } from './context';

interface Props {
    id: string;
    title: string;
    senderId: string;
    card: Extract<ChatCard, { kind: 'when' }>;
    responses: CardResponses;
    own: boolean;
}

/**
 * Finding a date: everyone ticks the ones that work for them, then whoever
 * asked turns one into an event: who ticked that date is going there already.
 */
export function WhenCard({ id, title, senderId, card, responses, own }: Props) {
    const { myId, respond, createEvent } = useCardActions();
    const name = useName();
    const now = useNow(60_000);
    const st = cardStyle(own);
    const [choosing, setChoosing] = useState(false);
    const [busy, setBusy] = useState(false);

    const { can, none, answered, picked } = whenAnswers(card, senderId, responses);
    const mine = card.options.filter(o => can[o.id].includes(myId)).map(o => o.id);
    const most = Math.max(0, ...card.options.filter(o => o.at > now).map(o => can[o.id].length));
    const open = !picked && card.options.some(o => o.at > now);
    const canChoose = senderId === myId && open && !!respond && !!createEvent;

    const toggle = (oid: string) => {
        const next = mine.includes(oid) ? mine.filter(x => x !== oid) : [...mine, oid];
        respond?.(id, next.length ? { can: next } : null);
    };

    const makeEvent = async (o: { id: string; at: number }) => {
        if (busy) return;
        setBusy(true);
        try {
            // Only close the card once the event is really in the chat.
            if (await createEvent?.(title, o.at, card.place, can[o.id])) respond?.(id, { can: mine, picked: o.id });
        } finally {
            setBusy(false);
            setChoosing(false);
        }
    };

    return (
        <div className="min-w-[14rem] not-italic">
            <CardHeader
                icon={CalendarSearch}
                label={picked ? 'Find a date · decided' : choosing ? 'Choose the date for the event' : 'Find a date · tick all that work for you'}
                title={title}
                own={own}
            />
            {card.place && (
                <p className="flex items-center gap-1 -mt-1 mb-2.5 text-xs break-words">
                    <MapPin className="w-3 h-3 shrink-0" /> {card.place}
                </p>
            )}

            <div className="space-y-1.5">
                {card.options.map(o => {
                    const who = can[o.id];
                    const ticked = mine.includes(o.id);
                    const past = o.at <= now;
                    const best = open && !past && most > 1 && who.length === most;
                    const chosen = picked === o.id;
                    return (
                        <button
                            key={o.id}
                            type="button"
                            onClick={() => (choosing ? void makeEvent(o) : toggle(o.id))}
                            disabled={!respond || !open || past || busy}
                            aria-pressed={choosing ? undefined : ticked}
                            aria-label={choosing ? `Make it an event: ${formatWhen(o.at)}` : undefined}
                            className={`w-full flex items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors disabled:cursor-default ${chosen ? st.chosen : st.soft} ${(picked && !chosen) || (past && !chosen) ? 'opacity-50' : ''}`}
                        >
                            {choosing || chosen ? (
                                <CalendarDays className="w-[18px] h-[18px] shrink-0" />
                            ) : (
                                <span
                                    className={`shrink-0 w-[18px] h-[18px] flex items-center justify-center rounded-md border-2 ${ticked
                                        ? own ? 'bg-white border-white text-bubble-own' : 'bg-primary border-primary text-white'
                                        : own ? 'border-white/70' : 'border-line'}`}
                                >
                                    {ticked && <Check className="w-3 h-3" strokeWidth={3} />}
                                </span>
                            )}
                            <span className="flex-1 min-w-0">
                                <span className="block text-sm font-medium">{formatWhen(o.at)}</span>
                                {who.length > 0 && <span className="block text-[11px] opacity-80 break-words">{who.map(name).join(', ')}</span>}
                            </span>
                            <span className="shrink-0 flex flex-col items-end text-xs font-semibold tabular-nums">
                                {who.length}
                                {best && <span className="text-[10px] font-semibold opacity-80">Best</span>}
                            </span>
                        </button>
                    );
                })}
            </div>

            {none.length > 0 && (
                <p className={`mt-2 text-xs break-words ${st.muted}`}><span className="font-semibold">No date works:</span> {none.map(name).join(', ')}</p>
            )}

            <div className={`flex items-center justify-between gap-3 mt-3 text-xs ${st.muted}`}>
                <span>{picked ? 'The event is in the chat.' : !open ? 'All dates are over.' : answered === 1 ? '1 answer' : `${answered} answers`}</span>
                {open && respond && !choosing && (
                    <button
                        type="button"
                        onClick={() => respond(id, none.includes(myId) ? null : { can: [] })}
                        aria-pressed={none.includes(myId)}
                        className={`font-semibold hover:underline ${st.accent}`}
                    >
                        {none.includes(myId) ? 'Undo' : 'None of these'}
                    </button>
                )}
            </div>

            {canChoose && (
                <div className={`mt-2.5 pt-2.5 border-t ${st.line}`}>
                    <button
                        type="button"
                        onClick={() => setChoosing(c => !c)}
                        disabled={busy}
                        className={`w-full flex items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold ${choosing ? st.soft : st.chosen}`}
                    >
                        {choosing ? (busy ? 'Creating event…' : 'Cancel') : <><CalendarDays className="w-3.5 h-3.5" /> Make it an event</>}
                    </button>
                </div>
            )}
        </div>
    );
}
