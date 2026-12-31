-- 1:1 chats between friends, and "zero knowledge" chats.
--
-- A 1:1 chat is a room of kind "direct" with two members. It uses the same
-- end-to-end encrypted chat as groups (0008), but nobody can enter it as a
-- voice room. When the friendship ends it is closed; it is deleted 30 days
-- later unless the two become friends again.

ALTER TABLE rooms DROP CONSTRAINT rooms_kind;
ALTER TABLE rooms ADD CONSTRAINT rooms_kind CHECK (kind IN ('room', 'call', 'group', 'direct'));

CREATE TABLE direct_chats (
    room_id   text        PRIMARY KEY REFERENCES rooms (id) ON DELETE CASCADE,
    user_a    uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    user_b    uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    closed_at timestamptz,             -- no longer friends since
    UNIQUE (user_a, user_b),           -- one chat per pair, whoever opens it
    CONSTRAINT direct_chats_order CHECK (user_a < user_b)
);
CREATE INDEX direct_chats_b_idx ON direct_chats (user_b);

-- Zero knowledge (1:1 chats and groups): the history lives on the members'
-- devices. The server only holds a message, still end-to-end encrypted, until
-- every member's browser has stored it, then deletes the row.
ALTER TABLE rooms ADD COLUMN zero_knowledge boolean NOT NULL DEFAULT false;
-- Counts how often it was switched on. That turns earlier messages into held
-- ones, so what a browser said it has stored before no longer counts.
ALTER TABLE rooms ADD COLUMN held_round int NOT NULL DEFAULT 0;

-- held: goes once everyone has it. Set for messages sent in a zero knowledge
-- chat and for all earlier ones when it is switched on; switching it off does
-- not turn a held message into a kept one.
-- silent: not a new message to read (an encrypted change to a message that
-- only the devices have, or the notice that zero knowledge was switched): no
-- badge, no push, and always held.
ALTER TABLE chat_messages ADD COLUMN held   boolean NOT NULL DEFAULT false;
ALTER TABLE chat_messages ADD COLUMN silent boolean NOT NULL DEFAULT false;
CREATE INDEX chat_messages_held_idx ON chat_messages (room_id, seq) WHERE held;

-- Up to which held message a member's browser has stored the chat (this round).
ALTER TABLE room_members ADD COLUMN stored_seq bigint NOT NULL DEFAULT 0;
