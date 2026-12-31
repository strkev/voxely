// Package store contains all SQL access. Every query is parameterised;
// no SQL is ever built from user input.
package store

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

var (
	ErrNotFound = errors.New("not found")
	ErrConflict = errors.New("conflict")
)

type Store struct {
	db *pgxpool.Pool
}

func New(db *pgxpool.Pool) *Store { return &Store{db: db} }

func (s *Store) Ping(ctx context.Context) error { return s.db.Ping(ctx) }

func isUniqueViolation(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505"
}

func notFound(err error) error {
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrNotFound
	}
	return err
}

// ── Users ────────────────────────────────────────────────────────────────────

// PublicUser is the only user representation ever sent to other users.
type PublicUser struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	AvatarColor string `json:"avatarColor"`
}

type User struct {
	PublicUser
	PasswordHash string
	// KDF is nil for legacy accounts whose browser still sends the password.
	KDF       *ClientKDF
	CreatedAt time.Time
	UpdatedAt time.Time
}

const userCols = `id::text, name, avatar_color, password_hash, kdf_salt, kdf_memory, kdf_time, kdf_threads, created_at, updated_at`

func scanUser(row pgx.Row) (User, error) {
	var u User
	var salt []byte
	var m, t, p *int32
	err := row.Scan(&u.ID, &u.Name, &u.AvatarColor, &u.PasswordHash, &salt, &m, &t, &p, &u.CreatedAt, &u.UpdatedAt)
	if err == nil && salt != nil && m != nil && t != nil && p != nil {
		u.KDF = &ClientKDF{Salt: salt, Memory: uint32(*m), Time: uint32(*t), Threads: uint8(*p)}
	}
	return u, notFound(err)
}

// CreateUser creates an account. creds is nil only for old browsers that
// still send the password itself (the account is upgraded on its next login).
func (s *Store) CreateUser(ctx context.Context, name, passwordHash string, creds *Credentials) (PublicUser, error) {
	u, err := scanUser(s.db.QueryRow(ctx,
		`INSERT INTO users (name, password_hash, kdf_salt, kdf_memory, kdf_time, kdf_threads, key_backup, account_ecdh_pub, account_sign_pub)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING `+userCols, append([]any{name, passwordHash}, creds.args()...)...))
	if isUniqueViolation(err) {
		return PublicUser{}, ErrConflict
	}
	return u.PublicUser, err
}

func (s *Store) UserByName(ctx context.Context, name string) (User, error) {
	return scanUser(s.db.QueryRow(ctx, `SELECT `+userCols+` FROM users WHERE lower(name) = lower($1)`, name))
}

func (s *Store) UserByID(ctx context.Context, id string) (User, error) {
	return scanUser(s.db.QueryRow(ctx, `SELECT `+userCols+` FROM users WHERE id = $1`, id))
}

func (s *Store) PublicUsers(ctx context.Context, ids []string) ([]PublicUser, error) {
	rows, err := s.db.Query(ctx,
		`SELECT id::text, name, avatar_color FROM users WHERE id = ANY($1::uuid[]) ORDER BY name`, ids)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[PublicUser])
}

type UserUpdate struct {
	Name         *string
	PasswordHash *string
	AvatarColor  *string
}

func (s *Store) UpdateUser(ctx context.Context, id string, upd UserUpdate) (PublicUser, error) {
	u, err := scanUser(s.db.QueryRow(ctx, `
		UPDATE users SET
			name          = COALESCE($2, name),
			password_hash = COALESCE($3, password_hash),
			avatar_color  = COALESCE($4, avatar_color),
			updated_at    = now()
		WHERE id = $1 RETURNING `+userCols, id, upd.Name, upd.PasswordHash, upd.AvatarColor))
	if isUniqueViolation(err) {
		return PublicUser{}, ErrConflict
	}
	return u.PublicUser, err
}

