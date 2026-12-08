-- Voxely initial schema.
-- Rooms are capability-based (unguessable 128-bit ids); private call rooms
-- additionally carry an explicit access list. No chat content is ever stored:
-- chat is end-to-end encrypted and ephemeral (LiveKit data channel).

CREATE TABLE users (
    id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    name          text        NOT NULL,
    password_hash text        NOT NULL,
    avatar_color  text        NOT NULL DEFAULT '#FF5A5F',
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT users_name_len CHECK (char_length(name) BETWEEN 2 AND 32),
    CONSTRAINT users_color_fmt CHECK (avatar_color ~ '^#[0-9A-F]{6}$')
);
-- Case-insensitive uniqueness prevents look-alike impersonation ("Kevin" vs "kevin").
CREATE UNIQUE INDEX users_name_lower_key ON users (lower(name));

CREATE TABLE sessions (
    token_hash   bytea       PRIMARY KEY,            -- SHA-256 of the cookie value
    user_id      uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    created_at   timestamptz NOT NULL DEFAULT now(),
    last_seen_at timestamptz NOT NULL DEFAULT now(),
    expires_at   timestamptz NOT NULL
);
CREATE INDEX sessions_user_idx ON sessions (user_id);
CREATE INDEX sessions_expires_idx ON sessions (expires_at);

CREATE TABLE friendships (
    user_id    uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    friend_id  uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, friend_id),
    CONSTRAINT friendships_not_self CHECK (user_id <> friend_id)
);
CREATE INDEX friendships_friend_idx ON friendships (friend_id);

CREATE TABLE friend_requests (
    id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    sender_id   uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    receiver_id uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    created_at  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (sender_id, receiver_id),
    CONSTRAINT friend_requests_not_self CHECK (sender_id <> receiver_id)
);
CREATE INDEX friend_requests_receiver_idx ON friend_requests (receiver_id);

CREATE TABLE rooms (
    id             text        PRIMARY KEY,           -- 22 chars base64url = 128 bit
    name           text        NOT NULL,
    kind           text        NOT NULL DEFAULT 'room',
    created_by     uuid        REFERENCES users (id) ON DELETE SET NULL,
    created_at     timestamptz NOT NULL DEFAULT now(),
    last_active_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT rooms_kind CHECK (kind IN ('room', 'call')),
    CONSTRAINT rooms_id_fmt CHECK (id ~ '^[A-Za-z0-9_-]{22}$')
);
CREATE INDEX rooms_last_active_idx ON rooms (last_active_at);

-- Explicit access list for private call rooms (kind = 'call').
CREATE TABLE room_access (
    room_id  text        NOT NULL REFERENCES rooms (id) ON DELETE CASCADE,
    user_id  uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    added_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (room_id, user_id)
);
CREATE INDEX room_access_user_idx ON room_access (user_id);
