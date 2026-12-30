-- How many people without an account were invited to calls, per day (admin
-- panel). Plain counts: guests themselves (name, link, session, room) only
-- exist in the server's memory and are never stored.
CREATE TABLE guest_stats_daily (
    day     date PRIMARY KEY,
    invited int  NOT NULL DEFAULT 0, -- one-time links created
    joined  int  NOT NULL DEFAULT 0  -- links that were used
);
