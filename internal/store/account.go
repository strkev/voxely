package store

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
)

// ── Devices (sessions as seen by the user) ───────────────────────────────────

// Device is a session as shown in the settings. The token hash never leaves
// the server; the client addresses a device by its id.
type Device struct {
	ID         string    `json:"id"`
	Device     string    `json:"device"`
	CreatedAt  time.Time `json:"createdAt"`
	LastSeenAt time.Time `json:"lastSeenAt"`
	Hash       []byte    `json:"-"`
}

func (s *Store) Devices(ctx context.Context, userID string) ([]Device, error) {
	rows, err := s.db.Query(ctx, `
		SELECT id::text, device, created_at, last_seen_at, token_hash FROM sessions
		WHERE user_id = $1 AND expires_at > now() ORDER BY last_seen_at DESC`, userID)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[Device])
}

// DeleteDevice removes one session of the user and returns its token hash.
func (s *Store) DeleteDevice(ctx context.Context, userID, id string) ([]byte, error) {
	var hash []byte
	err := s.db.QueryRow(ctx,
		`DELETE FROM sessions WHERE id = $1 AND user_id = $2 RETURNING token_hash`, id, userID).Scan(&hash)
	return hash, notFound(err)
}

// ── Invites ──────────────────────────────────────────────────────────────────

var ErrInviteInvalid = errors.New("invite code invalid, used, revoked or expired")

type Invite struct {
	Code      string     `json:"code"`
	CreatedBy *string    `json:"-"`
	Inviter   *string    `json:"-"` // inviter name (admin listing)
	CreatedAt time.Time  `json:"createdAt"`
	ExpiresAt time.Time  `json:"expiresAt"`
	UsedBy    *string    `json:"usedBy"` // name of the invited user
	UsedAt    *time.Time `json:"usedAt"`
	RevokedAt *time.Time `json:"revokedAt"`
}

const inviteCols = `i.code, i.created_by::text, c.name, i.created_at, i.expires_at, u.name, i.used_at, i.revoked_at`
const inviteFrom = `FROM invites i LEFT JOIN users c ON c.id = i.created_by LEFT JOIN users u ON u.id = i.used_by`

func (s *Store) CanInvite(ctx context.Context, userID string) (bool, error) {
	var ok bool
	err := s.db.QueryRow(ctx, `SELECT can_invite FROM users WHERE id = $1`, userID).Scan(&ok)
	return ok, notFound(err)
}

func (s *Store) SetCanInvite(ctx context.Context, userID string, allowed bool) error {
	_, err := s.db.Exec(ctx, `UPDATE users SET can_invite = $2 WHERE id = $1`, userID, allowed)
	if err == nil && !allowed {
		// Withdrawing the permission also invalidates the user's open codes.
		_, err = s.db.Exec(ctx, `UPDATE invites SET revoked_at = now()
			WHERE created_by = $1 AND used_by IS NULL AND revoked_at IS NULL AND expires_at > now()`, userID)
	}
	return err
}

