-- Group chat: senders can edit their messages (for 30 minutes) and delete
-- them (any time). An edit replaces the ciphertext and sets edited_at; a
-- delete drops the ciphertext for good and leaves a tombstone, so the others
-- see "This message was deleted" in its place.

ALTER TABLE chat_messages ALTER COLUMN ciphertext DROP NOT NULL;
ALTER TABLE chat_messages ADD COLUMN edited_at  timestamptz;
ALTER TABLE chat_messages ADD COLUMN deleted_at timestamptz;
ALTER TABLE chat_messages ADD CONSTRAINT chat_messages_deleted_no_text
    CHECK ((deleted_at IS NULL) = (ciphertext IS NOT NULL));
