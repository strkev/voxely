package store

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
)

// ── Groups ───────────────────────────────────────────────────────────────────
//
// A group is a room of kind "group" with a fixed member list (room_members).
// It is never purged for inactivity: it lives until its owner deletes it or
// the last member leaves. Roles:
//
//	owner  – everything, incl. naming admins and deleting the group (exactly one)
//	admin  – rename, add friends as members, remove plain members
//	member – enter the room, leave the group

const (
	RoleOwner  = "owner"
	RoleAdmin  = "admin"
	RoleMember = "member"

	KindGroup  = "group"
	KindDirect = "direct"

	MaxGroupMembers = 100
)

type GroupMember struct {
	ID          string    `json:"id"`
	Name        string    `json:"name"`
	AvatarColor string    `json:"avatarColor"`
	Role        string    `json:"role"`
	AddedAt     time.Time `json:"addedAt"`
	// Read up to this message (seq). Nil unless this member and the user the
	// group was loaded for both share read receipts.
	ReadSeq *int64 `json:"readSeq,omitempty"`
}

type Group struct {
	ID string `json:"id"`
	// Kind is "group", or "direct" for a 1:1 chat (see direct.go).
	Kind      string        `json:"kind"`
	Name      string        `json:"name"` // direct: the other one's name
	CreatedAt time.Time     `json:"createdAt"`
	Members   []GroupMember `json:"members"`
	// Of the user the group was loaded for:
	MyRole string `json:"myRole"`
	Notify bool   `json:"notify"`
	// Unread chat messages from others (in epochs the user can read), capped at MaxUnread.
	Unread int `json:"unread"`
	// Read up to this chat message (seq): the "New messages" line goes below it.
	LastReadSeq int64 `json:"lastReadSeq"`
	Pinned      bool  `json:"pinned"`
	// The user's own order on the dashboard; nil = not arranged yet.
	Position *int `json:"position"`
	// The chat's history is only on the members' devices (see heldchat.go).
	ZeroKnowledge bool `json:"zeroKnowledge"`
	// Messages wait here for this user's browser to store them, and how many
	// of those are unread (not in Unread).
	Held       bool `json:"held"`
	HeldUnread int  `json:"heldUnread"`
	// New messages are deleted after this many seconds; nil = never.
	ExpireAfter *int `json:"expireAfter"`
	// What the chat takes up on the server, and how much it may.
	StorageUsed  int64 `json:"storageUsed"`
	StorageLimit int64 `json:"storageLimit"`

	viewer string // the user it was loaded for
}

const (
	// MaxUnread caps the unread count (the badge shows "99+").
	MaxUnread = 100
	// MaxPinnedGroups is how many groups a user can pin to the top.
	MaxPinnedGroups = 3
)

// unreadSQL counts a member's unread messages from others in epochs they hold
// a key for (r = room, m = membership); held ones apart: the browser counts
// those it has stored itself.
func unreadSQL(held string) string {
	return `(SELECT count(*) FROM (
		SELECT 1 FROM chat_messages c
		JOIN chat_epoch_keys k ON k.room_id = c.room_id AND k.epoch = c.epoch AND k.user_id = m.user_id
		WHERE c.room_id = r.id AND c.seq > m.last_read_seq AND c.sender_id <> m.user_id AND c.deleted_at IS NULL
		  AND NOT c.silent AND ` + held + `
		LIMIT 100) x)`
}

