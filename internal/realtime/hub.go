// Package realtime implements the WebSocket hub: presence, friend
// notifications, direct calls, room membership/access control and the relay
// for end-to-end encrypted room keys.
//
// The hub never sees a room key. Clients exchange room keys wrapped with
// ECDH-derived keys of the recipient (see web/src/lib/e2ee); the server only
// forwards opaque ciphertext between members of the same room.
package realtime

import (
	"context"
	"encoding/hex"
	"errors"
	"log/slog"
	"net/http"
	"sort"
	"sync"
	"time"

	"github.com/coder/websocket"

	"github.com/strkev/voxely/internal/push"
	"github.com/strkev/voxely/internal/ratelimit"
	"github.com/strkev/voxely/internal/store"
)

type Status string

const (
	StatusOnline    Status = "online"
	StatusAway      Status = "away"
	StatusInvisible Status = "invisible"
	// StatusDND: no ringing and no push. The only status that is kept when
	// the app is closed (users.dnd).
	StatusDND Status = "dnd"
)

// emptyRoomGrace is how long an empty room keeps its in-memory state
// (open flag) so that brief reconnects do not reset it.
const emptyRoomGrace = 60 * time.Second

// callRingTimeout bounds how long a direct call can be answered.
const callRingTimeout = 2 * time.Minute

type liveRoom struct {
	id      string
	name    string
	kind    string
	open    bool
	members []*Conn // in join order; members[0] is the key-distribution leader
	timer   *time.Timer
	// Runs while nobody with an account is inside; ends the call for guests.
	guestTimer *time.Timer
}

type Hub struct {
	store  *store.Store
	events *ratelimit.Limiter

	mu           sync.Mutex
	byUser       map[string]map[*Conn]struct{}
	status       map[string]Status
	rooms        map[string]*liveRoom
	friendCache  map[string][]string
	friendGen    uint64                 // bumped on every invalidation (see friendIDs)
	pendingCalls map[string]pendingCall // "caller|callee" → ringing call

	// Media sessions reported by LiveKit webhooks: room → identity → sid.
	media      map[string]map[string]string
	mediaCtl   MediaControl  // nil = never end media sessions
	mediaGrace time.Duration // see defaultMediaGrace

	notifier    Notifier // Web Push; nil when disabled
	originHosts []string

	groupPushAt map[string]time.Time // last "someone is in the group" push per group
	chatPushAt  map[string]time.Time // last "new message" push per group and member

	// People without an account, in memory only (see guests.go).
	guestLinks map[string]guestLink // hex token hash → link
	guests     map[string]*guest    // guest id → visit
	guestGrace time.Duration

	keyTimeout time.Duration // see keywait.go

	// Users who had the app open today (only the count leaves the hub).
	activeDay   string
	activeUsers map[string]struct{}
}

type pendingCall struct {
	deadline   time.Time
	pushed     bool // the callee was notified via Web Push
	callerName string
	callID     int64 // entry in the recent calls, 0 if it could not be saved
}

// Notifier delivers notifications to devices without an open connection
// (Web Push). Notify returns how many devices the message was sent to.
type Notifier interface {
	Notify(userID string, m push.Message) int
}

// SetNotifier enables push notifications for calls, invites and requests.
func (h *Hub) SetNotifier(n Notifier) { h.notifier = n }

func NewHub(st *store.Store, originHosts []string) *Hub {
	return &Hub{
		store:        st,
		events:       ratelimit.New(15, time.Second, 60),
		byUser:       make(map[string]map[*Conn]struct{}),
		status:       make(map[string]Status),
		rooms:        make(map[string]*liveRoom),
		friendCache:  make(map[string][]string),
		pendingCalls: make(map[string]pendingCall),
		media:        make(map[string]map[string]string),
		mediaGrace:   defaultMediaGrace,
		originHosts:  originHosts,
		groupPushAt:  make(map[string]time.Time),
		chatPushAt:   make(map[string]time.Time),
		guestLinks:   make(map[string]guestLink),
		guests:       make(map[string]*guest),
		guestGrace:   defaultGuestGrace,
		keyTimeout:   defaultKeyTimeout,
	}
}

// ── Connection lifecycle ─────────────────────────────────────────────────────

// Serve upgrades an already authenticated request to a WebSocket.
func (h *Hub) Serve(w http.ResponseWriter, r *http.Request, user store.PublicUser, sessionHash []byte) {
	h.serve(w, r, user, sessionHash, false)
}

