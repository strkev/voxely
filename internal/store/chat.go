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
	// ChatEditWindow is how long after sending a message can be edited.
	// Deleting has no limit.
	ChatEditWindow = 30 * time.Minute
	// MaxChatPins is how many messages a group can have pinned; pinning
	// another one unpins the oldest.
	MaxChatPins = 3
	// MaxChatResponse is the largest encrypted card response (a checklist
	// with items a member added is the biggest).
	MaxChatResponse = 8 << 10
	// MaxResponseCards is how many cards one responses request may ask for.
	MaxResponseCards = 100
	// MaxReaction is the largest encrypted emoji reaction.
	MaxReaction = 256
	// MaxReminderAhead is how far ahead a reminder may be set.
	MaxReminderAhead = 366 * 24 * time.Hour
	// MaxChatMentions is how many members one message can mention.
	MaxChatMentions = 20
)

var (
	// ErrEpochStale: the epoch is not the current one, or the members changed.
	ErrEpochStale = errors.New("chat epoch stale")
	// ErrMembersChanged: the keys of a new epoch do not match the members.
	ErrMembersChanged = errors.New("group members changed")
	// ErrNoAccountKeys: the account has no key pair yet (legacy login).
	ErrNoAccountKeys = errors.New("no account keys")
	// ErrNotSender: only the sender may edit or delete a message.
	ErrNotSender = errors.New("not the sender")
	// ErrEditWindow: the message is too old to be edited.
	ErrEditWindow = errors.New("edit window over")
	// ErrMessageHeld: the message is about to leave the server (zero
	// knowledge), so changes to it are sent as messages instead.
	ErrMessageHeld = errors.New("message held")
	// ErrMessageDeleted: a deleted message cannot be edited.
	ErrMessageDeleted = errors.New("message deleted")
	// ErrChatFull: the chat has reached MaxChatBytes.
	ErrChatFull = errors.New("chat full")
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
	ID         string     `json:"id"`
	Seq        int64      `json:"seq"`
	Epoch      int        `json:"epoch"`
	SenderID   string     `json:"senderId"`
	SenderName string     `json:"senderName"` // "" when the account was deleted
	CreatedAt  time.Time  `json:"createdAt"`
	Ciphertext []byte     `json:"ciphertext"` // nil once deleted
	EditedAt   *time.Time `json:"editedAt,omitempty"`
	DeletedAt  *time.Time `json:"deletedAt,omitempty"`
	PinnedAt   *time.Time `json:"pinnedAt,omitempty"`
	// Held: only here until every member has stored it (see heldchat.go).
	Held bool `json:"held,omitempty"`
	// Silent: a change to an earlier message or a notice, nothing to read.
	Silent bool `json:"silent,omitempty"`
	// ExpiresAt: deleted then, here and on the members' devices.
	ExpiresAt *time.Time `json:"expiresAt,omitempty"`
}

// chatMessageColumns matches ChatMessage field by field (m = chat_messages,
// u = users LEFT JOINed on the sender).
const chatMessageColumns = `m.id::text, m.seq, m.epoch, m.sender_id::text, COALESCE(u.name, ''), m.created_at, m.ciphertext, m.edited_at, m.deleted_at, m.pinned_at, m.held, m.silent, m.expires_at`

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

// NewChatMessage is an encrypted message as its sender's browser made it.
type NewChatMessage struct {
	ID         string
	Epoch      int
	Ciphertext []byte
	Silent     bool
	// ExpiresAt, for a silent message: goes no later than the message it changes.
	ExpiresAt *time.Time
	// notice: tells the members that something about the chat changed. It stays
	// when messages disappear, and fits into a full chat.
	notice bool
}

// PostChatMessage stores a message in the current epoch. The sender must be
// a member; ErrEpochStale if the epoch is not the current, valid one,
// ErrConflict if the id was used before.
func (s *Store) PostChatMessage(ctx context.Context, roomID, senderID string, n NewChatMessage) (ChatMessage, error) {
	var m ChatMessage
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		// No epoch is created while this message is checked, and messages of
		// a chat get their seq one after the other: whoever has stored the
		// chat up to seq n has not missed an earlier message still on its way.
		if _, err := tx.Exec(ctx, `SELECT 1 FROM rooms WHERE id = $1 FOR UPDATE`, roomID); err != nil {
			return err
		}
		if err := chatHasRoom(ctx, tx, roomID); err != nil {
			return err
		}
		var err error
		m, err = insertChatMessage(ctx, tx, roomID, senderID, n)
		return err
	})
	return m, err
}

