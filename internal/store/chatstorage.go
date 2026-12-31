package store

import (
	"context"
	"slices"
	"time"

	"github.com/jackc/pgx/v5"
)

// ── Size and age of a chat ───────────────────────────────────────────────────
//
// A chat may take up MaxChatBytes here (rooms.chat_bytes, kept by triggers,
// see migration 0019). Files are not stored, so this is text only: a few
// hundred thousand messages. When it is full, someone deletes older messages
// or switches to zero knowledge.
//
// Messages also go by themselves: disappearing ones when their time is up,
// and zero knowledge ones HeldAge after they started to wait for a member.

const (
	// MaxChatBytes is how much one chat may store.
	MaxChatBytes = 100 << 20
	// HeldAge is how long a zero knowledge message waits for the members.
	HeldAge = 30 * 24 * time.Hour
)

// ExpiryChoices are the times after which messages can disappear, in seconds
// (0: they stay).
var ExpiryChoices = []int{0, 24 * 3600, 7 * 24 * 3600, 30 * 24 * 3600, 90 * 24 * 3600}

// lockRoom comes before any change to a chat's messages or responses: their
// triggers update the room's row.
func lockRoom(ctx context.Context, tx pgx.Tx, roomID string) error {
	_, err := tx.Exec(ctx, `SELECT 1 FROM rooms WHERE id = $1 FOR UPDATE`, roomID)
	return err
}

// chatHasRoom: ErrChatFull if nothing more may be stored in the chat.
func chatHasRoom(ctx context.Context, tx pgx.Tx, roomID string) error {
	var used int64
	if err := tx.QueryRow(ctx, `SELECT chat_bytes FROM rooms WHERE id = $1`, roomID).Scan(&used); err != nil {
		return notFound(err)
	}
	if used >= MaxChatBytes {
		return ErrChatFull
	}
	return nil
}

// AgeBytes is how much of a chat is Days days old (rounded down).
type AgeBytes struct {
	Days  int   `json:"days"`
	Bytes int64 `json:"bytes"`
}

// ChatStorage is how full a chat is. Ages covers only what PurgeChatHistory
// can delete (no messages that still wait for a member).
type ChatStorage struct {
	Used  int64      `json:"used"`
	Limit int64      `json:"limit"`
	Ages  []AgeBytes `json:"ages"`
}

func (s *Store) ChatStorage(ctx context.Context, roomID string) (ChatStorage, error) {
	st := ChatStorage{Limit: MaxChatBytes}
	if err := s.db.QueryRow(ctx, `SELECT chat_bytes FROM rooms WHERE id = $1`, roomID).Scan(&st.Used); err != nil {
		return st, notFound(err)
	}
	rows, err := s.db.Query(ctx, `
		SELECT GREATEST(floor(extract(epoch FROM now() - created_at) / 86400), 0)::int AS days, sum(bytes)::bigint FROM (
			SELECT created_at, chat_row_bytes(ciphertext) AS bytes FROM chat_messages WHERE room_id = $1 AND NOT held
			UNION ALL
			SELECT m.created_at, chat_row_bytes(v.ciphertext) FROM chat_card_responses v
			JOIN chat_messages m ON m.room_id = v.room_id AND m.id = v.message_id
			WHERE v.room_id = $1 AND NOT m.held) x
		GROUP BY days ORDER BY days`, roomID)
	if err != nil {
		return st, err
	}
	st.Ages, err = pgx.CollectRows(rows, pgx.RowToStructByPos[AgeBytes])
	return st, err
}