// DeleteUser removes an account and everything that belongs to it. Groups
// the user owns are handed to another member first (or deleted if empty).
func (s *Store) DeleteUser(ctx context.Context, id string) error {
	return pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if err := handOverGroups(ctx, tx, id); err != nil {
			return err
		}
		// Before the user goes: that would take only the direct_chats rows.
		if _, err := tx.Exec(ctx, `DELETE FROM rooms WHERE id IN (SELECT room_id FROM direct_chats WHERE $1 IN (user_a, user_b))`, id); err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, `DELETE FROM users WHERE id = $1`, id)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return ErrNotFound
		}
		return nil
	})
}

type UserListEntry struct {
	ID        string
	Name      string
	CreatedAt time.Time
	Sessions  int
	CanInvite bool
	InvitedBy *string
}

func (s *Store) ListUsers(ctx context.Context) ([]UserListEntry, error) {
	rows, err := s.db.Query(ctx, `
		SELECT u.id::text, u.name, u.created_at,
		       (SELECT count(*) FROM sessions s WHERE s.user_id = u.id AND s.expires_at > now())::int,
		       u.can_invite, i.name
		FROM users u LEFT JOIN users i ON i.id = u.invited_by ORDER BY u.created_at DESC`)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[UserListEntry])
}

// ── Sessions ─────────────────────────────────────────────────────────────────

func (s *Store) CreateSession(ctx context.Context, tokenHash []byte, userID string, expires time.Time, device string) error {
	_, err := s.db.Exec(ctx,
		`INSERT INTO sessions (token_hash, user_id, expires_at, device) VALUES ($1, $2, $3, $4)`,
		tokenHash, userID, expires, device)
	return err
}

type Session struct {
	User       PublicUser
	ExpiresAt  time.Time
	LastSeenAt time.Time
}

func (s *Store) SessionByHash(ctx context.Context, tokenHash []byte) (Session, error) {
	var ss Session
	err := s.db.QueryRow(ctx, `
		SELECT u.id::text, u.name, u.avatar_color, s.expires_at, s.last_seen_at
		FROM sessions s JOIN users u ON u.id = s.user_id
		WHERE s.token_hash = $1 AND s.expires_at > now()`, tokenHash).
		Scan(&ss.User.ID, &ss.User.Name, &ss.User.AvatarColor, &ss.ExpiresAt, &ss.LastSeenAt)
	return ss, notFound(err)
}

func (s *Store) TouchSession(ctx context.Context, tokenHash []byte, expires time.Time) error {
	_, err := s.db.Exec(ctx,
		`UPDATE sessions SET last_seen_at = now(), expires_at = $2 WHERE token_hash = $1`, tokenHash, expires)
	return err
}

func (s *Store) DeleteSession(ctx context.Context, tokenHash []byte) error {
	_, err := s.db.Exec(ctx, `DELETE FROM sessions WHERE token_hash = $1`, tokenHash)
	return err
}

// DeleteUserSessions revokes all sessions of a user except keepHash (may be nil).
func (s *Store) DeleteUserSessions(ctx context.Context, userID string, keepHash []byte) (int64, error) {
	tag, err := s.db.Exec(ctx,
		`DELETE FROM sessions WHERE user_id = $1 AND ($2::bytea IS NULL OR token_hash <> $2)`, userID, keepHash)
	return tag.RowsAffected(), err
}

func (s *Store) PurgeExpiredSessions(ctx context.Context) (int64, error) {
	tag, err := s.db.Exec(ctx, `DELETE FROM sessions WHERE expires_at <= now()`)
	return tag.RowsAffected(), err
}

// ── Friends ──────────────────────────────────────────────────────────────────

func (s *Store) FriendIDs(ctx context.Context, userID string) ([]string, error) {
	rows, err := s.db.Query(ctx, `SELECT friend_id::text FROM friendships WHERE user_id = $1`, userID)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[string])
}

func (s *Store) Friends(ctx context.Context, userID string) ([]PublicUser, error) {
	rows, err := s.db.Query(ctx, `
		SELECT u.id::text, u.name, u.avatar_color
		FROM friendships f JOIN users u ON u.id = f.friend_id
		WHERE f.user_id = $1 ORDER BY f.created_at DESC`, userID)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[PublicUser])
}

