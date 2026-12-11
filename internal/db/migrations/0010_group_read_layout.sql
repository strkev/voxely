-- Per member: how far the group chat was read (for the unread count on the
-- dashboard) and how the member arranges their groups there (up to three
-- pinned first, then their own order; position NULL = not arranged yet).

ALTER TABLE room_members ADD COLUMN last_read_seq bigint  NOT NULL DEFAULT 0;
ALTER TABLE room_members ADD COLUMN pinned        boolean NOT NULL DEFAULT false;
ALTER TABLE room_members ADD COLUMN position      integer;

-- Existing chats count as read, so nobody starts with a pile of old unread messages.
UPDATE room_members m SET last_read_seq = COALESCE(
    (SELECT max(c.seq) FROM chat_messages c WHERE c.room_id = m.room_id), 0);
