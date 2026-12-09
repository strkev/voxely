-- Read-only admin panel in the app (granted on the server with
-- `voxely-admin admins allow <name>`) and the data behind its charts.

ALTER TABLE users ADD COLUMN is_admin boolean NOT NULL DEFAULT false;

-- When the user last had the app open (written at most every 5 minutes when
-- the realtime connection opens). No IP addresses or devices are stored.
ALTER TABLE users ADD COLUMN last_active_at timestamptz;

-- One row per day with aggregated numbers only – no user ids.
CREATE TABLE stats_daily (
    day           date PRIMARY KEY,
    users_total   int  NOT NULL DEFAULT 0, -- accounts at the end of the day
    active_users  int  NOT NULL DEFAULT 0, -- distinct users who had the app open
    peak_online   int  NOT NULL DEFAULT 0, -- most users online at the same time
    peak_in_rooms int  NOT NULL DEFAULT 0, -- most users in rooms at the same time
    peak_rooms    int  NOT NULL DEFAULT 0  -- most rooms in use at the same time
);