// insertChatMessage needs the room's row lock.
func insertChatMessage(ctx context.Context, tx pgx.Tx, roomID, senderID string, n NewChatMessage) (ChatMessage, error) {
	var member bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM room_members WHERE room_id = $1 AND user_id = $2)`,
		roomID, senderID).Scan(&member); err != nil {
		return ChatMessage{}, err
	}
	if !member {
		return ChatMessage{}, ErrNotFound
	}
	latest, current, err := chatState(ctx, tx, roomID)
	if err != nil {
		return ChatMessage{}, err
	}
	if !current || n.Epoch != latest {
		return ChatMessage{}, ErrEpochStale
	}
	tag, err := tx.Exec(ctx, `
		INSERT INTO chat_messages (room_id, id, epoch, sender_id, ciphertext, silent, held, held_at, expires_at)
		SELECT $1, $2, $3, $4, $5, $6, zero_knowledge OR $6, CASE WHEN zero_knowledge OR $6 THEN now() END,
		       CASE WHEN NOT $7 THEN LEAST(now() + make_interval(secs => expire_after), CASE WHEN $6 THEN $8::timestamptz END) END
		FROM rooms WHERE id = $1
		ON CONFLICT (room_id, id) DO NOTHING`, roomID, n.ID, n.Epoch, senderID, n.Ciphertext, n.Silent, n.notice, n.ExpiresAt)
	if err != nil {
		return ChatMessage{}, err
	}
	if tag.RowsAffected() == 0 {
		return ChatMessage{}, ErrConflict
	}
	return chatMessage(ctx, tx, roomID, n.ID)
}

// ChatMessages returns up to `limit` messages before seq `before` (0 = the
// newest), newest first – only from epochs whose key userID holds, so a new
// member does not even see that older messages exist.
func (s *Store) ChatMessages(ctx context.Context, roomID, userID string, before int64, limit int) ([]ChatMessage, error) {
	if limit <= 0 || limit > ChatPageMax {
		limit = ChatPageMax
	}
	rows, err := s.db.Query(ctx, `
		SELECT `+chatMessageColumns+`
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

