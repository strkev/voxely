package store

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"
)

// ── Admin role ───────────────────────────────────────────────────────────────

func (s *Store) IsAdmin(ctx context.Context, userID string) (bool, error) {
	var ok bool
	err := s.db.QueryRow(ctx, `SELECT is_admin FROM users WHERE id = $1`, userID).Scan(&ok)
	return ok, notFound(err)
}

func (s *Store) SetAdmin(ctx context.Context, userID string, admin bool) error {
	tag, err := s.db.Exec(ctx, `UPDATE users SET is_admin = $2 WHERE id = $1`, userID, admin)
	if err == nil && tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return err
}

func (s *Store) AdminNames(ctx context.Context) ([]string, error) {
	rows, err := s.db.Query(ctx, `SELECT name FROM users WHERE is_admin ORDER BY lower(name)`)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[string])
}

// TouchUserActive records that a user has the app open (throttled to one
// write per 5 minutes per user).
func (s *Store) TouchUserActive(ctx context.Context, userID string) error {
	_, err := s.db.Exec(ctx, `
		UPDATE users SET last_active_at = now()
		WHERE id = $1 AND (last_active_at IS NULL OR last_active_at < now() - interval '5 minutes')`, userID)
	return err
}

// ── Admin panel data ─────────────────────────────────────────────────────────

type AdminUser struct {
	ID           string     `json:"id"`
	Name         string     `json:"name"`
	AvatarColor  string     `json:"avatarColor"`
	CreatedAt    time.Time  `json:"createdAt"`
	LastActiveAt *time.Time `json:"lastActiveAt"`
	CanInvite    bool       `json:"canInvite"`
	IsAdmin      bool       `json:"isAdmin"`
	InvitedBy    *string    `json:"invitedBy"`
}

func (s *Store) AdminUsers(ctx context.Context) ([]AdminUser, error) {
	rows, err := s.db.Query(ctx, `
		SELECT u.id::text, u.name, u.avatar_color, u.created_at,
		       GREATEST(u.last_active_at, (SELECT max(last_seen_at) FROM sessions s WHERE s.user_id = u.id)),
		       u.can_invite, u.is_admin, i.name
		FROM users u LEFT JOIN users i ON i.id = u.invited_by
		ORDER BY u.created_at DESC`)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[AdminUser])
}

type UserCounts struct {
	Total        int   `json:"total"`
	New7d        int   `json:"new7d"`
	New30d       int   `json:"new30d"`
	Active24h    int   `json:"active24h"`
	Active7d     int   `json:"active7d"`
	Rooms        int   `json:"rooms"`
	OpenInvites  int   `json:"openInvites"`
	DatabaseSize int64 `json:"databaseSize"`
}

func (s *Store) UserCounts(ctx context.Context) (UserCounts, error) {
	var c UserCounts
	err := s.db.QueryRow(ctx, `
		WITH seen AS (
			SELECT u.id, GREATEST(u.last_active_at, (SELECT max(last_seen_at) FROM sessions s WHERE s.user_id = u.id)) AS at
			FROM users u
		)
		SELECT
			(SELECT count(*) FROM users)::int,
			(SELECT count(*) FROM users WHERE created_at > now() - interval '7 days')::int,
			(SELECT count(*) FROM users WHERE created_at > now() - interval '30 days')::int,
			(SELECT count(*) FROM seen WHERE at > now() - interval '24 hours')::int,
			(SELECT count(*) FROM seen WHERE at > now() - interval '7 days')::int,
			(SELECT count(*) FROM rooms)::int,
			(SELECT count(*) FROM invites WHERE used_at IS NULL AND revoked_at IS NULL AND expires_at > now())::int,
			pg_database_size(current_database())`).
		Scan(&c.Total, &c.New7d, &c.New30d, &c.Active24h, &c.Active7d,
			&c.Rooms, &c.OpenInvites, &c.DatabaseSize)
	return c, err
}

// GrowthPoint is the number of (still existing) accounts at the end of a day
// and how many of them registered that day. Deleted accounts are not part of
// it; stats_daily.users_total records the real total from now on.
type GrowthPoint struct {
	Day        string `json:"day"`
	Total      int    `json:"total"`
	Registered int    `json:"registered"`
}

// UserGrowth returns one point per day from the first registration (at most
// `days` days back) until today.
func (s *Store) UserGrowth(ctx context.Context, days int) ([]GrowthPoint, error) {
	rows, err := s.db.Query(ctx, `
		WITH bounds AS (
			SELECT GREATEST(COALESCE(min(created_at)::date, current_date), current_date - $1::int) AS first FROM users
		),
		series AS (
			SELECT generate_series((SELECT first FROM bounds), current_date, interval '1 day')::date AS day
		)
		SELECT to_char(d.day, 'YYYY-MM-DD'),
		       (SELECT count(*) FROM users u WHERE u.created_at::date <= d.day)::int,
		       (SELECT count(*) FROM users u WHERE u.created_at::date = d.day)::int
		FROM series d ORDER BY d.day`, days)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[GrowthPoint])
}

type DailyStats struct {
	Day         string `json:"day"`
	UsersTotal  int    `json:"usersTotal"`
	ActiveUsers int    `json:"activeUsers"`
	PeakOnline  int    `json:"peakOnline"`
	PeakInRooms int    `json:"peakInRooms"`
	PeakRooms   int    `json:"peakRooms"`
}

// RecordDailyStats merges today's numbers into stats_daily (peaks only grow).
func (s *Store) RecordDailyStats(ctx context.Context, d DailyStats) error {
	_, err := s.db.Exec(ctx, `
		INSERT INTO stats_daily (day, users_total, active_users, peak_online, peak_in_rooms, peak_rooms)
		VALUES ($1::date, (SELECT count(*) FROM users), $2, $3, $4, $5)
		ON CONFLICT (day) DO UPDATE SET
			users_total   = EXCLUDED.users_total,
			active_users  = GREATEST(stats_daily.active_users, EXCLUDED.active_users),
			peak_online   = GREATEST(stats_daily.peak_online, EXCLUDED.peak_online),
			peak_in_rooms = GREATEST(stats_daily.peak_in_rooms, EXCLUDED.peak_in_rooms),
			peak_rooms    = GREATEST(stats_daily.peak_rooms, EXCLUDED.peak_rooms)`,
		d.Day, d.ActiveUsers, d.PeakOnline, d.PeakInRooms, d.PeakRooms)
	return err
}

func (s *Store) DailyStatsSince(ctx context.Context, days int) ([]DailyStats, error) {
	rows, err := s.db.Query(ctx, `
		SELECT to_char(day, 'YYYY-MM-DD'), users_total, active_users, peak_online, peak_in_rooms, peak_rooms
		FROM stats_daily WHERE day > current_date - $1::int ORDER BY day`, days)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[DailyStats])
}