// groupColumns matches scanGroup (r = rooms, m = the user's room_members row).
var groupColumns = `r.id, r.kind, CASE WHEN r.kind = 'direct' THEN COALESCE((
			SELECT u.name FROM room_members o JOIN users u ON u.id = o.user_id
			WHERE o.room_id = r.id AND o.user_id <> m.user_id), '') ELSE r.name END,
		r.created_at, m.role, m.notify, ` + unreadSQL("NOT c.held") + `, m.last_read_seq, m.pinned, m.position, r.zero_knowledge,
		EXISTS (SELECT 1 FROM chat_messages c
			JOIN chat_epoch_keys k ON k.room_id = c.room_id AND k.epoch = c.epoch AND k.user_id = m.user_id
			WHERE c.room_id = r.id AND c.held AND c.seq > m.stored_seq),
		` + unreadSQL("c.held AND c.seq > m.stored_seq") + `, r.expire_after, r.chat_bytes, m.user_id::text`

func scanGroup(row pgx.CollectableRow) (Group, error) {
	g := Group{StorageLimit: MaxChatBytes}
	err := row.Scan(&g.ID, &g.Kind, &g.Name, &g.CreatedAt, &g.MyRole, &g.Notify, &g.Unread, &g.LastReadSeq, &g.Pinned, &g.Position,
		&g.ZeroKnowledge, &g.Held, &g.HeldUnread, &g.ExpireAfter, &g.StorageUsed, &g.viewer)
	return g, err
}