// ServeGuest is Serve for a guest: no presence, no friends, one room.
func (h *Hub) ServeGuest(w http.ResponseWriter, r *http.Request, user store.PublicUser) {
	h.serve(w, r, user, nil, true)
}

func (h *Hub) serve(w http.ResponseWriter, r *http.Request, user store.PublicUser, sessionHash []byte, isGuest bool) {
	ws, err := websocket.Accept(w, r, &websocket.AcceptOptions{
		// Cross-site WebSocket hijacking protection: only our own origin.
		OriginPatterns: h.originHosts,
	})
	if err != nil {
		return
	}
	c := &Conn{
		id:          newConnID(),
		userID:      user.ID,
		guest:       isGuest,
		sessionHash: hex.EncodeToString(sessionHash),
		name:        user.Name,
		hub:         h,
		ws:          ws,
		send:        make(chan []byte, sendBuffer),
		done:        make(chan struct{}),
	}

	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()

	h.register(ctx, c)
	defer h.unregister(context.WithoutCancel(ctx), c)

	go c.writeLoop(ctx)
	c.readLoop(ctx)
	c.close(websocket.StatusNormalClosure, "")
}

func (h *Hub) register(ctx context.Context, c *Conn) {
	dnd := false
	h.mu.Lock()
	_, known := h.status[c.userID] // set by another of their connections
	h.mu.Unlock()
	if !known && !c.guest {
		var err error
		if dnd, err = h.store.DoNotDisturb(ctx, c.userID); err != nil {
			slog.Error("load do not disturb", "err", err)
		}
	}
	h.mu.Lock()
	set, ok := h.byUser[c.userID]
	if !ok {
		set = make(map[*Conn]struct{})
		h.byUser[c.userID] = set
	}
	first := len(set) == 0
	set[c] = struct{}{}
	if c.guest {
		h.mu.Unlock()
		return
	}
	if day := time.Now().Format(time.DateOnly); day != h.activeDay || h.activeUsers == nil {
		h.activeDay, h.activeUsers = day, make(map[string]struct{})
	}
	h.activeUsers[c.userID] = struct{}{}
	if _, ok := h.status[c.userID]; !ok {
		h.status[c.userID] = StatusOnline
		if dnd {
			h.status[c.userID] = StatusDND
		}
	}
	myStatus := h.status[c.userID]
	h.mu.Unlock()

	if err := h.store.TouchUserActive(ctx, c.userID); err != nil {
		slog.Debug("touch user active", "err", err)
	}
	h.sendPresenceSnapshot(ctx, c)
	h.replayPendingCalls(ctx, c)

	if first && myStatus != StatusInvisible {
		h.emitToFriends(ctx, c.userID, "friend:online", map[string]any{"userId": c.userID, "status": myStatus})
	}
}

func (h *Hub) unregister(ctx context.Context, c *Conn) {
	h.leaveRoom(ctx, c)

	h.mu.Lock()
	set := h.byUser[c.userID]
	delete(set, c)
	last := len(set) == 0
	wasInvisible := h.status[c.userID] == StatusInvisible
	if last {
		delete(h.byUser, c.userID)
		delete(h.status, c.userID)
		delete(h.friendCache, c.userID) // keep the cache bounded to online users
	}
	h.mu.Unlock()

	h.events.Reset(c.id)
	if last && !wasInvisible && !c.guest {
		h.emitToFriends(ctx, c.userID, "friend:offline", map[string]any{"userId": c.userID})
	}
}

func (h *Hub) sessionValid(ctx context.Context, c *Conn) bool {
	if c.guest {
		_, ok := h.guestRoom(c.userID)
		return ok
	}
	raw, err := hex.DecodeString(c.sessionHash)
	if err != nil {
		return false
	}
	_, err = h.store.SessionByHash(ctx, raw)
	return err == nil
}

// ── Public API used by HTTP handlers ─────────────────────────────────────────

// EmitToUser sends an event to all connections of a user.
func (h *Hub) EmitToUser(userID, event string, data any) {
	msg := encode(event, data)
	h.mu.Lock()
	defer h.mu.Unlock()
	for c := range h.byUser[userID] {
		c.enqueue(msg)
	}
}

// emitToUserExcept sends to every connection of the user except one.
func (h *Hub) emitToUserExcept(userID string, except *Conn, event string, data any) {
	msg := encode(event, data)
	h.mu.Lock()
	defer h.mu.Unlock()
	for c := range h.byUser[userID] {
		if c != except {
			c.enqueue(msg)
		}
	}
}

