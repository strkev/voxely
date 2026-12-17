import React, { useRef } from 'react';
import { useKeepInView } from './keepInView';
import type { ChatMessage } from '@/components/room/RoomTopbar';
import { EventCard } from './EventCard';
import { ChecklistCard } from './ChecklistCard';
import { RandomCard } from './RandomCard';
import { CountdownCard } from './CountdownCard';
import { WhenCard } from './WhenCard';

/** The card of a message, by kind. */
export function ChatCardView({ msg, own }: { msg: ChatMessage; own: boolean }) {
    const ref = useRef<HTMLDivElement>(null);
    useKeepInView(ref);
    return <div ref={ref}>{msg.card && <CardByKind msg={msg} own={own} />}</div>;
}

function CardByKind({ msg, own }: { msg: ChatMessage; own: boolean }) {
    const { card, responses } = msg.card!;
    switch (card.kind) {
        case 'event':
            return <EventCard id={msg.id} title={msg.text} card={card} responses={responses} own={own} />;
        case 'checklist':
            return <ChecklistCard id={msg.id} title={msg.text} card={card} responses={responses} own={own} />;
        case 'random':
            return <RandomCard id={msg.id} title={msg.text} senderId={msg.userId} card={card} responses={responses} own={own} />;
        case 'countdown':
            return <CountdownCard id={msg.id} title={msg.text} card={card} own={own} />;
        case 'when':
            return <WhenCard id={msg.id} title={msg.text} senderId={msg.userId} card={card} responses={responses} own={own} />;
    }
}