// PurgeChatHistory deletes what is stored of a chat from more than `days` days
// ago (0: everything), for everyone. n is the encrypted notice about it.
// Messages that still wait for a member stay. It returns the time before
// which messages are gone.
func (s *Store) PurgeChatHistory(ctx context.Context, roomID, userID string, days int, n NewChatMessage) (m ChatMessage, before time.Time, err error) {
	n.Silent, n.notice = true, true
	err = pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if err := lockRoom(ctx, tx, roomID); err != nil {
			return err
		}
		if err := tx.QueryRow(ctx, `SELECT now() - make_interval(days => $1)`, days).Scan(&before); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM chat_messages WHERE room_id = $1 AND NOT held AND created_at <= $2`, roomID, before); err != nil {
			return err
		}
		var err error
		m, err = insertChatMessage(ctx, tx, roomID, userID, n)
		return err
	})
	return m, before, err
}

// SetChatExpiry sets after how many seconds new messages disappear (one of
// ExpiryChoices). n is the encrypted notice about it.
func (s *Store) SetChatExpiry(ctx context.Context, roomID, userID string, seconds int, n NewChatMessage) (ChatMessage, error) {
	var m ChatMessage
	n.Silent, n.notice = true, true
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if err := lockRoom(ctx, tx, roomID); err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, `UPDATE rooms SET expire_after = NULLIF($2, 0)
			WHERE id = $1 AND expire_after IS DISTINCT FROM NULLIF($2, 0)`, roomID, seconds)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return ErrUnchanged
		}
		m, err = insertChatMessage(ctx, tx, roomID, userID, n)
		return err
	})
	return m, err
}

// PurgeExpired deletes messages whose time is up and returns their chats.
func (s *Store) PurgeExpired(ctx context.Context) ([]string, error) {
	var changed []string
	err := s.eachRoom(ctx, `SELECT DISTINCT room_id FROM chat_messages WHERE expires_at <= now()
		UNION SELECT DISTINCT room_id FROM chat_messages WHERE held AND held_at < now() - make_interval(secs => $1)`,
		func(tx pgx.Tx, roomID string) error {
			tag, err := tx.Exec(ctx, `DELETE FROM chat_messages WHERE room_id = $1
				AND (expires_at <= now() OR (held AND held_at < now() - make_interval(secs => $2)))`, roomID, HeldAge.Seconds())
			if err == nil && tag.RowsAffected() > 0 {
				changed = append(changed, roomID)
			}
			return err
		}, HeldAge.Seconds())
	return changed, err
}

// eachRoom runs fn for each room `sql` names, each in its own transaction
// with the room locked.
func (s *Store) eachRoom(ctx context.Context, sql string, fn func(tx pgx.Tx, roomID string) error, args ...any) error {
	rows, err := s.db.Query(ctx, sql, args...)
	if err != nil {
		return err
	}
	ids, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return err
	}
	for _, id := range ids {
		if err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
			if err := lockRoom(ctx, tx, id); err != nil {
				return err
			}
			return fn(tx, id)
		}); err != nil {
			return err
		}
	}
	return nil
}

// ValidExpiry reports whether messages may disappear after that many seconds.
func ValidExpiry(seconds int) bool { return slices.Contains(ExpiryChoices, seconds) }

// ChatPeers returns the other members of a chat userID can write in: a group
// they are in, or a 1:1 chat with a friend. ErrNotFound otherwise.
func (s *Store) ChatPeers(ctx context.Context, roomID, userID string) ([]string, error) {
	rows, err := s.db.Query(ctx, `
		SELECT m.user_id::text FROM room_members m JOIN rooms r ON r.id = m.room_id
		WHERE m.room_id = $1 AND (r.kind = 'group' OR `+openDirect+`)
		  AND EXISTS (SELECT 1 FROM room_members me WHERE me.room_id = $1 AND me.user_id = $2)`, roomID, userID)
	if err != nil {
		return nil, err
	}
	ids, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return nil, err
	}
	if len(ids) == 0 {
		return nil, ErrNotFound
	}
	return slices.DeleteFunc(ids, func(id string) bool { return id == userID }), nil
}

// ── Settings of an account ───────────────────────────────────────────────────

func (s *Store) ReadReceipts(ctx context.Context, userID string) (on bool, err error) {
	err = s.db.QueryRow(ctx, `SELECT read_receipts FROM users WHERE id = $1`, userID).Scan(&on)
	return on, notFound(err)
}

// SetReadReceipts returns everyone who shares a chat with the user: what they
// see of each other changed.
func (s *Store) SetReadReceipts(ctx context.Context, userID string, on bool) ([]string, error) {
	if _, err := s.db.Exec(ctx, `UPDATE users SET read_receipts = $2 WHERE id = $1`, userID, on); err != nil {
		return nil, err
	}
	rows, err := s.db.Query(ctx, `SELECT DISTINCT o.user_id::text FROM room_members m
		JOIN room_members o ON o.room_id = m.room_id WHERE m.user_id = $1`, userID)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[string])
}

// DoNotDisturb reports whether the user wants no calls and no pushes.
func (s *Store) DoNotDisturb(ctx context.Context, userID string) (on bool, err error) {
	err = s.db.QueryRow(ctx, `SELECT dnd FROM users WHERE id = $1`, userID).Scan(&on)
	return on, notFound(err)
}

func (s *Store) SetDoNotDisturb(ctx context.Context, userID string, on bool) error {
	_, err := s.db.Exec(ctx, `UPDATE users SET dnd = $2 WHERE id = $1`, userID, on)
	return err
}