// connection reports whether the user has an open connection and whether
// they appear online to friends (not invisible).
func (h *Hub) connection(userID string) (connected, visible bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	connected = len(h.byUser[userID]) > 0
	return connected, connected && h.status[userID] != StatusInvisible
}

// NotifyIfOffline sends a push notification when the user has no open
// connection. It returns the number of devices notified.
func (h *Hub) NotifyIfOffline(userID string, m push.Message) int {
	if connected, _ := h.connection(userID); connected {
		return 0
	}
	return h.notify(userID, m)
}

// notify sends a push unless the user does not want to be disturbed.
func (h *Hub) notify(userID string, m push.Message) int {
	if h.notifier == nil || h.doNotDisturb(userID) {
		return 0
	}
	return h.notifier.Notify(userID, m)
}

func (h *Hub) doNotDisturb(userID string) bool {
	h.mu.Lock()
	st, ok := h.status[userID]
	h.mu.Unlock()
	if ok {
		return st == StatusDND
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	on, err := h.store.DoNotDisturb(ctx, userID)
	if err != nil && !errors.Is(err, store.ErrNotFound) {
		slog.Error("load do not disturb", "err", err)
	}
	return on
}

// ConnectedSessions returns the (hex) session hashes with an open connection.
func (h *Hub) ConnectedSessions(userID string) map[string]bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	out := map[string]bool{}
	for c := range h.byUser[userID] {
		out[c.sessionHash] = true
	}
	return out
}

// Presence returns the visible status of a user and whether they appear online.
func (h *Hub) Presence(userID string) (Status, bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	st := h.status[userID]
	return st, len(h.byUser[userID]) > 0 && st != StatusInvisible
}

// InvalidateFriends drops cached friend lists after friendship changes and
// refreshes presence/open-room information for the affected users.
func (h *Hub) InvalidateFriends(ctx context.Context, userIDs ...string) {
	h.mu.Lock()
	h.friendGen++
	for _, id := range userIDs {
		delete(h.friendCache, id)
	}
	h.mu.Unlock()
	h.broadcastOpenRooms(ctx, userIDs...)
}

// UserUpdated propagates a name change to live connections.
func (h *Hub) UserUpdated(u store.PublicUser) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for c := range h.byUser[u.ID] {
		c.name = u.Name
	}
}

// CloseSession disconnects all connections that belong to a session (logout).
func (h *Hub) CloseSession(sessionHash []byte) {
	hx := hex.EncodeToString(sessionHash)
	var victims []*Conn
	h.mu.Lock()
	for _, set := range h.byUser {
		for c := range set {
			if c.sessionHash == hx {
				victims = append(victims, c)
			}
		}
	}
	h.mu.Unlock()
	for _, c := range victims {
		c.emit("session:revoked", nil)
		go func() {
			time.Sleep(100 * time.Millisecond)
			c.close(StatusSessionEnded, "logged out")
		}()
	}
}

// CloseUser disconnects every connection of a user (account deletion,
// password change, admin action). keepSession may be nil.
func (h *Hub) CloseUser(userID string, keepSession []byte) {
	keep := ""
	if keepSession != nil {
		keep = hex.EncodeToString(keepSession)
	}
	var victims []*Conn
	h.mu.Lock()
	for c := range h.byUser[userID] {
		if c.sessionHash != keep {
			victims = append(victims, c)
		}
	}
	h.mu.Unlock()
	for _, c := range victims {
		c.emit("session:revoked", nil)
		go func() {
			time.Sleep(100 * time.Millisecond)
			c.close(StatusSessionEnded, "session revoked")
		}()
	}
}

// UserInRoom reports whether a user currently has a connection joined to roomID.
func (h *Hub) UserInRoom(userID, roomID string) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.userInRoomLocked(userID, roomID)
}

func (h *Hub) userInRoomLocked(userID, roomID string) bool {
	lr := h.rooms[roomID]
	if lr == nil {
		return false
	}
	for _, m := range lr.members {
		if m.userID == userID {
			return true
		}
	}
	return false
}

// ErrNoAccess is returned when a user may not enter a room.
var ErrNoAccess = errors.New("no access to room")

