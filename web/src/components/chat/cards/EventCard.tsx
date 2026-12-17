import React from 'react';
import { Bell, BellOff, CalendarDays, LogIn, MapPin } from '@/lib/icons';
import type { CardResponses, ChatCard } from '@/lib/chat-message';
import { EVENT_REMINDER_LEAD } from '@/hooks/useGroupChat';
import { CardHeader, cardStyle, formatWhen, relative, useCardActions, useName, useNow } from './context';

type Rsvp = 'yes' | 'maybe' | 'no';
const RSVPS: { id: Rsvp; label: string }[] = [
    { id: 'yes', label: 'Going' },
    { id: 'maybe', label: 'Maybe' },
    { id: 'no', label: "Can't" },
];
/** The room can be joined from this long before the start … */
const JOIN_BEFORE = 30 * 60 * 1000;
/** … until this long after it. */
const JOIN_AFTER = 4 * 60 * 60 * 1000;

interface Props {
    id: string;
    title: string;
    card: Extract<ChatCard, { kind: 'event' }>;
    responses: CardResponses;
    own: boolean;
}

/**
 * A date with RSVPs. Going or maybe sets a reminder 10 minutes before (group
 * chat), around the start the card offers to join the group's room.
 */
export function EventCard({ id, title, card, responses, own }: Props) {
    const { myId, respond, remind, reminders, onJoinRoom } = useCardActions();
    const name = useName();
    const now = useNow(30_000);
    const st = cardStyle(own);

    const answers: Record<Rsvp, string[]> = { yes: [], maybe: [], no: [] };
    for (const [uid, r] of Object.entries(responses)) {
        const v = r.data.rsvp;
        if (v === 'yes' || v === 'maybe' || v === 'no') answers[v].push(uid);
    }
    // From the date search, until they answer here themselves.
    const preset = card.going ?? [];
    for (const uid of preset) if (!responses[uid]) answers.yes.push(uid);
    const mine = (Object.keys(answers) as Rsvp[]).find(k => answers[k].includes(myId));
    const upcoming = card.at > now;
    const reminder = reminders?.[id];
    const reminderAt = new Date(Math.max(now + 5000, card.at - EVENT_REMINDER_LEAD));

    const answer = (v: Rsvp) => {
        if (!respond) return;
        const next = mine === v ? null : v;
        // Taking back a preset answer must be said, or it would count again.
        respond(id, next || preset.includes(myId) ? { rsvp: next } : null);
        if (!remind || !upcoming) return;
        if ((next === 'yes' || next === 'maybe') && !reminder) remind(id, 'event', reminderAt);
        if ((next === 'no' || next === null) && reminder && !reminder.sent) remind(id, 'event', null);
    };

    const canJoin = onJoinRoom && now > card.at - JOIN_BEFORE && now < card.at + JOIN_AFTER;

    return (
        <div className="min-w-[14rem] not-italic">
            <CardHeader icon={CalendarDays} label="Event" title={title} own={own} />
            <p className="text-sm font-medium">{formatWhen(card.at)}</p>
            <p className={`text-xs ${st.muted}`}>{now < card.at ? `Starts ${relative(card.at, now)}` : now < card.at + JOIN_AFTER ? `Started ${relative(card.at, now)}` : 'Over'}</p>
            {card.place && (
                <p className="flex items-center gap-1 mt-1 text-xs break-words">
                    <MapPin className="w-3 h-3 shrink-0" /> {card.place}
                </p>
            )}

            <div className="grid grid-cols-3 gap-1.5 mt-3">
                {RSVPS.map(r => (
                    <button
                        key={r.id}
                        type="button"
                        disabled={!respond}
                        onClick={() => answer(r.id)}
                        aria-pressed={mine === r.id}
                        className={`rounded-xl px-2 py-1.5 text-xs font-semibold transition-colors disabled:cursor-default ${mine === r.id ? st.chosen : st.soft}`}
                    >
                        {r.label}
                        <span className="block text-[11px] font-normal opacity-80 tabular-nums">{answers[r.id].length}</span>
                    </button>
                ))}
            </div>

            {(answers.yes.length > 0 || answers.maybe.length > 0) && (
                <div className={`mt-2 space-y-0.5 text-xs break-words ${st.muted}`}>
                    {answers.yes.length > 0 && <p><span className="font-semibold">Going:</span> {answers.yes.map(name).join(', ')}</p>}
                    {answers.maybe.length > 0 && <p><span className="font-semibold">Maybe:</span> {answers.maybe.map(name).join(', ')}</p>}
                </div>
            )}

            {(canJoin || (remind && upcoming)) && (
                <div className={`flex items-center gap-2 mt-3 pt-2.5 border-t ${st.line}`}>
                    {canJoin && (
                        <button type="button" onClick={onJoinRoom} className={`flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold ${st.chosen}`}>
                            <LogIn className="w-3.5 h-3.5" /> Join room
                        </button>
                    )}
                    {remind && upcoming && (
                        <button
                            type="button"
                            onClick={() => remind(id, 'event', reminder && !reminder.sent ? null : reminderAt)}
                            className={`ml-auto flex items-center gap-1.5 text-xs font-semibold hover:underline ${st.accent}`}
                            title={reminder && !reminder.sent ? 'You get a reminder 10 minutes before. Click to turn it off.' : 'Get a reminder 10 minutes before'}
                        >
                            {reminder && !reminder.sent ? <><Bell className="w-3.5 h-3.5" /> Reminder on</> : <><BellOff className="w-3.5 h-3.5" /> Remind me</>}
                        </button>
                    )}
                </div>
            )}
        </div>
    );
}
