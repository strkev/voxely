-- Users can clear used, revoked or expired codes from their own list.
-- The row stays, so the admin still sees who invited whom.
ALTER TABLE invites ADD COLUMN hidden_at timestamptz;
