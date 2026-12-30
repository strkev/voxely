package realtime

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/strkev/voxely/internal/auth"
	"github.com/strkev/voxely/internal/store"
	"github.com/strkev/voxely/internal/validate"
)

// ── Guests ───────────────────────────────────────────────────────────────────
//
// People without an account can be let into one call with a link created by
// someone who is in it. Links and guests exist only in this process' memory:
// nothing about a guest is ever written to the database (the admin panel's
// statistics are plain counts per day).
//
//   - A link admits one person, once, and only while the call is running.
//   - A guest may enter that one room and nothing else (see dispatch and
//     CheckRoomAccess). In a group that is the call only: the stored group
//     chat takes an account and a membership.
//   - The visit is over when the guest leaves, is removed, or everybody with
//     an account has left. Coming back takes a new link.
//
// Guests take part in the key exchange like everybody else, so the call stays
// end-to-end encrypted and the key rotates when they go.

const (
	// defaultGuestGrace is how long a guest may be outside the room (page reload,
	// lost connection), and how long a call survives without any member.
	defaultGuestGrace = 60 * time.Second
	guestLinkTTL      = 24 * time.Hour
	// maxGuestsPerRoom bounds open links and guests of a room together.
	maxGuestsPerRoom = 20
	guestColor       = "#6B7280"
)

var (
	ErrGuestLink  = errors.New("guest link not valid")
	ErrGuestLimit = errors.New("too many guests")
	ErrNotInRoom  = errors.New("not in the room")
)

type guestLink struct {
	roomID    string
	inviterID string
	inviter   string // display name, shown to the guest before joining
	expires   time.Time
}

type guest struct {
	user   store.PublicUser
	roomID string
	hash   string // hex SHA-256 of the session token
	timer  *time.Timer
}

// SetGuestGrace changes how long guests may be away (tests). Must be called
// before the hub serves connections.
func (h *Hub) SetGuestGrace(d time.Duration) { h.guestGrace = d }

// IsGuest reports whether the id belongs to a guest of a running call.
func (h *Hub) IsGuest(userID string) bool {
	_, ok := h.guestRoom(userID)
	return ok
}

func newGuestID() string {
	var b [16]byte
	_, _ = rand.Read(b[:])
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16])
}

// CreateGuestLink returns the secret of a new one-time link into roomID. The
// inviter must be in the room.
func (h *Hub) CreateGuestLink(inviter store.PublicUser, roomID string) (string, error) {
	token, hash := auth.NewSessionToken()
	h.mu.Lock()
	defer h.mu.Unlock()
	if !h.userInRoomLocked(inviter.ID, roomID) {
		return "", ErrNotInRoom
	}
	n := 0
	for k, l := range h.guestLinks {
		if time.Now().After(l.expires) {
			delete(h.guestLinks, k)
		} else if l.roomID == roomID {
			n++
		}
	}
	for _, g := range h.guests {
		if g.roomID == roomID {
			n++
		}
	}
	if n >= maxGuestsPerRoom {
		return "", ErrGuestLimit
	}
	h.guestLinks[hex.EncodeToString(hash)] = guestLink{roomID: roomID, inviterID: inviter.ID, inviter: inviter.Name, expires: time.Now().Add(guestLinkTTL)}
	return token, nil
}

// GuestLinkInviter reports who created a link that can still be used.
func (h *Hub) GuestLinkInviter(token string) (string, bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	l, ok := h.guestLinks[hex.EncodeToString(auth.HashToken(token))]
	return l.inviter, ok && time.Now().Before(l.expires)
}

// RedeemGuestLink uses up a link and starts the guest's visit. The name is
// marked as a guest's: accounts cannot contain parentheses, so nobody can
// pass for a registered user (or drop the mark).
func (h *Hub) RedeemGuestLink(token, name string) (user store.PublicUser, roomID, session string, err error) {
	session, hash := auth.NewSessionToken()
	key := hex.EncodeToString(auth.HashToken(token))
	h.mu.Lock()
	defer h.mu.Unlock()
	l, ok := h.guestLinks[key]
	if !ok || time.Now().After(l.expires) {
		return user, "", "", ErrGuestLink
	}
	delete(h.guestLinks, key)
	g := &guest{
		user:   store.PublicUser{ID: newGuestID(), Name: name + " (Guest)", AvatarColor: guestColor},
		roomID: l.roomID,
		hash:   hex.EncodeToString(hash),
	}
	h.guests[g.user.ID] = g
	h.armGuestTimerLocked(g)
	return g.user, g.roomID, session, nil
}

