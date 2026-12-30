-- One-time links to set a new password, made by an admin for someone who
-- forgot theirs. Only the hash of the link's secret is stored; at most one
-- link per account, a new one replaces it.
CREATE TABLE password_resets (
    user_id    uuid        PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    token_hash bytea       NOT NULL UNIQUE,
    expires_at timestamptz NOT NULL
);