// EditChatMessage replaces the ciphertext of the sender's own message. Only
// within ChatEditWindow, and only while the message's epoch is still the
// current one: after a membership change the edit would be readable with a
// key that removed members still hold.
func (s *Store) EditChatMessage(ctx context.Context, roomID, senderID, id string, ciphertext []byte) (ChatMessage, error) {
	var m ChatMessage
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		// No epoch is created while this edit is checked.
		if err := lockRoom(ctx, tx, roomID); err != nil {
			return err
		}
		var (
			sender  string
			epoch   int
			expired bool
			deleted bool
			held    bool
		)
		// The database clock decides, the same one that set created_at.
		err := tx.QueryRow(ctx, `
			SELECT sender_id::text, epoch, created_at < now() - make_interval(secs => $3), deleted_at IS NOT NULL, held
			FROM chat_messages WHERE room_id = $1 AND id = $2 FOR UPDATE`, roomID, id, ChatEditWindow.Seconds()).Scan(&sender, &epoch, &expired, &deleted, &held)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		switch {
		case sender != senderID:
			return ErrNotSender
		case deleted:
			return ErrMessageDeleted
		case expired:
			return ErrEditWindow
		case held:
			return ErrMessageHeld
		}
		latest, current, err := chatState(ctx, tx, roomID)
		if err != nil {
			return err
		}
		if !current || epoch != latest {
			return ErrEpochStale
		}
		if err := chatHasRoom(ctx, tx, roomID); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE chat_messages SET ciphertext = $3, edited_at = now() WHERE room_id = $1 AND id = $2`,
			roomID, id, ciphertext); err != nil {
			return err
		}
		m, err = chatMessage(ctx, tx, roomID, id)
		return err
	})
	return m, err
}

// DeleteChatMessage removes the text of the sender's own message for good
// and leaves a tombstone. Deleting twice is not an error.
// wasPinned tells the caller to announce the changed pins.
func (s *Store) DeleteChatMessage(ctx context.Context, roomID, senderID, id string) (m ChatMessage, wasPinned bool, err error) {
	err = pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if err := lockRoom(ctx, tx, roomID); err != nil {
			return err
		}
		var sender string
		err := tx.QueryRow(ctx, `SELECT sender_id::text, pinned_at IS NOT NULL FROM chat_messages WHERE room_id = $1 AND id = $2 FOR UPDATE`,
			roomID, id).Scan(&sender, &wasPinned)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		if sender != senderID {
			return ErrNotSender
		}
		if _, err := tx.Exec(ctx, `
			UPDATE chat_messages SET ciphertext = NULL, edited_at = NULL, deleted_at = now(), pinned_at = NULL, pinned_by = NULL
			WHERE room_id = $1 AND id = $2 AND deleted_at IS NULL`, roomID, id); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM chat_card_responses WHERE room_id = $1 AND message_id = $2`, roomID, id); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM chat_reminders WHERE room_id = $1 AND message_id = $2`, roomID, id); err != nil {
			return err
		}
		m, err = chatMessage(ctx, tx, roomID, id)
		return err
	})
	return m, wasPinned, err
}

// PinChatMessage pins (or unpins) a message for the whole group. Any member
// may, but only a message they can read (an epoch whose key they hold) and
// that is not deleted. Beyond MaxChatPins the oldest pins are dropped.
func (s *Store) PinChatMessage(ctx context.Context, roomID, userID, id string, pin bool) error {
	return pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		// Serialises pins per group, so the limit holds.
		if _, err := tx.Exec(ctx, `SELECT 1 FROM rooms WHERE id = $1 FOR UPDATE`, roomID); err != nil {
			return err
		}
		var deleted, held bool
		err := tx.QueryRow(ctx, `
			SELECT m.deleted_at IS NOT NULL, m.held FROM chat_messages m
			JOIN chat_epoch_keys k ON k.room_id = m.room_id AND k.epoch = m.epoch AND k.user_id = $3
			WHERE m.room_id = $1 AND m.id = $2`, roomID, id, userID).Scan(&deleted, &held)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		if held {
			return ErrMessageHeld
		}
		if !pin {
			_, err := tx.Exec(ctx, `UPDATE chat_messages SET pinned_at = NULL, pinned_by = NULL WHERE room_id = $1 AND id = $2`, roomID, id)
			return err
		}
		if deleted {
			return ErrMessageDeleted
		}
		if _, err := tx.Exec(ctx, `UPDATE chat_messages SET pinned_at = now(), pinned_by = $3 WHERE room_id = $1 AND id = $2`,
			roomID, id, userID); err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `
			UPDATE chat_messages SET pinned_at = NULL, pinned_by = NULL
			WHERE room_id = $1 AND pinned_at IS NOT NULL AND id NOT IN (
				SELECT id FROM chat_messages WHERE room_id = $1 AND pinned_at IS NOT NULL
				ORDER BY pinned_at DESC, seq DESC LIMIT $2)`, roomID, MaxChatPins)
		return err
	})
}

// ChatResponse is one member's encrypted response to a card (a vote, an
// RSVP, ticked items, a random seed), or their emoji reaction to any message.
// Nil ciphertext: taken back.
type ChatResponse struct {
	MessageID  string    `json:"messageId"`
	UserID     string    `json:"userId"`
	Epoch      int       `json:"epoch"`
	Ciphertext []byte    `json:"ciphertext"`
	UpdatedAt  time.Time `json:"updatedAt"`
	Reaction   bool      `json:"reaction,omitempty"`
}

// RespondToCard stores (or with nil ciphertext, takes back) userID's
// response to a card. It is encrypted in the current epoch, so members
// removed since the card was sent cannot read it; the member must be able to
// read the card itself. The server cannot tell a card from another message:
// responses to anything else are simply ignored by the browsers. With
// reaction, it is their emoji reaction to the message instead.
func (s *Store) RespondToCard(ctx context.Context, roomID, userID, messageID string, epoch int, ciphertext []byte, reaction bool) (ChatResponse, error) {
	v := ChatResponse{MessageID: messageID, UserID: userID, Epoch: epoch, Ciphertext: ciphertext, Reaction: reaction}
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		// No epoch is created while this response is checked.
		if err := lockRoom(ctx, tx, roomID); err != nil {
			return err
		}
		if err := readableMessage(ctx, tx, roomID, userID, messageID); err != nil {
			return err
		}
		if ciphertext == nil {
			_, err := tx.Exec(ctx, `DELETE FROM chat_card_responses WHERE room_id = $1 AND message_id = $2 AND user_id = $3 AND reaction = $4`, roomID, messageID, userID, reaction)
			v.UpdatedAt = time.Now()
			return err
		}
		latest, current, err := chatState(ctx, tx, roomID)
		if err != nil {
			return err
		}
		if !current || epoch != latest {
			return ErrEpochStale
		}
		if err := chatHasRoom(ctx, tx, roomID); err != nil {
			return err
		}
		return tx.QueryRow(ctx, `
			INSERT INTO chat_card_responses (room_id, message_id, user_id, epoch, ciphertext, reaction) VALUES ($1, $2, $3, $4, $5, $6)
			ON CONFLICT (room_id, message_id, user_id, reaction) DO UPDATE SET epoch = $4, ciphertext = $5, updated_at = now()
			RETURNING updated_at`, roomID, messageID, userID, epoch, ciphertext, reaction).Scan(&v.UpdatedAt)
	})
	return v, err
}

// readableMessage: the message exists and stays here, is not deleted, and
// userID holds the key of its epoch (ErrNotFound, ErrMessageHeld or
// ErrMessageDeleted otherwise).
func readableMessage(ctx context.Context, tx pgx.Tx, roomID, userID, messageID string) error {
	var deleted, held bool
	err := tx.QueryRow(ctx, `
		SELECT m.deleted_at IS NOT NULL, m.held FROM chat_messages m
		JOIN chat_epoch_keys k ON k.room_id = m.room_id AND k.epoch = m.epoch AND k.user_id = $3
		WHERE m.room_id = $1 AND m.id = $2`, roomID, messageID, userID).Scan(&deleted, &held)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	switch {
	case deleted:
		return ErrMessageDeleted
	case held:
		return ErrMessageHeld
	}
	return nil
}

// CardResponses returns the responses and reactions to the given messages that
// userID can read: the message and the response both in epochs whose key they hold.
func (s *Store) CardResponses(ctx context.Context, roomID, userID string, messageIDs []string) ([]ChatResponse, error) {
	rows, err := s.db.Query(ctx, `
		SELECT v.message_id::text, v.user_id::text, v.epoch, v.ciphertext, v.updated_at, v.reaction
		FROM chat_card_responses v
		JOIN chat_messages m ON m.room_id = v.room_id AND m.id = v.message_id
		JOIN chat_epoch_keys km ON km.room_id = m.room_id AND km.epoch = m.epoch AND km.user_id = $2
		JOIN chat_epoch_keys kv ON kv.room_id = v.room_id AND kv.epoch = v.epoch AND kv.user_id = $2
		WHERE v.room_id = $1 AND v.message_id = ANY($3::uuid[]) AND m.deleted_at IS NULL
		ORDER BY v.updated_at`, roomID, userID, messageIDs)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[ChatResponse])
}

// ── Reminders (events, countdowns) ───────────────────────────────────────────

// ChatReminder is a member's reminder for a card.
type ChatReminder struct {
	MessageID string    `json:"messageId"`
	Kind      string    `json:"kind"`
	At        time.Time `json:"at"`
	Sent      bool      `json:"sent"`
}

// SetChatReminder asks for a reminder of a card at `at` (replacing an
// earlier one). Only for a message userID can read.
func (s *Store) SetChatReminder(ctx context.Context, roomID, userID, messageID, kind string, at time.Time) error {
	return pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if err := readableMessage(ctx, tx, roomID, userID, messageID); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `
			INSERT INTO chat_reminders (room_id, message_id, user_id, kind, at) VALUES ($1, $2, $3, $4, $5)
			ON CONFLICT (room_id, message_id, user_id) DO UPDATE SET kind = $4, at = $5, sent_at = NULL`,
			roomID, messageID, userID, kind, at)
		return err
	})
}

// DeleteChatReminder cancels a reminder (no error if there was none).
func (s *Store) DeleteChatReminder(ctx context.Context, roomID, userID, messageID string) error {
	_, err := s.db.Exec(ctx, `DELETE FROM chat_reminders WHERE room_id = $1 AND user_id = $2 AND message_id = $3`, roomID, userID, messageID)
	return err
}

// ChatReminders lists userID's reminders in a group.
func (s *Store) ChatReminders(ctx context.Context, roomID, userID string) ([]ChatReminder, error) {
	rows, err := s.db.Query(ctx, `
		SELECT message_id::text, kind, at, sent_at IS NOT NULL FROM chat_reminders
		WHERE room_id = $1 AND user_id = $2 ORDER BY at`, roomID, userID)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[ChatReminder])
}

// DueReminder is a reminder to deliver now.
type DueReminder struct {
	RoomID    string
	RoomName  string
	MessageID string
	UserID    string
	Kind      string
}

// TakeDueReminders marks up to `limit` due reminders as sent and returns
// them. Reminders of members who left are dropped; sent ones are kept a week
// (so the card still shows the bell), then removed.
func (s *Store) TakeDueReminders(ctx context.Context, limit int) ([]DueReminder, error) {
	if _, err := s.db.Exec(ctx, `
		DELETE FROM chat_reminders r
		WHERE (r.sent_at IS NOT NULL AND r.sent_at < now() - interval '7 days')
		   OR NOT EXISTS (SELECT 1 FROM room_members m WHERE m.room_id = r.room_id AND m.user_id = r.user_id)`); err != nil {
		return nil, err
	}
	rows, err := s.db.Query(ctx, `
		WITH due AS (
			SELECT room_id, message_id, user_id FROM chat_reminders
			WHERE sent_at IS NULL AND at <= now()
			ORDER BY at LIMIT $1 FOR UPDATE SKIP LOCKED)
		UPDATE chat_reminders r SET sent_at = now()
		FROM due, rooms ro
		WHERE r.room_id = due.room_id AND r.message_id = due.message_id AND r.user_id = due.user_id AND ro.id = r.room_id
		RETURNING r.room_id, CASE WHEN ro.kind = 'direct' THEN COALESCE((
				SELECT u.name FROM room_members o JOIN users u ON u.id = o.user_id
				WHERE o.room_id = ro.id AND o.user_id <> r.user_id), '') ELSE ro.name END, r.message_id::text, r.user_id::text, r.kind`, limit)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[DueReminder])
}

// ChatPins returns the group's pinned messages that userID can read, the
// most recently pinned first.
func (s *Store) ChatPins(ctx context.Context, roomID, userID string) ([]ChatMessage, error) {
	rows, err := s.db.Query(ctx, `
		SELECT `+chatMessageColumns+`
		FROM chat_messages m
		JOIN chat_epoch_keys k ON k.room_id = m.room_id AND k.epoch = m.epoch AND k.user_id = $2
		LEFT JOIN users u ON u.id = m.sender_id
		WHERE m.room_id = $1 AND m.pinned_at IS NOT NULL
		ORDER BY m.pinned_at DESC, m.seq DESC`, roomID, userID)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[ChatMessage])
}

func chatMessage(ctx context.Context, tx pgx.Tx, roomID, id string) (ChatMessage, error) {
	rows, err := tx.Query(ctx, `
		SELECT `+chatMessageColumns+`
		FROM chat_messages m LEFT JOIN users u ON u.id = m.sender_id
		WHERE m.room_id = $1 AND m.id = $2`, roomID, id)
	if err != nil {
		return ChatMessage{}, err
	}
	return pgx.CollectExactlyOneRow(rows, pgx.RowToStructByPos[ChatMessage])
}
