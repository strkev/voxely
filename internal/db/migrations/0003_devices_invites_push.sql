-- Device management, user invite codes and Web Push.

-- Sessions get a public id (the token hash is never sent to the client) and
-- a coarse device label ("Safari on macOS") so users can recognise and sign
-- out their devices. No IP addresses are stored.
ALTER TABLE sessions ADD COLUMN id uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE sessions ADD COLUMN device text NOT NULL DEFAULT '';
CREATE UNIQUE INDEX sessions_id_key ON sessions (id);

-- Invite codes created by users the admin allowed to invite
-- (`voxely-admin invites allow <name>`). Who invited whom stays visible to
-- the admin; the inviter column is cleared if the inviter deletes the account.
ALTER TABLE users ADD COLUMN can_invite boolean NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN invited_by uuid REFERENCES users (id) ON DELETE SET NULL;

CREATE TABLE invites (
    code       text        PRIMARY KEY,
    created_by uuid        REFERENCES users (id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    used_by    uuid        REFERENCES users (id) ON DELETE SET NULL,
    used_at    timestamptz,
    revoked_at timestamptz,
    CONSTRAINT invites_code_fmt CHECK (code ~ '^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$')
);
CREATE INDEX invites_created_by_idx ON invites (created_by);

-- Web Push subscriptions. Each one belongs to a session: signing out (or
-- revoking the device) removes its push subscription as well.
CREATE TABLE push_subscriptions (
    endpoint     text        PRIMARY KEY,
    session_hash bytea       NOT NULL REFERENCES sessions (token_hash) ON DELETE CASCADE,
    user_id      uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    p256dh       bytea       NOT NULL,
    auth         bytea       NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX push_subscriptions_user_idx ON push_subscriptions (user_id);
CREATE INDEX push_subscriptions_session_idx ON push_subscriptions (session_hash);

-- Server-wide secrets generated on first start (VAPID key for Web Push).
CREATE TABLE server_keys (
    name       text        PRIMARY KEY,
    value      bytea       NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
