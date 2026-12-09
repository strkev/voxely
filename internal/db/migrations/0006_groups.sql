-- Groups: named rooms that stay until their owner deletes them (or the last
-- member leaves). Only members may enter. The room key is still negotiated
-- per session by the members who are present; no key is ever stored.

ALTER TABLE rooms DROP CONSTRAINT rooms_kind;
ALTER TABLE rooms ADD CONSTRAINT rooms_kind CHECK (kind IN ('room', 'call', 'group'));

CREATE TABLE room_members (
    room_id  text        NOT NULL REFERENCES rooms (id) ON DELETE CASCADE,
    user_id  uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    role     text        NOT NULL DEFAULT 'member',
    notify   boolean     NOT NULL DEFAULT true,   -- push when someone enters the group room
    added_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (room_id, user_id),
    CONSTRAINT room_members_role CHECK (role IN ('owner', 'admin', 'member'))
);
CREATE INDEX room_members_user_idx ON room_members (user_id);
-- Exactly one owner per group.
CREATE UNIQUE INDEX room_members_one_owner ON room_members (room_id) WHERE role = 'owner';
