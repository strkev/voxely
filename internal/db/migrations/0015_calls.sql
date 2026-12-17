-- Recent calls: who called whom, when, and how it ended. Kept for 30 days
-- (store.CallHistoryAge). Caller and callee share a row; each can clear their
-- own list, and the row goes once both have. Each list keeps the newest 50
-- (store.CallListMax); anything beyond counts as cleared.

CREATE TABLE calls (
    id            bigserial   PRIMARY KEY,
    caller_id     uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    callee_id     uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    started_at    timestamptz NOT NULL DEFAULT now(),
    outcome       text        NOT NULL DEFAULT 'ringing'
                  CHECK (outcome IN ('ringing', 'missed', 'declined', 'answered')),
    callee_seen   boolean     NOT NULL DEFAULT false,
    caller_hidden boolean     NOT NULL DEFAULT false,
    callee_hidden boolean     NOT NULL DEFAULT false
);
CREATE INDEX calls_caller_idx ON calls (caller_id, started_at DESC);
CREATE INDEX calls_callee_idx ON calls (callee_id, started_at DESC);
CREATE INDEX calls_started_idx ON calls (started_at);
