package store

import (
	"context"

	"github.com/jackc/pgx/v5"
)

// Guests are never stored; these are counts per day without any reference to
// who invited whom.

func (s *Store) CountGuestInvited(ctx context.Context) error {
	_, err := s.db.Exec(ctx, `INSERT INTO guest_stats_daily (day, invited) VALUES (current_date, 1)
		ON CONFLICT (day) DO UPDATE SET invited = guest_stats_daily.invited + 1`)
	return err
}

func (s *Store) CountGuestJoined(ctx context.Context) error {
	_, err := s.db.Exec(ctx, `INSERT INTO guest_stats_daily (day, joined) VALUES (current_date, 1)
		ON CONFLICT (day) DO UPDATE SET joined = guest_stats_daily.joined + 1`)
	return err
}

type GuestDay struct {
	Day     string `json:"day"`
	Invited int    `json:"invited"`
	Joined  int    `json:"joined"`
}

// GuestStats returns one point per day, days without guests included, from
// the first invitation (at most `days` days back) until today. Empty if
// nobody was ever invited.
func (s *Store) GuestStats(ctx context.Context, days int) ([]GuestDay, error) {
	rows, err := s.db.Query(ctx, `
		SELECT to_char(d.day, 'YYYY-MM-DD'), COALESCE(g.invited, 0), COALESCE(g.joined, 0)
		FROM generate_series(
			(SELECT CASE WHEN count(*) > 0 THEN GREATEST(min(day), current_date - $1::int) END FROM guest_stats_daily),
			current_date, interval '1 day') AS d(day)
		LEFT JOIN guest_stats_daily g ON g.day = d.day::date
		ORDER BY d.day`, days)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[GuestDay])
}
