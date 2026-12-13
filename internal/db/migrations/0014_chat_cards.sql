-- Chat cards: polls, events, checklists, random draws and countdowns. Each
-- is an encrypted message; what members do with it (a vote, an RSVP, ticked
-- items, a random seed) is one encrypted response per member, so the poll
-- votes table becomes the general responses table.
--
-- Reminders (events and countdowns) are the one thing the server must
-- understand: a member asks to be reminded of a message at a time. The
-- server learns that time, never the card's text.

ALTER TABLE chat_poll_votes RENAME TO chat_card_responses;
ALTER TABLE chat_card_responses RENAME COLUMN poll_id TO message_id;

CREATE TABLE chat_reminders (
    room_id    text        NOT NULL,
    message_id uuid        NOT NULL,
    user_id    uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    kind       text        NOT NULL CHECK (kind IN ('event', 'countdown')),
    at         timestamptz NOT NULL,
    sent_at    timestamptz,
    PRIMARY KEY (room_id, message_id, user_id),
    FOREIGN KEY (room_id, message_id) REFERENCES chat_messages (room_id, id) ON DELETE CASCADE
);
CREATE INDEX chat_reminders_due_idx ON chat_reminders (at) WHERE sent_at IS NULL;
