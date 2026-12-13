-- Group chat: any member can pin up to three messages for everyone (as in
-- WhatsApp). The server only learns which message is pinned, never its text.
-- Deleting a message unpins it.

ALTER TABLE chat_messages ADD COLUMN pinned_at timestamptz;
ALTER TABLE chat_messages ADD COLUMN pinned_by uuid REFERENCES users (id) ON DELETE SET NULL;
CREATE INDEX chat_messages_pinned_idx ON chat_messages (room_id, pinned_at) WHERE pinned_at IS NOT NULL;
