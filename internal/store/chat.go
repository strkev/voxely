package store

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
)

// ── Group chat (end-to-end encrypted, persistent) ────────────────────────────
//
// The server never sees a chat key or a plaintext. It stores:
//   - epochs: a numbered key generation per group, made in a member's browser;
//   - the epoch key wrapped for each member's account ECDH key (+ signature);
//   - messages as ciphertext, each bound to one epoch.
//
// The latest epoch is "current" only while its key holders are exactly the
// group's members that have account keys. Any membership change (add, remove,
// leave, a legacy member getting keys) therefore makes it stale, and messages
// are refused until a member's browser creates the next epoch. New members
// only get keys from then on, removed members get none.

const (
	MaxChatCiphertext = 16 << 10 // bytes, after encryption
	ChatWrappedKeyLen = 12 + 32 + 16
	ChatSignatureLen  = 64 // ECDSA P-256, IEEE P1363 (r ‖ s) as WebCrypto makes it
	ChatPageMax       = 100
)

var (
	// ErrEpochStale: the epoch is not the current one, or the members changed.
	ErrEpochStale = errors.New("chat epoch stale")
	// ErrMembersChanged: the keys of a new epoch do not match the members.
	ErrMembersChanged = errors.New("group members changed")
	// ErrNoAccountKeys: the account has no key pair yet (legacy login).
	ErrNoAccountKeys = errors.New("no account keys")
)

// ChatMember is a member's public account keys (nil for legacy accounts).
type ChatMember struct {
	ID         string `json:"id"`
	ECDHPublic []byte `json:"ecdhPublic"`
	SignPublic []byte `json:"signPublic"`
}

// ChatEpochKey is an epoch key wrapped for one member.
type ChatEpochKey struct {
	Epoch      int    `json:"epoch"`
	Wrapped    []byte `json:"wrapped"`
	Signature  []byte `json:"signature"`
	CreatorID  string `json:"creatorId"`
	CreatorPub []byte `json:"creatorEcdhPublic"`
	CreatorSig []byte `json:"creatorSignPublic"`
}

// NewEpochKey is what the creating browser uploads per member.
type NewEpochKey struct {
	UserID    string `json:"userId"`
	Wrapped   []byte `json:"wrapped"`
	Signature []byte `json:"signature"`
}

type ChatMessage struct {
	ID         string    `json:"id"`
	Seq        int64     `json:"seq"`
	Epoch      int       `json:"epoch"`
	SenderID   string    `json:"senderId"`
	SenderName string    `json:"senderName"` // "" when the account was deleted
	CreatedAt  time.Time `json:"createdAt"`
	Ciphertext []byte    `json:"ciphertext"`
}

type querier interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

// chatState returns the latest epoch (0 = none) and whether it is current.
func chatState(ctx context.Context, q querier, roomID string) (epoch int, current bool, err error) {
	err = q.QueryRow(ctx, `
		WITH latest AS (SELECT max(epoch) AS e FROM chat_epochs WHERE room_id = $1)
		SELECT COALESCE(l.e, 0),
		       l.e IS NOT NULL
		       -- every member with account keys holds the key …
		       AND NOT EXISTS (
		           SELECT 1 FROM room_members m JOIN users u ON u.id = m.user_id
		           WHERE m.room_id = $1 AND u.account_ecdh_pub IS NOT NULL
		             AND NOT EXISTS (SELECT 1 FROM chat_epoch_keys k
		                             WHERE k.room_id = $1 AND k.epoch = l.e AND k.user_id = m.user_id))
		       -- … and nobody else does.
		       AND NOT EXISTS (
		           SELECT 1 FROM chat_epoch_keys k
		           WHERE k.room_id = $1 AND k.epoch = l.e
		             AND NOT EXISTS (SELECT 1 FROM room_members m WHERE m.room_id = $1 AND m.user_id = k.user_id))
		FROM latest l`, roomID).Scan(&epoch, &current)
	return epoch, current, err
}

// ChatState returns the group's latest epoch and whether messages may be
// sent in it.
func (s *Store) ChatState(ctx context.Context, roomID string) (epoch int, current bool, err error) {
	return chatState(ctx, s.db, roomID)
}

// ChatMembers lists the members' public account keys.
func (s *Store) ChatMembers(ctx context.Context, roomID string) ([]ChatMember, error) {
	rows, err := s.db.Query(ctx, `
		SELECT u.id::text, u.account_ecdh_pub, u.account_sign_pub
		FROM room_members m JOIN users u ON u.id = m.user_id
		WHERE m.room_id = $1 ORDER BY u.id`, roomID)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[ChatMember])
}

// ChatKeys returns the epoch keys wrapped for userID, oldest first.
func (s *Store) ChatKeys(ctx context.Context, roomID, userID string) ([]ChatEpochKey, error) {
	rows, err := s.db.Query(ctx, `
		SELECT k.epoch, k.wrapped, k.signature, e.created_by::text, e.creator_ecdh_pub, e.creator_sign_pub
		FROM chat_epoch_keys k JOIN chat_epochs e ON e.room_id = k.room_id AND e.epoch = k.epoch
		WHERE k.room_id = $1 AND k.user_id = $2
		ORDER BY k.epoch`, roomID, userID)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[ChatEpochKey])
}

