package store

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"
)

// PasswordResetTTL is how long a link to set a new password works.
const PasswordResetTTL = 24 * time.Hour

// CreatePasswordReset stores the hash of a new link's secret. An earlier link
// of the account stops working.
func (s *Store) CreatePasswordReset(ctx context.Context, userID string, tokenHash []byte) (expires time.Time, err error) {
	err = s.db.QueryRow(ctx, `
		INSERT INTO password_resets (user_id, token_hash, expires_at)
		VALUES ($1, $2, now() + make_interval(secs => $3))
		ON CONFLICT (user_id) DO UPDATE SET token_hash = EXCLUDED.token_hash, expires_at = EXCLUDED.expires_at
		RETURNING expires_at`, userID, tokenHash, PasswordResetTTL.Seconds()).Scan(&expires)
	return expires, err
}

// PasswordResetName returns whose password an open link sets (ErrNotFound:
// used, expired, replaced or never existed).
func (s *Store) PasswordResetName(ctx context.Context, tokenHash []byte) (name string, err error) {
	err = s.db.QueryRow(ctx, `
		SELECT u.name FROM password_resets r JOIN users u ON u.id = r.user_id
		WHERE r.token_hash = $1 AND r.expires_at > now()`, tokenHash).Scan(&name)
	return name, notFound(err)
}

// ResetPassword uses up a link: new credentials with new account keys, all
// sessions end.
//
// The old account keys were only readable with the forgotten password, so the
// chat keys wrapped for them are useless and removed. That makes the current
// epoch of the user's groups stale: the next writer starts one the user can
// read again. What was written before stays unreadable for them, also for
// anyone who got hold of the link.
func (s *Store) ResetPassword(ctx context.Context, tokenHash []byte, passwordHash string, c Credentials) (PublicUser, error) {
	var u PublicUser
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, `
			DELETE FROM password_resets WHERE token_hash = $1 AND expires_at > now()
			RETURNING user_id::text`, tokenHash).Scan(&u.ID); err != nil {
			return notFound(err)
		}
		if err := tx.QueryRow(ctx, `
			UPDATE users SET password_hash = $2, kdf_salt = $3, kdf_memory = $4, kdf_time = $5, kdf_threads = $6,
				key_backup = $7, account_ecdh_pub = $8, account_sign_pub = $9, updated_at = now()
			WHERE id = $1 RETURNING name, avatar_color`,
			append([]any{u.ID, passwordHash}, c.args()...)...).Scan(&u.Name, &u.AvatarColor); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM chat_epoch_keys WHERE user_id = $1`, u.ID); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `DELETE FROM sessions WHERE user_id = $1`, u.ID)
		return err
	})
	return u, err
}