// CreateInvite stores a new code unless the user already has maxActive open codes.
func (s *Store) CreateInvite(ctx context.Context, userID, code string, ttl time.Duration, maxActive int) (Invite, error) {
	var inv Invite
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		// Serialise per user so the limit cannot be raced.
		var allowed bool
		if err := tx.QueryRow(ctx, `SELECT can_invite FROM users WHERE id = $1 FOR UPDATE`, userID).Scan(&allowed); err != nil {
			return notFound(err)
		}
		if !allowed {
			return ErrNoPermission
		}
		var open int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM invites WHERE created_by = $1
			AND used_by IS NULL AND revoked_at IS NULL AND expires_at > now()`, userID).Scan(&open); err != nil {
			return err
		}
		if open >= maxActive {
			return ErrLimit
		}
		return tx.QueryRow(ctx, `INSERT INTO invites (code, created_by, expires_at)
			VALUES ($1, $2, now() + make_interval(secs => $3)) RETURNING code, created_at, expires_at`,
			code, userID, ttl.Seconds()).Scan(&inv.Code, &inv.CreatedAt, &inv.ExpiresAt)
	})
	if isUniqueViolation(err) {
		return inv, ErrConflict
	}
	return inv, err
}

var (
	ErrNoPermission = errors.New("not allowed")
	ErrLimit        = errors.New("limit reached")
)

// Invites lists invite codes, newest first. createdBy "" lists all (admin);
// a user's own list leaves out the codes they cleared away.
func (s *Store) Invites(ctx context.Context, createdBy string) ([]Invite, error) {
	q := `SELECT ` + inviteCols + ` ` + inviteFrom
	args := []any{}
	if createdBy != "" {
		q += ` WHERE i.created_by = $1 AND i.hidden_at IS NULL`
		args = append(args, createdBy)
	}
	rows, err := s.db.Query(ctx, q+` ORDER BY i.created_at DESC LIMIT 1000`, args...)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[Invite])
}

// RevokeInvite revokes an unused code. createdBy "" revokes any code (admin).
func (s *Store) RevokeInvite(ctx context.Context, code, createdBy string) error {
	tag, err := s.db.Exec(ctx, `UPDATE invites SET revoked_at = now()
		WHERE code = $1 AND used_by IS NULL AND revoked_at IS NULL AND ($2 = '' OR created_by::text = $2)`,
		code, createdBy)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

// HideInvite removes a code from its creator's list. Only codes that can no
// longer be used (used, revoked or expired) can be hidden; open ones must be
// revoked first.
func (s *Store) HideInvite(ctx context.Context, code, createdBy string) error {
	tag, err := s.db.Exec(ctx, `UPDATE invites SET hidden_at = now()
		WHERE code = $1 AND created_by::text = $2 AND hidden_at IS NULL
		  AND (used_by IS NOT NULL OR revoked_at IS NOT NULL OR expires_at <= now())`,
		code, createdBy)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

// RegisterWithInvite creates the account, consumes the invite code and makes
// inviter and new user friends – all in one transaction, so a code can never
// be used twice.
func (s *Store) RegisterWithInvite(ctx context.Context, name, passwordHash, code string, creds *Credentials) (PublicUser, string, error) {
	var user PublicUser
	var inviter string
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		err := tx.QueryRow(ctx, `
			SELECT i.created_by::text FROM invites i JOIN users c ON c.id = i.created_by
			WHERE i.code = $1 AND i.used_by IS NULL AND i.revoked_at IS NULL
			  AND i.expires_at > now() AND c.can_invite
			FOR UPDATE OF i`, code).Scan(&inviter)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrInviteInvalid
		}
		if err != nil {
			return err
		}
		u, err := scanUser(tx.QueryRow(ctx,
			`INSERT INTO users (name, password_hash, invited_by, kdf_salt, kdf_memory, kdf_time, kdf_threads, key_backup, account_ecdh_pub, account_sign_pub)
			 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING `+userCols,
			append([]any{name, passwordHash, inviter}, creds.args()...)...))
		if err != nil {
			return err
		}
		user = u.PublicUser
		if _, err := tx.Exec(ctx, `UPDATE invites SET used_by = $2, used_at = now() WHERE code = $1`, code, user.ID); err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `INSERT INTO friendships (user_id, friend_id) VALUES ($1, $2), ($2, $1)
			ON CONFLICT DO NOTHING`, inviter, user.ID)
		return err
	})
	if isUniqueViolation(err) {
		return PublicUser{}, "", ErrConflict
	}
	return user, inviter, err
}

// ── Web Push ─────────────────────────────────────────────────────────────────

type PushSubscription struct {
	Endpoint string
	P256dh   []byte
	Auth     []byte
}

func (s *Store) SavePushSubscription(ctx context.Context, sessionHash []byte, userID string, sub PushSubscription) error {
	_, err := s.db.Exec(ctx, `
		INSERT INTO push_subscriptions (endpoint, session_hash, user_id, p256dh, auth)
		VALUES ($1, $2, $3, $4, $5)
		ON CONFLICT (endpoint) DO UPDATE SET session_hash = $2, user_id = $3, p256dh = $4, auth = $5, created_at = now()`,
		sub.Endpoint, sessionHash, userID, sub.P256dh, sub.Auth)
	return err
}

func (s *Store) DeletePushSubscription(ctx context.Context, userID, endpoint string) error {
	_, err := s.db.Exec(ctx, `DELETE FROM push_subscriptions WHERE endpoint = $1 AND user_id = $2`, endpoint, userID)
	return err
}

// DeletePushEndpoint removes a subscription the push service reported as gone.
func (s *Store) DeletePushEndpoint(ctx context.Context, endpoint string) error {
	_, err := s.db.Exec(ctx, `DELETE FROM push_subscriptions WHERE endpoint = $1`, endpoint)
	return err
}

func (s *Store) PushSubscriptions(ctx context.Context, userID string) ([]PushSubscription, error) {
	rows, err := s.db.Query(ctx, `
		SELECT p.endpoint, p.p256dh, p.auth FROM push_subscriptions p
		JOIN sessions s ON s.token_hash = p.session_hash
		WHERE p.user_id = $1 AND s.expires_at > now()`, userID)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[PushSubscription])
}

func (s *Store) HasPushSubscription(ctx context.Context, sessionHash []byte) (bool, error) {
	var ok bool
	err := s.db.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM push_subscriptions WHERE session_hash = $1)`, sessionHash).Scan(&ok)
	return ok, err
}

// ── Server keys ──────────────────────────────────────────────────────────────

// ServerKey returns the stored secret, creating it with gen() on first use.
// Concurrent first starts agree on one value (ON CONFLICT DO NOTHING).
func (s *Store) ServerKey(ctx context.Context, name string, gen func() ([]byte, error)) ([]byte, error) {
	var v []byte
	err := s.db.QueryRow(ctx, `SELECT value FROM server_keys WHERE name = $1`, name).Scan(&v)
	if err == nil {
		return v, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	nv, err := gen()
	if err != nil {
		return nil, err
	}
	if _, err := s.db.Exec(ctx, `INSERT INTO server_keys (name, value) VALUES ($1, $2) ON CONFLICT DO NOTHING`, name, nv); err != nil {
		return nil, err
	}
	err = s.db.QueryRow(ctx, `SELECT value FROM server_keys WHERE name = $1`, name).Scan(&v)
	return v, err
}