// CreateChatEpoch stores epoch `epoch` (must be the latest + 1) with one
// wrapped key per member that has account keys – no more, no fewer.
func (s *Store) CreateChatEpoch(ctx context.Context, roomID, creatorID string, epoch int, keys []NewEpochKey) error {
	return pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		// Serialises epoch creation per group.
		if _, err := tx.Exec(ctx, `SELECT 1 FROM rooms WHERE id = $1 FOR UPDATE`, roomID); err != nil {
			return err
		}
		var ecdhPub, signPub []byte
		err := tx.QueryRow(ctx, `
			SELECT u.account_ecdh_pub, u.account_sign_pub
			FROM room_members m JOIN users u ON u.id = m.user_id
			WHERE m.room_id = $1 AND m.user_id = $2`, roomID, creatorID).Scan(&ecdhPub, &signPub)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		if ecdhPub == nil || signPub == nil {
			return ErrNoAccountKeys
		}
		var latest int
		if err := tx.QueryRow(ctx, `SELECT COALESCE(max(epoch), 0) FROM chat_epochs WHERE room_id = $1`, roomID).Scan(&latest); err != nil {
			return err
		}
		if epoch != latest+1 {
			return ErrConflict
		}
		rows, err := tx.Query(ctx, `
			SELECT m.user_id::text FROM room_members m JOIN users u ON u.id = m.user_id
			WHERE m.room_id = $1 AND u.account_ecdh_pub IS NOT NULL`, roomID)
		if err != nil {
			return err
		}
		members, err := pgx.CollectRows(rows, pgx.RowTo[string])
		if err != nil {
			return err
		}
		want := make(map[string]bool, len(members))
		for _, id := range members {
			want[id] = true
		}
		if len(keys) != len(want) {
			return ErrMembersChanged
		}
		for _, k := range keys {
			if !want[k.UserID] {
				return ErrMembersChanged
			}
			delete(want, k.UserID) // also catches duplicates
		}
		if _, err := tx.Exec(ctx, `INSERT INTO chat_epochs (room_id, epoch, created_by, creator_ecdh_pub, creator_sign_pub)
			VALUES ($1, $2, $3, $4, $5)`, roomID, epoch, creatorID, ecdhPub, signPub); err != nil {
			return err
		}
		batch := &pgx.Batch{}
		for _, k := range keys {
			batch.Queue(`INSERT INTO chat_epoch_keys (room_id, epoch, user_id, wrapped, signature) VALUES ($1, $2, $3, $4, $5)`,
				roomID, epoch, k.UserID, k.Wrapped, k.Signature)
		}
		return tx.SendBatch(ctx, batch).Close()
	})
}

// PostChatMessage stores a message in the current epoch. The sender must be
// a member; ErrEpochStale if `epoch` is not the current, valid epoch,
// ErrConflict if the id was used before.
func (s *Store) PostChatMessage(ctx context.Context, roomID, senderID, id string, epoch int, ciphertext []byte) (ChatMessage, error) {
	var m ChatMessage
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		// Shared lock: no epoch is created while this message is checked.
		if _, err := tx.Exec(ctx, `SELECT 1 FROM rooms WHERE id = $1 FOR SHARE`, roomID); err != nil {
			return err
		}
		var member bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM room_members WHERE room_id = $1 AND user_id = $2)`,
			roomID, senderID).Scan(&member); err != nil {
			return err
		}
		if !member {
			return ErrNotFound
		}
		latest, current, err := chatState(ctx, tx, roomID)
		if err != nil {
			return err
		}
		if !current || epoch != latest {
			return ErrEpochStale
		}
		err = tx.QueryRow(ctx, `
			INSERT INTO chat_messages (room_id, id, epoch, sender_id, ciphertext) VALUES ($1, $2, $3, $4, $5)
			ON CONFLICT (room_id, id) DO NOTHING
			RETURNING seq, created_at`, roomID, id, epoch, senderID, ciphertext).Scan(&m.Seq, &m.CreatedAt)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrConflict
		}
		if err != nil {
			return err
		}
		if err := tx.QueryRow(ctx, `SELECT name FROM users WHERE id = $1`, senderID).Scan(&m.SenderName); err != nil {
			return err
		}
		return nil
	})
	if err != nil {
		return ChatMessage{}, err
	}
	m.ID, m.Epoch, m.SenderID, m.Ciphertext = id, epoch, senderID, ciphertext
	return m, nil
}

// ChatMessages returns up to `limit` messages before seq `before` (0 = the
// newest), newest first – only from epochs whose key userID holds, so a new
// member does not even see that older messages exist.
func (s *Store) ChatMessages(ctx context.Context, roomID, userID string, before int64, limit int) ([]ChatMessage, error) {
	if limit <= 0 || limit > ChatPageMax {
		limit = ChatPageMax
	}
	rows, err := s.db.Query(ctx, `
		SELECT m.id::text, m.seq, m.epoch, m.sender_id::text, COALESCE(u.name, ''), m.created_at, m.ciphertext
		FROM chat_messages m
		JOIN chat_epoch_keys k ON k.room_id = m.room_id AND k.epoch = m.epoch AND k.user_id = $2
		LEFT JOIN users u ON u.id = m.sender_id
		WHERE m.room_id = $1 AND ($3 = 0 OR m.seq < $3)
		ORDER BY m.seq DESC
		LIMIT $4`, roomID, userID, before, limit)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[ChatMessage])
}
