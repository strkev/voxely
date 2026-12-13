import React from 'react';
import type { ChatMessage } from '@/components/room/RoomTopbar';
import { EventCard } from './EventCard';
import { ChecklistCard } from './ChecklistCard';
import { RandomCard } from './RandomCard';
import { CountdownCard } from './CountdownCard';

/** The card of a message, by kind. */
export function ChatCardView({ msg, own }: { msg: ChatMessage; own: boolean }) {
    const view = msg.card;
    if (!view) return null;
    const { card, responses } = view;
    switch (card.kind) {
        case 'event':
            return <EventCard id={msg.id} title={msg.text} card={card} responses={responses} own={own} />;
        case 'checklist':
            return <ChecklistCard id={msg.id} title={msg.text} card={card} responses={responses} own={own} />;
        case 'random':
            return <RandomCard id={msg.id} title={msg.text} senderId={msg.userId} card={card} responses={responses} own={own} />;
        case 'countdown':
            return <CountdownCard id={msg.id} title={msg.text} card={card} own={own} />;
    }
}