// CreateGroup stores a new group with its owner and initial members.
func (s *Store) CreateGroup(ctx context.Context, id, name, ownerID string, memberIDs []string) error {
	return pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `INSERT INTO rooms (id, name, kind, created_by) VALUES ($1, $2, 'group', $3)`,
			id, name, ownerID); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO room_members (room_id, user_id, role) VALUES ($1, $2, 'owner')`,
			id, ownerID); err != nil {
			return err
		}
		for _, uid := range memberIDs {
			if uid == ownerID {
				continue
			}
			if _, err := tx.Exec(ctx, `INSERT INTO room_members (room_id, user_id) VALUES ($1, $2)
				ON CONFLICT DO NOTHING`, id, uid); err != nil {
				return err
			}
		}
		return nil
	})
}

// groupMembers returns the members of several rooms as viewerID sees them, by
// room. One query for all: the dashboard and every reconnect load all chats.
func (s *Store) groupMembers(ctx context.Context, roomIDs []string, viewerID string) (map[string][]GroupMember, error) {
	rows, err := s.db.Query(ctx, `
		SELECT m.room_id, u.id::text, u.name, u.avatar_color, m.role, m.added_at,
		       CASE WHEN u.read_receipts AND (SELECT read_receipts FROM users WHERE id = $2) THEN m.last_read_seq END
		FROM room_members m JOIN users u ON u.id = m.user_id
		WHERE m.room_id = ANY($1::text[])
		ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, lower(u.name)`, roomIDs, viewerID)
	if err != nil {
		return nil, err
	}
	members := make(map[string][]GroupMember, len(roomIDs))
	var room string
	var m GroupMember
	_, err = pgx.ForEachRow(rows, []any{&room, &m.ID, &m.Name, &m.AvatarColor, &m.Role, &m.AddedAt, &m.ReadSeq}, func() error {
		members[room] = append(members[room], m)
		return nil
	})
	return members, err
}

// GroupsForUser lists the groups a user belongs to, with all members.
func (s *Store) GroupsForUser(ctx context.Context, userID string) ([]Group, error) {
	return s.chatsForUser(ctx, `m.user_id = $1 AND r.kind = 'group'
		ORDER BY m.pinned DESC, m.position NULLS LAST, lower(r.name), r.created_at`, userID)
}

// chatsForUser lists rooms with members; where picks them (r, m as in groupColumns).
func (s *Store) chatsForUser(ctx context.Context, where string, args ...any) ([]Group, error) {
	rows, err := s.db.Query(ctx, `SELECT `+groupColumns+`
		FROM room_members m JOIN rooms r ON r.id = m.room_id WHERE `+where, args...)
	if err != nil {
		return nil, err
	}
	groups, err := pgx.CollectRows(rows, scanGroup)
	if err != nil {
		return nil, err
	}
	if len(groups) == 0 {
		return groups, nil
	}
	ids := make([]string, len(groups))
	for i := range groups {
		ids[i] = groups[i].ID
	}
	members, err := s.groupMembers(ctx, ids, groups[0].viewer) // where picks the rooms of one user
	if err != nil {
		return nil, err
	}
	for i := range groups {
		groups[i].Members = members[groups[i].ID]
	}
	return groups, nil
}

// GroupForUser loads one group as seen by a member. ErrNotFound if the room
// is not a group or the user is not a member.
func (s *Store) GroupForUser(ctx context.Context, roomID, userID string) (Group, error) {
	return s.chatForUser(ctx, `r.id = $1 AND m.user_id = $2 AND r.kind = 'group'`, roomID, userID)
}

// ChatForUser is GroupForUser for anything with a stored chat: a group, or a
// 1:1 chat while the two are friends.
func (s *Store) ChatForUser(ctx context.Context, roomID, userID string) (Group, error) {
	return s.chatForUser(ctx, `r.id = $1 AND m.user_id = $2 AND (r.kind = 'group' OR `+openDirect+`)`, roomID, userID)
}

func (s *Store) chatForUser(ctx context.Context, where string, args ...any) (Group, error) {
	groups, err := s.chatsForUser(ctx, where, args...)
	if err != nil {
		return Group{}, err
	}
	if len(groups) == 0 {
		return Group{}, ErrNotFound
	}
	return groups[0], nil
}

// GroupRole returns the user's role in a group, or ErrNotFound.
func (s *Store) GroupRole(ctx context.Context, roomID, userID string) (string, error) {
	var role string
	err := s.db.QueryRow(ctx, `SELECT role FROM room_members WHERE room_id = $1 AND user_id = $2`,
		roomID, userID).Scan(&role)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrNotFound
	}
	return role, err
}

// GroupMemberIDs returns all member ids; with notifyOnly, only those who want
// a push (someone enters the group room, a new chat message).
func (s *Store) GroupMemberIDs(ctx context.Context, roomID string, notifyOnly bool) ([]string, error) {
	rows, err := s.db.Query(ctx,
		`SELECT user_id::text FROM room_members WHERE room_id = $1 AND (NOT $2 OR notify)`, roomID, notifyOnly)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[string])
}

// AddGroupMember adds a plain member. ErrConflict if already a member,
// ErrLimit if the group is full.
func (s *Store) AddGroupMember(ctx context.Context, roomID, userID string) error {
	return pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		var n int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM room_members WHERE room_id = $1`, roomID).Scan(&n); err != nil {
			return err
		}
		if n >= MaxGroupMembers {
			return ErrLimit
		}
		tag, err := tx.Exec(ctx, `INSERT INTO room_members (room_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
			roomID, userID)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return ErrConflict
		}
		return nil
	})
}

// SetGroupRole switches a member between admin and member. The owner's role
// cannot be changed this way.
func (s *Store) SetGroupRole(ctx context.Context, roomID, userID, role string) error {
	if role != RoleAdmin && role != RoleMember {
		return ErrNoPermission
	}
	tag, err := s.db.Exec(ctx, `UPDATE room_members SET role = $3
		WHERE room_id = $1 AND user_id = $2 AND role <> 'owner'`, roomID, userID, role)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *Store) SetGroupNotify(ctx context.Context, roomID, userID string, notify bool) error {
	tag, err := s.db.Exec(ctx, `UPDATE room_members SET notify = $3 WHERE room_id = $1 AND user_id = $2`,
		roomID, userID, notify)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

// MarkGroupChatRead moves the member's read position forward (never back).
func (s *Store) MarkGroupChatRead(ctx context.Context, roomID, userID string, seq int64) error {
	tag, err := s.db.Exec(ctx, `UPDATE room_members SET last_read_seq = GREATEST(last_read_seq, $3)
		WHERE room_id = $1 AND user_id = $2`, roomID, userID, seq)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

// SetGroupLayout stores how a user arranges their groups: order lists group
// ids front to back, pinned the ones shown first (at most MaxPinnedGroups).
// Ids of groups the user is not in are ignored; groups not listed keep no
// position (they come after the arranged ones).
func (s *Store) SetGroupLayout(ctx context.Context, userID string, order, pinned []string) error {
	if len(pinned) > MaxPinnedGroups {
		return ErrLimit
	}
	return pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `UPDATE room_members SET pinned = false, position = NULL WHERE user_id = $1`, userID); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `
			UPDATE room_members m SET position = o.pos - 1
			FROM unnest($2::text[]) WITH ORDINALITY AS o(id, pos)
			WHERE m.user_id = $1 AND m.room_id = o.id`, userID, order); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `UPDATE room_members SET pinned = true WHERE user_id = $1 AND room_id = ANY($2::text[])`,
			userID, pinned)
		return err
	})
}

func (s *Store) RenameRoom(ctx context.Context, roomID, name string) error {
	_, err := s.db.Exec(ctx, `UPDATE rooms SET name = $2 WHERE id = $1`, roomID, name)
	return err
}

// RemoveGroupMember takes a user out of a group. If it was the owner, the
// longest-serving admin (else member) becomes owner. If nobody is left, the
// group is deleted; deleted reports that.
func (s *Store) RemoveGroupMember(ctx context.Context, roomID, userID string) (deleted bool, err error) {
	err = pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		var e error
		deleted, e = removeGroupMember(ctx, tx, roomID, userID)
		return e
	})
	return deleted, err
}

func removeGroupMember(ctx context.Context, tx pgx.Tx, roomID, userID string) (bool, error) {
	var role string
	err := tx.QueryRow(ctx, `DELETE FROM room_members WHERE room_id = $1 AND user_id = $2 RETURNING role`,
		roomID, userID).Scan(&role)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, ErrNotFound
	}
	if err != nil {
		return false, err
	}
	if role != RoleOwner {
		return false, nil
	}
	var heir string
	err = tx.QueryRow(ctx, `SELECT user_id::text FROM room_members WHERE room_id = $1
		ORDER BY (role = 'admin') DESC, added_at, user_id LIMIT 1`, roomID).Scan(&heir)
	if errors.Is(err, pgx.ErrNoRows) {
		_, err = tx.Exec(ctx, `DELETE FROM rooms WHERE id = $1`, roomID)
		return true, err
	}
	if err != nil {
		return false, err
	}
	_, err = tx.Exec(ctx, `UPDATE room_members SET role = 'owner' WHERE room_id = $1 AND user_id = $2`, roomID, heir)
	return false, err
}

// handOverGroups runs inside account deletion: every group the user owns
// gets a new owner (or is deleted when the user was its only member).
func handOverGroups(ctx context.Context, tx pgx.Tx, userID string) error {
	rows, err := tx.Query(ctx, `SELECT room_id FROM room_members WHERE user_id = $1 AND role = 'owner'`, userID)
	if err != nil {
		return err
	}
	owned, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return err
	}
	for _, roomID := range owned {
		if _, err := removeGroupMember(ctx, tx, roomID, userID); err != nil {
			return err
		}
	}
	return nil
}

// GroupMemberships lists the groups a user is in (for the data export).
type GroupMembership struct {
	RoomID string    `json:"roomId"`
	Name   string    `json:"name"`
	Role   string    `json:"role"`
	Since  time.Time `json:"since"`
}

func (s *Store) GroupMemberships(ctx context.Context, userID string) ([]GroupMembership, error) {
	rows, err := s.db.Query(ctx, `SELECT r.id, r.name, m.role, m.added_at
		FROM room_members m JOIN rooms r ON r.id = m.room_id WHERE m.user_id = $1 AND r.kind = 'group' ORDER BY m.added_at`, userID)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[GroupMembership])
}
