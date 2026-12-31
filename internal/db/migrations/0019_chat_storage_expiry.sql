-- Storage limit per chat, disappearing messages, emoji reactions, read
-- receipts and "do not disturb".

-- ── Size of a chat ───────────────────────────────────────────────────────────
-- What its messages and responses take up here, kept by the triggers below so
-- that nobody has to add up a long history for every new message. Counted are
-- the ciphertexts plus a flat 200 bytes per row for everything around them.
ALTER TABLE rooms ADD COLUMN chat_bytes bigint NOT NULL DEFAULT 0;

CREATE FUNCTION chat_row_bytes(ciphertext bytea) RETURNS bigint LANGUAGE sql IMMUTABLE AS
    $$ SELECT (COALESCE(octet_length(ciphertext), 0) + 200)::bigint $$;

-- Whoever changes these tables locks the room's row first: the triggers
-- update it, and two transactions must not wait for each other.
CREATE FUNCTION chat_bytes_added() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    UPDATE rooms r SET chat_bytes = r.chat_bytes + d.bytes
    FROM (SELECT room_id, sum(chat_row_bytes(ciphertext)) AS bytes FROM added GROUP BY room_id) d
    WHERE r.id = d.room_id;
    RETURN NULL;
END $$;

CREATE FUNCTION chat_bytes_gone() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    UPDATE rooms r SET chat_bytes = GREATEST(r.chat_bytes - d.bytes, 0)
    FROM (SELECT room_id, sum(chat_row_bytes(ciphertext)) AS bytes FROM gone GROUP BY room_id) d
    WHERE r.id = d.room_id;
    RETURN NULL;
END $$;

CREATE FUNCTION chat_bytes_changed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    UPDATE rooms r SET chat_bytes = GREATEST(r.chat_bytes + d.bytes, 0)
    FROM (SELECT room_id, sum(bytes) AS bytes FROM (
              SELECT room_id, chat_row_bytes(ciphertext) AS bytes FROM added
              UNION ALL SELECT room_id, -chat_row_bytes(ciphertext) FROM gone) x
          GROUP BY room_id) d
    WHERE r.id = d.room_id AND d.bytes <> 0;
    RETURN NULL;
END $$;

CREATE TRIGGER chat_messages_added AFTER INSERT ON chat_messages
    REFERENCING NEW TABLE AS added FOR EACH STATEMENT EXECUTE FUNCTION chat_bytes_added();
CREATE TRIGGER chat_messages_gone AFTER DELETE ON chat_messages
    REFERENCING OLD TABLE AS gone FOR EACH STATEMENT EXECUTE FUNCTION chat_bytes_gone();
CREATE TRIGGER chat_messages_changed AFTER UPDATE ON chat_messages
    REFERENCING OLD TABLE AS gone NEW TABLE AS added FOR EACH STATEMENT EXECUTE FUNCTION chat_bytes_changed();
CREATE TRIGGER chat_card_responses_added AFTER INSERT ON chat_card_responses
    REFERENCING NEW TABLE AS added FOR EACH STATEMENT EXECUTE FUNCTION chat_bytes_added();
CREATE TRIGGER chat_card_responses_gone AFTER DELETE ON chat_card_responses
    REFERENCING OLD TABLE AS gone FOR EACH STATEMENT EXECUTE FUNCTION chat_bytes_gone();
CREATE TRIGGER chat_card_responses_changed AFTER UPDATE ON chat_card_responses
    REFERENCING OLD TABLE AS gone NEW TABLE AS added FOR EACH STATEMENT EXECUTE FUNCTION chat_bytes_changed();

UPDATE rooms r SET chat_bytes = d.bytes FROM (
    SELECT room_id, sum(bytes) AS bytes FROM (
        SELECT room_id, chat_row_bytes(ciphertext) AS bytes FROM chat_messages
        UNION ALL SELECT room_id, chat_row_bytes(ciphertext) FROM chat_card_responses) x
    GROUP BY room_id) d
WHERE r.id = d.room_id;

-- ── Disappearing messages ────────────────────────────────────────────────────
-- Seconds after which new messages are deleted, here and on the members'
-- devices; NULL: they stay. A message keeps the time it was sent with.
ALTER TABLE rooms ADD COLUMN expire_after int;
ALTER TABLE rooms ADD CONSTRAINT rooms_expire_after CHECK (expire_after > 0);
ALTER TABLE chat_messages ADD COLUMN expires_at timestamptz;
CREATE INDEX chat_messages_expires_idx ON chat_messages (expires_at) WHERE expires_at IS NOT NULL;

-- Since when a zero knowledge message waits for the members: after a month it
-- is deleted even if somebody never fetched it.
ALTER TABLE chat_messages ADD COLUMN held_at timestamptz;
UPDATE chat_messages SET held_at = now() WHERE held;
CREATE INDEX chat_messages_held_at_idx ON chat_messages (held_at) WHERE held;

-- ── Reactions ────────────────────────────────────────────────────────────────
-- An encrypted emoji per member and message, next to their response to a card.
ALTER TABLE chat_card_responses ADD COLUMN reaction boolean NOT NULL DEFAULT false;
ALTER TABLE chat_card_responses DROP CONSTRAINT chat_poll_votes_pkey;
ALTER TABLE chat_card_responses ADD PRIMARY KEY (room_id, message_id, user_id, reaction);

-- ── Settings of an account ───────────────────────────────────────────────────
-- Off: others don't see what this user has read, nor this user what they have.
ALTER TABLE users ADD COLUMN read_receipts boolean NOT NULL DEFAULT true;
-- "Do not disturb": no ringing and no push, also while the app is closed.
ALTER TABLE users ADD COLUMN dnd boolean NOT NULL DEFAULT false;

-- ── Words ────────────────────────────────────────────────────────────────────
-- What the app called a room is a call now, also where the name was made up.
UPDATE rooms SET name = 'Call' || substr(name, 5) WHERE kind = 'room' AND name ~ '^Room [0-9]{5}$';