func (s *Store) AreFriends(ctx context.Context, a, b string) (bool, error) {
	var ok bool
	err := s.db.QueryRow(ctx,
		`SELECT EXISTS (SELECT 1 FROM friendships WHERE user_id = $1 AND friend_id = $2)`, a, b).Scan(&ok)
	return ok, err
}

// RemoveFriendship ends a friendship and closes the 1:1 chat.
func (s *Store) RemoveFriendship(ctx context.Context, a, b string) (removed bool, err error) {
	err = pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `
			DELETE FROM friendships WHERE (user_id = $1 AND friend_id = $2) OR (user_id = $2 AND friend_id = $1)`, a, b)
		if err != nil {
			return err
		}
		removed = tag.RowsAffected() > 0
		return setDirectChatClosed(ctx, tx, a, b, true)
	})
	return removed, err
}

type FriendRequest struct {
	ID         string      `json:"id"`
	SenderID   string      `json:"senderId"`
	ReceiverID string      `json:"receiverId"`
	CreatedAt  time.Time   `json:"createdAt"`
	Sender     *PublicUser `json:"sender,omitempty"`
	Receiver   *PublicUser `json:"receiver,omitempty"`
}

func (s *Store) RequestExistsBetween(ctx context.Context, a, b string) (bool, error) {
	var ok bool
	err := s.db.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM friend_requests
		WHERE (sender_id = $1 AND receiver_id = $2) OR (sender_id = $2 AND receiver_id = $1))`, a, b).Scan(&ok)
	return ok, err
}

func (s *Store) CreateRequest(ctx context.Context, senderID, receiverID string) (FriendRequest, error) {
	var r FriendRequest
	err := s.db.QueryRow(ctx, `INSERT INTO friend_requests (sender_id, receiver_id) VALUES ($1, $2)
		RETURNING id::text, sender_id::text, receiver_id::text, created_at`, senderID, receiverID).
		Scan(&r.ID, &r.SenderID, &r.ReceiverID, &r.CreatedAt)
	if isUniqueViolation(err) {
		return r, ErrConflict
	}
	return r, err
}

func (s *Store) RequestByID(ctx context.Context, id string) (FriendRequest, error) {
	var r FriendRequest
	err := s.db.QueryRow(ctx, `SELECT id::text, sender_id::text, receiver_id::text, created_at
		FROM friend_requests WHERE id = $1`, id).Scan(&r.ID, &r.SenderID, &r.ReceiverID, &r.CreatedAt)
	return r, notFound(err)
}

func (s *Store) DeleteRequest(ctx context.Context, id string) error {
	_, err := s.db.Exec(ctx, `DELETE FROM friend_requests WHERE id = $1`, id)
	return err
}

// IncomingRequests returns requests addressed to userID including the sender.
func (s *Store) IncomingRequests(ctx context.Context, userID string) ([]FriendRequest, error) {
	rows, err := s.db.Query(ctx, `
		SELECT r.id::text, r.sender_id::text, r.receiver_id::text, r.created_at, u.id::text, u.name, u.avatar_color
		FROM friend_requests r JOIN users u ON u.id = r.sender_id
		WHERE r.receiver_id = $1 ORDER BY r.created_at DESC`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []FriendRequest{}
	for rows.Next() {
		var r FriendRequest
		var u PublicUser
		if err := rows.Scan(&r.ID, &r.SenderID, &r.ReceiverID, &r.CreatedAt, &u.ID, &u.Name, &u.AvatarColor); err != nil {
			return nil, err
		}
		r.Sender = &u
		out = append(out, r)
	}
	return out, rows.Err()
}

// OutgoingRequests returns requests sent by userID including the receiver.
func (s *Store) OutgoingRequests(ctx context.Context, userID string) ([]FriendRequest, error) {
	rows, err := s.db.Query(ctx, `
		SELECT r.id::text, r.sender_id::text, r.receiver_id::text, r.created_at, u.id::text, u.name, u.avatar_color
		FROM friend_requests r JOIN users u ON u.id = r.receiver_id
		WHERE r.sender_id = $1 ORDER BY r.created_at DESC`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []FriendRequest{}
	for rows.Next() {
		var r FriendRequest
		var u PublicUser
		if err := rows.Scan(&r.ID, &r.SenderID, &r.ReceiverID, &r.CreatedAt, &u.ID, &u.Name, &u.AvatarColor); err != nil {
			return nil, err
		}
		r.Receiver = &u
		out = append(out, r)
	}
	return out, rows.Err()
}

// AcceptRequest atomically turns a request into a mutual friendship.
func (s *Store) AcceptRequest(ctx context.Context, r FriendRequest) error {
	return pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `DELETE FROM friend_requests WHERE id = $1`, r.ID)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return ErrNotFound
		}
		if _, err = tx.Exec(ctx, `INSERT INTO friendships (user_id, friend_id) VALUES ($1, $2), ($2, $1)
			ON CONFLICT DO NOTHING`, r.SenderID, r.ReceiverID); err != nil {
			return err
		}
		return setDirectChatClosed(ctx, tx, r.SenderID, r.ReceiverID, false)
	})
}

// ── Rooms ────────────────────────────────────────────────────────────────────

type Room struct {
	ID        string    `json:"id"`
	Name      string    `json:"name"`
	Kind      string    `json:"kind"`
	CreatedBy *string   `json:"-"`
	CreatedAt time.Time `json:"-"`
}

func (s *Store) CreateRoom(ctx context.Context, r Room, access []string) error {
	return pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `INSERT INTO rooms (id, name, kind, created_by) VALUES ($1, $2, $3, $4)`,
			r.ID, r.Name, r.Kind, r.CreatedBy); err != nil {
			return err
		}
		for _, uid := range access {
			if _, err := tx.Exec(ctx, `INSERT INTO room_access (room_id, user_id) VALUES ($1, $2)
				ON CONFLICT DO NOTHING`, r.ID, uid); err != nil {
				return err
			}
		}
		return nil
	})
}

func (s *Store) RoomByID(ctx context.Context, id string) (Room, error) {
	var r Room
	err := s.db.QueryRow(ctx, `SELECT id, name, kind, created_by::text, created_at FROM rooms WHERE id = $1`, id).
		Scan(&r.ID, &r.Name, &r.Kind, &r.CreatedBy, &r.CreatedAt)
	return r, notFound(err)
}

func (s *Store) HasRoomAccess(ctx context.Context, roomID, userID string) (bool, error) {
	var ok bool
	err := s.db.QueryRow(ctx,
		`SELECT EXISTS (SELECT 1 FROM room_access WHERE room_id = $1 AND user_id = $2)`, roomID, userID).Scan(&ok)
	return ok, err
}

func (s *Store) GrantRoomAccess(ctx context.Context, roomID, userID string) error {
	_, err := s.db.Exec(ctx, `INSERT INTO room_access (room_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
		roomID, userID)
	return err
}