// GuestBySession finds the guest a session token belongs to.
func (h *Hub) GuestBySession(token string) (user store.PublicUser, roomID string, ok bool) {
	hash := hex.EncodeToString(auth.HashToken(token))
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, g := range h.guests { // only the guests of running calls
		if g.hash == hash {
			return g.user, g.roomID, true
		}
	}
	return store.PublicUser{}, "", false
}

// guestRoom returns the only room a guest may enter.
func (h *Hub) guestRoom(userID string) (string, bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	g, ok := h.guests[userID]
	if !ok {
		return "", false
	}
	return g.roomID, true
}

// armGuestTimerLocked ends the visit unless the guest is in the room by then.
func (h *Hub) armGuestTimerLocked(g *guest) {
	if g.timer != nil {
		g.timer.Stop()
	}
	id, roomID := g.user.ID, g.roomID
	g.timer = time.AfterFunc(h.guestGrace, func() {
		h.mu.Lock()
		inRoom := h.userInRoomLocked(id, roomID)
		h.mu.Unlock()
		if !inRoom {
			h.EndGuest(id, "left")
		}
	})
}

// RemoveGuest takes a guest out of the call. Anyone with an account who is in
// the room may do that.
func (h *Hub) RemoveGuest(byUserID, roomID, guestID string) error {
	h.mu.Lock()
	allowed := h.userInRoomLocked(byUserID, roomID)
	g := h.guests[guestID]
	found := g != nil && g.roomID == roomID
	h.mu.Unlock()
	if !allowed {
		return ErrNotInRoom
	}
	if !found {
		return store.ErrNotFound
	}
	h.EndGuest(guestID, "removed")
	return nil
}

// EndGuest ends a guest's visit: the session is forgotten, the connection
// closed and the media session ended. reason: left, removed or ended.
func (h *Hub) EndGuest(guestID, reason string) {
	h.mu.Lock()
	g := h.guests[guestID]
	if g == nil {
		h.mu.Unlock()
		return
	}
	delete(h.guests, guestID)
	if g.timer != nil {
		g.timer.Stop()
	}
	var conns []*Conn
	for c := range h.byUser[guestID] {
		conns = append(conns, c)
	}
	h.mu.Unlock()

	for _, c := range conns {
		c.emit("guest:ended", map[string]string{"reason": reason})
		h.leaveRoom(context.Background(), c)
		go func() {
			time.Sleep(100 * time.Millisecond) // let the reason arrive first
			c.close(StatusSessionEnded, "guest visit ended")
		}()
	}
	if h.mediaCtl == nil {
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		if err := h.mediaCtl.RemoveParticipant(ctx, g.roomID, guestID); err != nil {
			slog.Warn("remove guest from media", "room", g.roomID, "err", err)
		}
	}()
}

// GroupDeleted ends the visits of a deleted group's guests right away. Its
// members must have been taken out before.
func (h *Hub) GroupDeleted(roomID string) { h.endGuestsIfAlone(roomID) }

// endGuestsIfAlone ends the call for guests, and voids its unused links, when
// nobody with an account came back in time.
func (h *Hub) endGuestsIfAlone(roomID string) {
	h.mu.Lock()
	if h.membersInRoomLocked(roomID) {
		h.mu.Unlock()
		return
	}
	for k, l := range h.guestLinks {
		if l.roomID == roomID {
			delete(h.guestLinks, k)
		}
	}
	var ids []string
	for id, g := range h.guests {
		if g.roomID == roomID {
			ids = append(ids, id)
		}
	}
	h.mu.Unlock()
	for _, id := range ids {
		h.EndGuest(id, "ended")
	}
}

// membersInRoomLocked reports whether anyone with an account is in the room.
func (h *Hub) membersInRoomLocked(roomID string) bool {
	if lr := h.rooms[roomID]; lr != nil {
		for _, m := range lr.members {
			if !m.guest {
				return true
			}
		}
	}
	return false
}

// guestMayEnter is the whole access policy for guests.
func (h *Hub) guestMayEnter(ctx context.Context, allowedRoom, roomID string) (store.Room, error) {
	if !validate.RoomID(roomID) || roomID != allowedRoom {
		return store.Room{}, ErrNoAccess
	}
	return h.store.RoomByID(ctx, roomID)
}
