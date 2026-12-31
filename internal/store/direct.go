package store

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
)

// ── 1:1 chats ────────────────────────────────────────────────────────────────
//
// A 1:1 chat is a room of kind "direct" with the two friends as members (no
// owner). Its chat works like a group's (chat.go). There is one per pair,
// made the first time one of them opens it.

// ClosedChatAge is how long a 1:1 chat is kept after the friendship ended:
// becoming friends again brings it back.
const ClosedChatAge = 30 * 24 * time.Hour

// openDirect: room r is a 1:1 chat of two people who are friends.
const openDirect = `EXISTS (SELECT 1 FROM direct_chats d WHERE d.room_id = r.id AND d.closed_at IS NULL)`

// DirectChatsForUser lists the user's 1:1 chats with their friends.
func (s *Store) DirectChatsForUser(ctx context.Context, userID string) ([]Group, error) {
	return s.chatsForUser(ctx, `m.user_id = $1 AND r.kind = 'direct' AND `+openDirect, userID)
}

// OpenDirectChat returns the id of the chat between two friends; it is made
// as `newID` if there is none yet. ErrNotFound if they are not friends.
func (s *Store) OpenDirectChat(ctx context.Context, newID, userID, friendID string) (id string, created bool, err error) {
	err = pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		// The lock keeps the friendship while the chat is made, and makes the
		// two opening it at the same moment take turns.
		rows, err := tx.Query(ctx, `SELECT 1 FROM friendships
			WHERE (user_id = $1 AND friend_id = $2) OR (user_id = $2 AND friend_id = $1)
			ORDER BY user_id FOR UPDATE`, userID, friendID)
		if err != nil {
			return err
		}
		if n, err := pgx.CollectRows(rows, pgx.RowTo[int]); err != nil {
			return err
		} else if len(n) == 0 {
			return ErrNotFound
		}
		err = tx.QueryRow(ctx, `SELECT room_id FROM direct_chats
			WHERE user_a = LEAST($1::uuid, $2::uuid) AND user_b = GREATEST($1::uuid, $2::uuid)`, userID, friendID).Scan(&id)
		if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		id, created = newID, true
		if _, err := tx.Exec(ctx, `INSERT INTO rooms (id, name, kind) VALUES ($1, '', 'direct')`, id); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO direct_chats (room_id, user_a, user_b)
			VALUES ($1, LEAST($2::uuid, $3::uuid), GREATEST($2::uuid, $3::uuid))`, id, userID, friendID); err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `INSERT INTO room_members (room_id, user_id) VALUES ($1, $2), ($1, $3)`, id, userID, friendID)
		return err
	})
	return id, created, err
}

// setDirectChatClosed closes a pair's chat (no longer friends) or opens it again.
func setDirectChatClosed(ctx context.Context, tx pgx.Tx, a, b string, closed bool) error {
	_, err := tx.Exec(ctx, `UPDATE direct_chats SET closed_at = CASE WHEN $3 THEN COALESCE(closed_at, now()) END
		WHERE user_a = LEAST($1::uuid, $2::uuid) AND user_b = GREATEST($1::uuid, $2::uuid)`, a, b, closed)
	return err
}

// PurgeClosedChats deletes 1:1 chats whose friendship ended longer than maxAge ago.
func (s *Store) PurgeClosedChats(ctx context.Context, maxAge time.Duration) (int64, error) {
	tag, err := s.db.Exec(ctx, `DELETE FROM rooms WHERE id IN (
		SELECT room_id FROM direct_chats WHERE closed_at < now() - make_interval(secs => $1))`, maxAge.Seconds())
	return tag.RowsAffected(), err
}

// DirectChat is a 1:1 chat in the data export.
type DirectChat struct {
	RoomID        string     `json:"roomId"`
	With          string     `json:"with"`
	Since         time.Time  `json:"since"`
	ZeroKnowledge bool       `json:"zeroKnowledge"`
	ClosedAt      *time.Time `json:"closedAt,omitempty"`
}

func (s *Store) DirectChats(ctx context.Context, userID string) ([]DirectChat, error) {
	rows, err := s.db.Query(ctx, `SELECT r.id, u.name, r.created_at, r.zero_knowledge, d.closed_at
		FROM direct_chats d JOIN rooms r ON r.id = d.room_id
		JOIN users u ON u.id = CASE WHEN d.user_a = $1 THEN d.user_b ELSE d.user_a END
		WHERE $1 IN (d.user_a, d.user_b) ORDER BY r.created_at`, userID)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[DirectChat])
}