func (s *Store) TouchRoom(ctx context.Context, id string) error {
	_, err := s.db.Exec(ctx, `UPDATE rooms SET last_active_at = now() WHERE id = $1`, id)
	return err
}

func (s *Store) DeleteRoom(ctx context.Context, id string) error {
	_, err := s.db.Exec(ctx, `DELETE FROM rooms WHERE id = $1`, id)
	return err
}

// PurgeInactiveRooms removes rooms that have not been used for maxAge
// (call rooms are removed by the realtime hub as soon as they are empty).
// Groups are never purged: they live until deleted or left by everyone.
func (s *Store) PurgeInactiveRooms(ctx context.Context, maxAge time.Duration) (int64, error) {
	tag, err := s.db.Exec(ctx, `DELETE FROM rooms WHERE kind IN ('room', 'call') AND last_active_at < now() - make_interval(secs => $1)`,
		maxAge.Seconds())
	return tag.RowsAffected(), err
}

// ── Data export (DSGVO Art. 15) ──────────────────────────────────────────────

type Export struct {
	ExportedAt   time.Time         `json:"exportedAt"`
	Note         string            `json:"note"`
	Profile      map[string]any    `json:"profile"`
	Friends      []PublicUser      `json:"friends"`
	Incoming     []FriendRequest   `json:"friendRequestsReceived"`
	Outgoing     []FriendRequest   `json:"friendRequestsSent"`
	RoomsCreated []Room            `json:"roomsCreated"`
	Groups       []GroupMembership `json:"groups"`
	DirectChats  []DirectChat      `json:"directChats"`
	Calls        []Call            `json:"calls"`
	Sessions     []map[string]any  `json:"sessions"`
	Invites      []Invite          `json:"invitesCreated"`
}