// CheckRoomAccess enforces the room access policy:
//   - groups: members only (and guests of a running call, see below);
//   - normal and call rooms: the creator, users on the access list (invited
//     or called in), or friends of a current participant while the room is
//     marked open. Knowing the room id alone is not enough: people with an
//     account reach each other through friends;
//   - guests: only the room their one-time link was for (see guests.go).
func (h *Hub) CheckRoomAccess(ctx context.Context, userID, roomID string) (store.Room, error) {
	if allowed, ok := h.guestRoom(userID); ok {
		return h.guestMayEnter(ctx, allowed, roomID)
	}
	room, err := h.store.RoomByID(ctx, roomID)
	if err != nil {
		return room, err
	}
	if room.Kind == "group" {
		if _, err := h.store.GroupRole(ctx, roomID, userID); err != nil {
			if errors.Is(err, store.ErrNotFound) {
				return room, ErrNoAccess
			}
			return room, err
		}
		return room, nil
	}
	if room.CreatedBy != nil && *room.CreatedBy == userID {
		return room, nil
	}
	ok, err := h.store.HasRoomAccess(ctx, roomID, userID)
	if err != nil || ok {
		return room, err
	}
	h.mu.Lock()
	lr := h.rooms[roomID]
	var memberIDs []string
	if lr != nil && lr.open {
		for _, m := range lr.members {
			memberIDs = append(memberIDs, m.userID)
		}
	}
	h.mu.Unlock()
	friends, err := h.friendIDs(ctx, userID)
	if err != nil {
		return room, err
	}
	for _, fid := range friends {
		for _, mid := range memberIDs {
			if fid == mid {
				return room, nil
			}
		}
	}
	return room, ErrNoAccess
}

// ── Friends helpers ──────────────────────────────────────────────────────────

func (h *Hub) friendIDs(ctx context.Context, userID string) ([]string, error) {
	h.mu.Lock()
	ids, ok := h.friendCache[userID]
	gen := h.friendGen
	h.mu.Unlock()
	if ok {
		return ids, nil
	}
	ids, err := h.store.FriendIDs(ctx, userID)
	if err != nil {
		return nil, err
	}
	h.mu.Lock()
	// Only cache if no friendship changed while we were reading; otherwise a
	// stale list (e.g. a just-removed friend) could stick in the cache.
	if h.friendGen == gen {
		h.friendCache[userID] = ids
	}
	h.mu.Unlock()
	return ids, nil
}

func (h *Hub) emitToFriends(ctx context.Context, userID, event string, data any) {
	ids, err := h.friendIDs(ctx, userID)
	if err != nil {
		slog.Error("load friends", "err", err)
		return
	}
	msg := encode(event, data)
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, fid := range ids {
		for c := range h.byUser[fid] {
			c.enqueue(msg)
		}
	}
}

type friendPresence struct {
	ID     string `json:"id"`
	Status Status `json:"status"`
}

func (h *Hub) sendPresenceSnapshot(ctx context.Context, c *Conn) {
	ids, err := h.friendIDs(ctx, c.userID)
	if err != nil {
		slog.Error("presence snapshot", "err", err)
		return
	}
	online := []friendPresence{}
	h.mu.Lock()
	for _, fid := range ids {
		st := h.status[fid]
		if len(h.byUser[fid]) > 0 && st != StatusInvisible {
			online = append(online, friendPresence{ID: fid, Status: st})
		}
	}
	my := h.status[c.userID]
	h.mu.Unlock()

	c.emit("friend:online-list", map[string]any{"users": online})
	c.emit("friend:status-changed", map[string]any{"userId": c.userID, "status": my})
	c.emit("friend:open-rooms-list", h.openRoomsFor(ctx, c.userID))
}

// ── Open rooms ───────────────────────────────────────────────────────────────

type openRoom struct {
	RoomID                string   `json:"roomId"`
	RoomName              string   `json:"roomName"`
	Participants          []string `json:"participants"`
	TotalParticipantCount int      `json:"totalParticipantCount"`
}

func (h *Hub) openRoomsFor(ctx context.Context, userID string) []openRoom {
	ids, err := h.friendIDs(ctx, userID)
	if err != nil {
		return []openRoom{}
	}
	friends := make(map[string]bool, len(ids))
	for _, id := range ids {
		friends[id] = true
	}
	out := []openRoom{}
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, lr := range h.rooms {
		// Group rooms are shown to their members in the group list instead.
		if !lr.open || lr.kind == "group" {
			continue
		}
		seen := map[string]bool{}
		var visibleFriends []string
		for _, m := range lr.members {
			if seen[m.userID] {
				continue
			}
			seen[m.userID] = true
			// Invisible users are never revealed, not even through rooms.
			if friends[m.userID] && h.status[m.userID] != StatusInvisible {
				visibleFriends = append(visibleFriends, m.userID)
			}
		}
		if len(visibleFriends) == 0 {
			continue
		}
		out = append(out, openRoom{
			RoomID: lr.id, RoomName: lr.name,
			Participants: visibleFriends, TotalParticipantCount: len(seen),
		})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].RoomName < out[j].RoomName })
	return out
}

