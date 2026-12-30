package store

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
)

// ClientKDF holds the Argon2id parameters the browser uses to stretch a
// password before anything is sent to the server.
type ClientKDF struct {
	Salt    []byte
	Memory  uint32 // KiB
	Time    uint32
	Threads uint8
}

// AccountKeys is what a browser uploads when an account gets its keys: the
// public halves in the clear and the private halves encrypted with a key that
// only the password can produce.
type AccountKeys struct {
	ECDHPublic []byte
	SignPublic []byte
	Backup     []byte
}

// Credentials are set together with a new account.
type Credentials struct {
	KDF  ClientKDF
	Keys AccountKeys
}

// args returns the column values kdf_salt … account_sign_pub (all NULL for nil).
func (c *Credentials) args() []any {
	if c == nil {
		return []any{nil, nil, nil, nil, nil, nil, nil}
	}
	return []any{c.KDF.Salt, int32(c.KDF.Memory), int32(c.KDF.Time), int32(c.KDF.Threads),
		c.Keys.Backup, nilIfEmpty(c.Keys.ECDHPublic), nilIfEmpty(c.Keys.SignPublic)}
}

// SetClientCredentials switches an account to browser-side stretching (or
// changes its password): new login-key hash, new KDF parameters and the
// re-encrypted key backup, all at once. keys.ECDHPublic/SignPublic may be nil
// to keep the existing account keys (password change). An open reset link stops
// working.
func (s *Store) SetClientCredentials(ctx context.Context, userID, passwordHash string, kdf ClientKDF, keys AccountKeys) error {
	tag, err := s.db.Exec(ctx, `
		WITH void AS (DELETE FROM password_resets WHERE user_id = $1)
		UPDATE users SET
			password_hash    = $2,
			kdf_salt         = $3,
			kdf_memory       = $4,
			kdf_time         = $5,
			kdf_threads      = $6,
			key_backup       = $7,
			account_ecdh_pub = COALESCE($8, account_ecdh_pub),
			account_sign_pub = COALESCE($9, account_sign_pub),
			updated_at       = now()
		WHERE id = $1`,
		userID, passwordHash, kdf.Salt, int32(kdf.Memory), int32(kdf.Time), int32(kdf.Threads),
		keys.Backup, nilIfEmpty(keys.ECDHPublic), nilIfEmpty(keys.SignPublic))
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

// KeyBackup returns the encrypted private account keys (nil for legacy accounts).
func (s *Store) KeyBackup(ctx context.Context, userID string) ([]byte, error) {
	var b []byte
	err := s.db.QueryRow(ctx, `SELECT key_backup FROM users WHERE id = $1`, userID).Scan(&b)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	return b, err
}

func nilIfEmpty(b []byte) []byte {
	if len(b) == 0 {
		return nil
	}
	return b
}