func (s *Store) ExportUser(ctx context.Context, id string) (Export, error) {
	u, err := s.UserByID(ctx, id)
	if err != nil {
		return Export{}, err
	}
	ex := Export{
		ExportedAt: time.Now().UTC(),
		Note:       "Datenauskunft gemäß DSGVO Art. 15. Medien, Dateien und Chats in Räumen und Anrufen werden Ende-zu-Ende-verschlüsselt übertragen und nicht gespeichert. Einzel- und Gruppenchats sind nur Ende-zu-Ende-verschlüsselt gespeichert und für den Betreiber nicht lesbar, mit Zero Knowledge nur bis zur Zustellung.",
		Profile: map[string]any{
			"id": u.ID, "name": u.Name, "avatarColor": u.AvatarColor,
			"createdAt": u.CreatedAt, "updatedAt": u.UpdatedAt,
		},
	}
	receipts, err := s.ReadReceipts(ctx, id)
	if err != nil {
		return ex, err
	}
	dnd, err := s.DoNotDisturb(ctx, id)
	if err != nil {
		return ex, err
	}
	ex.Profile["readReceipts"], ex.Profile["doNotDisturb"] = receipts, dnd
	if ex.Friends, err = s.Friends(ctx, id); err != nil {
		return ex, err
	}
	if ex.Incoming, err = s.IncomingRequests(ctx, id); err != nil {
		return ex, err
	}
	if ex.Outgoing, err = s.OutgoingRequests(ctx, id); err != nil {
		return ex, err
	}
	rows, err := s.db.Query(ctx, `SELECT id, name, kind, created_by::text, created_at FROM rooms WHERE created_by = $1`, id)
	if err != nil {
		return ex, err
	}
	ex.RoomsCreated, err = pgx.CollectRows(rows, pgx.RowToStructByPos[Room])
	if err != nil {
		return ex, err
	}
	if ex.Groups, err = s.GroupMemberships(ctx, id); err != nil {
		return ex, err
	}
	if ex.DirectChats, err = s.DirectChats(ctx, id); err != nil {
		return ex, err
	}
	if ex.Calls, err = s.calls(ctx, id, true, 100_000); err != nil {
		return ex, err
	}
	var invitedBy *string
	if err := s.db.QueryRow(ctx, `SELECT i.name FROM users u LEFT JOIN users i ON i.id = u.invited_by WHERE u.id = $1`, id).Scan(&invitedBy); err != nil {
		return ex, err
	}
	ex.Profile["invitedBy"] = invitedBy
	if ex.Invites, err = s.Invites(ctx, id); err != nil {
		return ex, err
	}
	srows, err := s.db.Query(ctx, `SELECT created_at, last_seen_at, expires_at, device FROM sessions WHERE user_id = $1`, id)
	if err != nil {
		return ex, err
	}
	defer srows.Close()
	ex.Sessions = []map[string]any{}
	for srows.Next() {
		var c, l, e time.Time
		var d string
		if err := srows.Scan(&c, &l, &e, &d); err != nil {
			return ex, err
		}
		ex.Sessions = append(ex.Sessions, map[string]any{"device": d, "createdAt": c, "lastSeenAt": l, "expiresAt": e})
	}
	return ex, srows.Err()
}
