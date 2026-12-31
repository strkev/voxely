package store

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
)

// ── Zero knowledge chats ─────────────────────────────────────────────────────
//
// In a zero knowledge chat the history lives on the members' devices. People
// are rarely online at the same time, so a message still passes through here:
// it is held, end-to-end encrypted like any other, until every member's
// browser has stored it, then the row is deleted.
//
// Each member has a position (stored_seq): held messages up to it are on one
// of their devices. Members who cannot read a message (joined later, or lost
// their keys with their password) are not waited for.
//
// Switching a chat on marks everything it has as held, also messages older
// than some positions. So positions start over with each switch (held_round),
// and one reported for an earlier round is ignored.
//
// Votes, pins and edits belong to a message row, which will be gone. In these
// chats they are sent as (encrypted, silent) messages of their own.

// ErrUnchanged: the chat already is in that mode.
var ErrUnchanged = errors.New("unchanged")

// HeldChat is a batch of held messages, oldest first, with the responses
// their cards got before the chat was switched.
type HeldChat struct {
	Messages  []ChatMessage  `json:"messages"`
	Responses []ChatResponse `json:"responses"`
	HasMore   bool           `json:"hasMore"`
	// Round these belong to: a browser that knows another one starts at 0.
	Round int `json:"round"`
}

// SetZeroKnowledge switches a chat. n is the encrypted notice about it for
// the members, made by the browser of whoever switched. Switching on marks
// everything stored so far as held, so it leaves the server too.
func (s *Store) SetZeroKnowledge(ctx context.Context, roomID, userID string, on bool, n NewChatMessage) (ChatMessage, error) {
	var m ChatMessage
	n.Silent, n.notice = true, true
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		var was bool
		if err := tx.QueryRow(ctx, `SELECT zero_knowledge FROM rooms WHERE id = $1 FOR UPDATE`, roomID).Scan(&was); err != nil {
			return notFound(err)
		}
		if was == on {
			return ErrUnchanged
		}
		if _, err := tx.Exec(ctx, `UPDATE rooms SET zero_knowledge = $2, held_round = held_round + $2::boolean::int WHERE id = $1`, roomID, on); err != nil {
			return err
		}
		if on {
			if _, err := tx.Exec(ctx, `UPDATE chat_messages SET held = true, held_at = now() WHERE room_id = $1 AND NOT held`, roomID); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `UPDATE room_members SET stored_seq = 0 WHERE room_id = $1`, roomID); err != nil {
				return err
			}
			// Reminders need a time the server knows.
			if _, err := tx.Exec(ctx, `DELETE FROM chat_reminders WHERE room_id = $1`, roomID); err != nil {
				return err
			}
		}
		var err error
		m, err = insertChatMessage(ctx, tx, roomID, userID, n)
		return err
	})
	return m, err
}

// HeldMessages returns held messages after seq `after` that userID can read.
// Ones they have stored before are included while they are still here, for
// their other devices.
func (s *Store) HeldMessages(ctx context.Context, roomID, userID string, after int64, limit int) (HeldChat, error) {
	h := HeldChat{Messages: []ChatMessage{}, Responses: []ChatResponse{}}
	// Read first: if the chat is switched right after, the caller's report is
	// for the old round and ignored.
	if err := s.db.QueryRow(ctx, `SELECT held_round FROM rooms WHERE id = $1`, roomID).Scan(&h.Round); err != nil {
		return h, notFound(err)
	}
	rows, err := s.db.Query(ctx, `
		SELECT `+chatMessageColumns+`
		FROM chat_messages m
		JOIN chat_epoch_keys k ON k.room_id = m.room_id AND k.epoch = m.epoch AND k.user_id = $2
		LEFT JOIN users u ON u.id = m.sender_id
		WHERE m.room_id = $1 AND m.held AND m.seq > $3
		ORDER BY m.seq LIMIT $4`, roomID, userID, after, limit)
	if err != nil {
		return h, err
	}
	if h.Messages, err = pgx.CollectRows(rows, pgx.RowToStructByPos[ChatMessage]); err != nil || len(h.Messages) == 0 {
		return h, err
	}
	h.HasMore = len(h.Messages) == limit
	ids := make([]string, 0, len(h.Messages))
	for _, m := range h.Messages {
		ids = append(ids, m.ID)
	}
	h.Responses, err = s.CardResponses(ctx, roomID, userID, ids)
	return h, err
}

// MarkStored records that userID's browser has stored the held messages up
// to seq, and deletes those everyone now has. Ignored for an earlier round.
func (s *Store) MarkStored(ctx context.Context, roomID, userID string, round int, seq int64) (deleted int64, err error) {
	err = pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		// One at a time, so the last one to store a message sees the others'
		// positions and deletes it.
		var current int
		if err := tx.QueryRow(ctx, `SELECT held_round FROM rooms WHERE id = $1 FOR UPDATE`, roomID).Scan(&current); err != nil {
			return notFound(err)
		}
		if round != current {
			return nil
		}
		// Not past the last held message: later ones are not stored yet.
		tag, err := tx.Exec(ctx, `UPDATE room_members SET stored_seq = GREATEST(stored_seq, LEAST($3,
				(SELECT COALESCE(max(seq), 0) FROM chat_messages WHERE room_id = $1 AND held)))
			WHERE room_id = $1 AND user_id = $2`, roomID, userID, seq)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return ErrNotFound
		}
		tag, err = tx.Exec(ctx, deliveredSQL+` AND c.room_id = $1`, roomID)
		deleted = tag.RowsAffected()
		return err
	})
	return deleted, err
}

// deliveredSQL deletes held messages that no member still waits for.
const deliveredSQL = `DELETE FROM chat_messages c WHERE c.held AND NOT EXISTS (
	SELECT 1 FROM room_members m
	JOIN chat_epoch_keys k ON k.room_id = m.room_id AND k.user_id = m.user_id AND k.epoch = c.epoch
	WHERE m.room_id = c.room_id AND m.stored_seq < c.seq)`

// PurgeDelivered deletes held messages everyone has whose last reader left
// instead of storing them (MarkStored does the rest right away).
func (s *Store) PurgeDelivered(ctx context.Context) (int64, error) {
	var total int64
	err := s.eachRoom(ctx, `SELECT DISTINCT room_id FROM chat_messages WHERE held`, func(tx pgx.Tx, roomID string) error {
		tag, err := tx.Exec(ctx, deliveredSQL+` AND c.room_id = $1`, roomID)
		total += tag.RowsAffected()
		return err
	})
	return total, err
}