// broadcastOpenRooms refreshes the open-room list for the given users and
// all of their friends.
func (h *Hub) broadcastOpenRooms(ctx context.Context, userIDs ...string) {
	targets := map[string]bool{}
	for _, uid := range userIDs {
		targets[uid] = true
		ids, err := h.friendIDs(ctx, uid)
		if err != nil {
			continue
		}
		for _, f := range ids {
			targets[f] = true
		}
	}
	for uid := range targets {
		h.mu.Lock()
		online := len(h.byUser[uid]) > 0
		h.mu.Unlock()
		if !online {
			continue
		}
		h.EmitToUser(uid, "friend:open-rooms-list", h.openRoomsFor(ctx, uid))
	}
}

// ── Statistics (admin panel) ─────────────────────────────────────────────────

// Snapshot is the current load of the realtime hub. It contains counts only,
// plus which users are online (for the admin user list).
type Snapshot struct {
	OnlineUsers  int `json:"onlineUsers"` // with an account
	Guests       int `json:"guests"`      // without one, connected right now
	Connections  int `json:"connections"`
	Rooms        int `json:"rooms"`
	InRooms      int `json:"inRooms"`
	RingingCalls int `json:"ringingCalls"`
	ActiveToday  int `json:"activeToday"`
	InMedia      int `json:"inMedia"` // connected to LiveKit (needs webhooks)

	Day    string          `json:"-"`
	Online map[string]bool `json:"-"`
}

func (h *Hub) Snapshot() Snapshot {
	h.mu.Lock()
	defer h.mu.Unlock()
	s := Snapshot{
		RingingCalls: len(h.pendingCalls),
		Day:          time.Now().Format(time.DateOnly),
		Online:       make(map[string]bool, len(h.byUser)),
	}
	for uid, conns := range h.byUser {
		s.Connections += len(conns)
		isGuest := false
		for c := range conns {
			isGuest = c.guest
			break
		}
		if isGuest {
			s.Guests++
			continue
		}
		s.OnlineUsers++
		s.Online[uid] = true
	}
	inRoom := make(map[string]struct{})
	for _, r := range h.rooms {
		if len(r.members) == 0 {
			continue
		}
		s.Rooms++
		for _, m := range r.members {
			inRoom[m.userID] = struct{}{}
		}
	}
	s.InRooms = len(inRoom)
	for _, ps := range h.media {
		s.InMedia += len(ps)
	}
	if h.activeDay == s.Day {
		s.ActiveToday = len(h.activeUsers)
	}
	return s
}

// ── Janitor ──────────────────────────────────────────────────────────────────

// RunJanitor periodically purges expired sessions, long-unused rooms and old calls.
func (h *Hub) RunJanitor(ctx context.Context) {
	t := time.NewTicker(time.Hour)
	defer t.Stop()
	for {
		if n, err := h.store.PurgeExpiredSessions(ctx); err == nil && n > 0 {
			slog.Info("purged expired sessions", "count", n)
		}
		if n, err := h.store.PurgeInactiveRooms(ctx, 30*24*time.Hour); err == nil && n > 0 {
			slog.Info("purged inactive rooms", "count", n)
		}
		if n, err := h.store.PurgeCalls(ctx, store.CallHistoryAge); err == nil && n > 0 {
			slog.Info("purged old calls", "count", n)
		}
		if n, err := h.store.PurgeClosedChats(ctx, store.ClosedChatAge); err == nil && n > 0 {
			slog.Info("purged closed 1:1 chats", "count", n)
		}
		if n, err := h.store.PurgeDelivered(ctx); err == nil && n > 0 {
			slog.Info("purged delivered messages", "count", n)
		}
		h.mu.Lock()
		for k, pc := range h.pendingCalls {
			if time.Now().After(pc.deadline) {
				delete(h.pendingCalls, k)
			}
		}
		h.mu.Unlock()
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}
