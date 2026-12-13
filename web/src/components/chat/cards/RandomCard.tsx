import React, { useEffect, useState } from 'react';
import { Dices, ShieldAlert, Shuffle } from '@/lib/icons';
import { keptSeed, newSeed, randomOutcome, type CardResponses, type ChatCard, type RandomOutcome } from '@/lib/chat-message';
import { CardHeader, cardStyle, useCardActions, useName } from './context';

type RandomCardData = Extract<ChatCard, { kind: 'random' }>;

interface Props {
    id: string;
    title: string;
    senderId: string;
    card: RandomCardData;
    responses: CardResponses;
    own: boolean;
}

const ROLL_MS = 1400;
/** Results revealed this recently roll on screen; older ones just show. */
const FRESH_MS = 15_000;
// Draws that already rolled here (a re-render or scrolling must not roll again).
const rolled = new Set<string>();

function modeLabel(card: RandomCardData) {
    if (card.mode === 'coin') return 'Coin flip';
    if (card.mode === 'dice') return `Dice ${card.min}–${card.max}`;
    return `Who? · ${card.names!.length} names`;
}

/** A random value of the card's kind, for the rolling animation. */
function shuffleValue(card: RandomCardData) {
    if (card.mode === 'coin') return Math.random() < 0.5 ? 'Heads' : 'Tails';
    if (card.mode === 'dice') return String(card.min! + Math.floor(Math.random() * (card.max! - card.min! + 1)));
    return card.names![Math.floor(Math.random() * card.names!.length)];
}

/**
 * A fair draw (see randomOutcome): members mix in their own randomness, then
 * the sender rolls. Nobody, the sender included, can steer the result.
 */
export function RandomCard({ id, title, senderId, card, responses, own }: Props) {
    const { myId, respond } = useCardActions();
    const name = useName();
    const st = cardStyle(own);
    const [outcome, setOutcome] = useState<RandomOutcome | null>(null);
    const [shown, setShown] = useState<string | null>(null);
    const [rolling, setRolling] = useState(false);

    useEffect(() => {
        let alive = true;
        void randomOutcome(card, senderId, responses).then(o => { if (alive) setOutcome(o); });
        return () => { alive = false; };
    }, [card, senderId, responses]);

    // The result arrives: roll for a moment, then land on it. Keyed by the
    // value, so the server echoing the same result does not restart the roll.
    const doneValue = outcome?.state === 'done' ? outcome.value : null;
    const doneAt = outcome?.state === 'done' ? outcome.at : 0;
    useEffect(() => {
        if (doneValue === null) return;
        if (rolled.has(id) || Date.now() - doneAt > FRESH_MS) {
            rolled.add(id);
            setShown(doneValue);
            return;
        }
        rolled.add(id);
        setRolling(true);
        // Slows down like a slot machine: short steps first, longer at the end.
        let t: ReturnType<typeof setTimeout>;
        let elapsed = 0;
        let last = '';
        const step = () => {
            if (elapsed >= ROLL_MS) {
                setShown(doneValue);
                setRolling(false);
                return;
            }
            let next = shuffleValue(card);
            for (let i = 0; i < 5 && next === last; i++) next = shuffleValue(card);
            last = next;
            setShown(next);
            const delay = 55 + 220 * (elapsed / ROLL_MS) ** 2;
            elapsed += delay;
            t = setTimeout(step, delay);
        };
        step();
        return () => {
            clearTimeout(t);
            setRolling(false);
            setShown(doneValue);
        };
    }, [doneValue, doneAt, id, card]);

    const isSender = senderId === myId;
    const seed = isSender ? keptSeed(card.commit) : undefined;
    const joinedMe = typeof responses[myId]?.data.seed === 'string';
    const Icon = card.mode === 'pick' ? Shuffle : Dices;

    const roll = () => {
        if (!respond || !seed || outcome?.state !== 'open') return;
        const mixed = Object.fromEntries(outcome.joined.map(uid => [uid, responses[uid].data.seed]));
        respond(id, { reveal: seed, mixed });
    };

    return (
        <div className="min-w-[14rem] not-italic">
            <CardHeader icon={Icon} label={modeLabel(card)} title={title} own={own} />

            {outcome?.state === 'done' && shown !== null && (
                <div className="flex flex-col items-center py-2">
                    {card.mode === 'pick' ? (
                        // Fixed size, one line: the bubble keeps its size while names fly by.
                        <div className={`relative w-full h-12 overflow-hidden rounded-2xl ${own ? 'bg-white text-bubble-own' : 'bg-primary text-white'} ${rolling ? '' : 'animate-card-pop'}`}>
                            <span key={shown} className={`absolute inset-0 flex items-center justify-center px-4 text-lg font-bold truncate ${rolling ? 'animate-card-slide' : ''}`}>
                                <span className="truncate">{shown}</span>
                            </span>
                        </div>
                    ) : (
                        <div
                            className={`
                                flex items-center justify-center font-bold select-none
                                ${card.mode === 'coin' ? 'w-20 h-20 rounded-full text-base border-4' : 'h-16 px-3 rounded-2xl text-3xl tabular-nums'}
                                ${own ? 'bg-white text-bubble-own border-white/60' : 'bg-primary text-white border-primary/40'}
                                ${rolling ? (card.mode === 'coin' ? 'animate-card-flip' : 'animate-card-tumble') : 'animate-card-pop'}
                            `}
                            // Wide enough for the longest number, so the size never changes.
                            style={card.mode === 'dice' ? { minWidth: `${Math.max(String(card.min).length, String(card.max).length) + 2}ch` } : undefined}
                        >
                            {shown}
                        </div>
                    )}
                    {!rolling && !outcome.verified && (
                        <p className={`flex items-center gap-1 mt-2.5 text-[11px] text-center ${st.muted}`}>
                            <ShieldAlert className="w-3 h-3 shrink-0" /> Could not be verified: someone was left out or changed their luck
                        </p>
                    )}
                </div>
            )}

            {outcome?.state === 'invalid' && (
                <p className="flex items-center gap-1.5 text-xs font-semibold"><ShieldAlert className="w-3.5 h-3.5" /> {outcome.reason}</p>
            )}

            {outcome?.state === 'open' && (
                <>
                    <p className={`text-xs ${st.muted}`}>
                        {outcome.joined.length
                            ? `Mixed in: ${outcome.joined.map(name).join(', ')}`
                            : isSender ? 'Wait for others to mix in their luck, then roll.' : `Mix in your luck, then ${name(senderId)} rolls.`}
                    </p>
                    <div className="flex gap-2 mt-3">
                        {!isSender && (
                            <button
                                type="button"
                                disabled={!respond || joinedMe}
                                onClick={() => respond?.(id, { seed: newSeed() })}
                                className={`flex-1 rounded-xl px-3 py-2 text-xs font-semibold transition-colors disabled:cursor-default ${joinedMe ? st.chosen : st.soft}`}
                            >
                                {joinedMe ? 'You are in ✓' : 'Mix in my luck'}
                            </button>
                        )}
                        {isSender && (
                            seed ? (
                                <button type="button" disabled={!respond} onClick={roll} className={`flex-1 rounded-xl px-3 py-2 text-xs font-semibold ${st.chosen}`}>
                                    {card.mode === 'coin' ? 'Flip now' : card.mode === 'dice' ? 'Roll now' : 'Draw now'}
                                </button>
                            ) : (
                                <p className={`text-xs ${st.muted}`}>Rolling only works on the device that sent this.</p>
                            )
                        )}
                    </div>
                </>
            )}
        </div>
    );
}
