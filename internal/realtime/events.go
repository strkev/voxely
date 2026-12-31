package realtime

import (
	"context"
	"crypto/ecdh"
	"encoding/base64"
	"encoding/json"
	"errors"
	"log/slog"
	"strings"
	"time"

	"github.com/strkev/voxely/internal/push"
	"github.com/strkev/voxely/internal/store"
	"github.com/strkev/voxely/internal/validate"
)

// guestEvents is all a guest may send: the heartbeat, being in their room and the key exchange.
var guestEvents = map[string]bool{"ping": true, "room:join": true, "room:leave": true, "e2ee:key": true, "e2ee:request-key": true}

func (h *Hub) dispatch(ctx context.Context, c *Conn, msg inbound) {
	if c.guest && !guestEvents[msg.T] {
		return
	}
	switch msg.T {
	case "ping":
		// Browsers hide protocol pings from the page, so the client has its own
		// to notice a connection that died without a word (realtime.ts).
		c.emit("pong", nil)
	case "presence:request-sync":
		h.sendPresenceSnapshot(ctx, c)
	case "presence:set-status":
		var d struct{ Status Status }
		if json.Unmarshal(msg.D, &d) == nil {
			h.onSetStatus(ctx, c, d.Status)
		}
	case "friend:invite":
		var d struct{ FriendID, RoomID string }
		if json.Unmarshal(msg.D, &d) == nil {
			h.onInvite(ctx, c, d.FriendID, d.RoomID)
		}
	case "call:initiate":
		var d struct{ FriendID string }
		if json.Unmarshal(msg.D, &d) == nil {
			h.onCallInitiate(ctx, c, d.FriendID)
		}
	case "call:response":
		var d struct {
			CallerID string
			Accepted bool
		}
		if json.Unmarshal(msg.D, &d) == nil {
			h.AnswerCall(ctx, c.userID, c, d.CallerID, d.Accepted)
		}
	case "call:terminate":
		var d struct{ FriendID string }
		if json.Unmarshal(msg.D, &d) == nil {
			h.onCallTerminate(ctx, c, d.FriendID)
		}
	case "chat:typing":
		var d struct {
			GroupID string
			Typing  bool
		}
		if json.Unmarshal(msg.D, &d) == nil {
			h.onTyping(ctx, c, d.GroupID, d.Typing)
		}
	case "room:join":
		var d struct{ RoomID, PublicKey string }
		if json.Unmarshal(msg.D, &d) == nil {
			h.onRoomJoin(ctx, c, d.RoomID, d.PublicKey)
		}
	case "room:leave":
		h.leaveRoom(ctx, c)
	case "room:set-open":
		var d struct {
			RoomID string
			IsOpen bool
		}
		if json.Unmarshal(msg.D, &d) == nil {
			h.onSetOpen(ctx, c, d.RoomID, d.IsOpen)
		}
	case "e2ee:key":
		var d struct {
			To       string
			KeyIndex int
			Payload  string
		}
		if json.Unmarshal(msg.D, &d) == nil {
			h.onKey(c, d.To, d.KeyIndex, d.Payload)
		}
	case "e2ee:request-key":
		h.onKeyRequest(c)
	}
}

// ── Presence ─────────────────────────────────────────────────────────────────

func (h *Hub) onSetStatus(ctx context.Context, c *Conn, st Status) {
	if st != StatusOnline && st != StatusAway && st != StatusInvisible && st != StatusDND {
		return
	}
	h.mu.Lock()
	old := h.status[c.userID]
	h.status[c.userID] = st
	h.mu.Unlock()
	if (st == StatusDND) != (old == StatusDND) {
		if err := h.store.SetDoNotDisturb(ctx, c.userID, st == StatusDND); err != nil {
			slog.Error("save do not disturb", "err", err)
		}
	}

	switch {
	case st == StatusInvisible && old != StatusInvisible:
		h.emitToFriends(ctx, c.userID, "friend:offline", map[string]any{"userId": c.userID})
	case st != StatusInvisible && old == StatusInvisible:
		h.emitToFriends(ctx, c.userID, "friend:online", map[string]any{"userId": c.userID, "status": st})
	case st != StatusInvisible:
		h.emitToFriends(ctx, c.userID, "friend:status-changed", map[string]any{"userId": c.userID, "status": st})
	}
	h.EmitToUser(c.userID, "friend:status-changed", map[string]any{"userId": c.userID, "status": st})
	if (st == StatusInvisible) != (old == StatusInvisible) {
		h.broadcastOpenRooms(ctx, c.userID)
		if lr := h.currentRoom(c.userID); lr != nil && lr.kind == "group" {
			h.broadcastGroupPresence(ctx, lr.id)
		}
	}
}

// ── Invitations & calls ──────────────────────────────────────────────────────

func (h *Hub) areFriends(ctx context.Context, a, b string) bool {
	ids, err := h.friendIDs(ctx, a)
	if err != nil {
		return false
	}
	for _, id := range ids {
		if id == b {
			return true
		}
	}
	return false
}

// currentRoom returns the live room the user is in (any of their tabs).
func (h *Hub) currentRoom(userID string) *liveRoom {
	h.mu.Lock()
	defer h.mu.Unlock()
	for c := range h.byUser[userID] {
		if c.roomID != "" {
			return h.rooms[c.roomID]
		}
	}
	return nil
}

func (h *Hub) roomSnapshot(lr *liveRoom) (id, name, kind string, userIDs []string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	seen := map[string]bool{}
	for _, m := range lr.members {
		if !seen[m.userID] {
			seen[m.userID] = true
			userIDs = append(userIDs, m.userID)
		}
	}
	return lr.id, lr.name, lr.kind, userIDs
}

func (h *Hub) onInvite(ctx context.Context, c *Conn, friendID, roomID string) {
	if !validate.UUID(friendID) || !validate.RoomID(roomID) || !h.areFriends(ctx, c.userID, friendID) {
		return
	}
	// The inviter must actually be in the room they invite to.
	h.mu.Lock()
	inRoom := c.roomID == roomID
	lr := h.rooms[roomID]
	h.mu.Unlock()
	if !inRoom || lr == nil {
		return
	}
	_, name, kind, users := h.roomSnapshot(lr)
	if kind == "group" {
		// Only members can enter; inviting anyone else would lead nowhere.
		if _, err := h.store.GroupRole(ctx, roomID, friendID); err != nil {
			return
		}
	}
	if kind != "group" {
		// An invitation is the way in (room ids are not shared any more).
		if err := h.store.GrantRoomAccess(ctx, roomID, friendID); err != nil {
			slog.Error("grant room access", "err", err)
			return
		}
	}
	h.mu.Lock()
	fromName := c.name
	h.mu.Unlock()
	h.EmitToUser(friendID, "friend:invite-received", map[string]any{
		"fromUserId": c.userID, "fromUserName": fromName,
		"roomId": roomID, "roomName": name, "participantCount": len(users),
	})
	h.NotifyIfOffline(friendID, push.Message{
		Type: "invite", Title: fromName, Body: "invites you to " + name,
		Tag: "invite-" + roomID, URL: "/room/" + roomID, TTL: time.Hour,
	})
}

func (h *Hub) onCallInitiate(ctx context.Context, c *Conn, friendID string) {
	if !validate.UUID(friendID) || friendID == c.userID || !h.areFriends(ctx, c.userID, friendID) {
		return
	}
	h.mu.Lock()
	tooMany := len(h.pendingCalls) > 10000 // bounded; expired entries are pruned
	callerName := c.name
	h.mu.Unlock()
	if tooMany {
		return
	}
	// From a group room, only members can be pulled in: anyone else would
	// accept and then be refused at the door. The caller adds them first.
	if lr := h.currentRoom(c.userID); lr != nil && lr.kind == "group" {
		if _, err := h.store.GroupRole(ctx, lr.id, friendID); err != nil {
			c.emit("call:not-member", map[string]any{"friendId": friendID})
			return
		}
	}
	key := c.userID + "|" + friendID
	pc := pendingCall{deadline: time.Now().Add(callRingTimeout), callerName: callerName}

	// How the callee is reached. Invisible users are treated exactly like
	// offline users, so the caller cannot tell them apart.
	connected, visible := h.connection(friendID)
	via := "app"
	switch {
	case visible && h.doNotDisturb(friendID):
		via = "dnd" // friends see that status, so the caller may know
	case !visible:
		var devices int
		if !connected {
			devices = h.notify(friendID, push.Message{
				Type: "call", Title: callerName, Body: "Incoming call",
				Tag: "call-" + c.userID, URL: "/dashboard", CallerID: c.userID,
				TTL: callRingTimeout, Urgency: "high",
			})
			pc.pushed = devices > 0
		} else {
			// Invisible but here: report what an offline user would get.
			if subs, err := h.store.PushSubscriptions(ctx, friendID); err == nil {
				devices = len(subs)
			}
		}
		via = "push"
		if devices == 0 {
			via = "none"
		}
	}
	var err error
	if pc.callID, err = h.store.StartCall(ctx, c.userID, friendID); err != nil {
		slog.Error("save call", "err", err) // the call itself still works
	}
	c.emit("call:ringing", map[string]any{"friendId": friendID, "via": via})
	if via == "none" || via == "dnd" {
		h.finishCall(c.userID, friendID, pc, store.CallMissed)
		return
	}

	h.mu.Lock()
	h.pendingCalls[key] = pc
	h.mu.Unlock()
	if payload, err := h.incomingCallPayload(ctx, c.userID, friendID); err == nil {
		h.EmitToUser(friendID, "call:incoming", payload)
	}
	time.AfterFunc(callRingTimeout, func() { h.ringTimedOut(c.userID, friendID, pc.deadline) })
}

// incomingCallPayload describes a ringing call for the callee. If the caller
// is already in a private call, the callee gets access to it.
func (h *Hub) incomingCallPayload(ctx context.Context, callerID, calleeID string) (map[string]any, error) {
	caller, err := h.store.UserByID(ctx, callerID)
	if err != nil {
		return nil, err
	}
	var roomID any
	roomName := ""
	participants := []store.PublicUser{}
	if lr := h.currentRoom(callerID); lr != nil {
		id, name, kind, users := h.roomSnapshot(lr)
		roomID, roomName = id, name
		if kind == "call" {
			if err := h.store.GrantRoomAccess(ctx, id, calleeID); err != nil {
				return nil, err
			}
		}
		others := make([]string, 0, len(users))
		for _, u := range users {
			if u != callerID {
				others = append(others, u)
			}
		}
		if len(others) > 0 {
			if ps, err := h.store.PublicUsers(ctx, others); err == nil {
				participants = ps
			}
		}
	}
	return map[string]any{
		"caller":       caller.PublicUser,
		"roomId":       roomID,
		"roomName":     roomName,
		"participants": participants,
	}, nil
}

// replayPendingCalls lets a callee who opens the app (e.g. from the push
// notification) answer a call that is still ringing.
func (h *Hub) replayPendingCalls(ctx context.Context, c *Conn) {
	now := time.Now()
	var callers []string
	h.mu.Lock()
	for k, pc := range h.pendingCalls {
		caller, callee, ok := strings.Cut(k, "|")
		if ok && callee == c.userID && now.Before(pc.deadline) {
			callers = append(callers, caller)
		}
	}
	h.mu.Unlock()
	for _, caller := range callers {
		if payload, err := h.incomingCallPayload(ctx, caller, c.userID); err == nil {
			c.emit("call:incoming", payload)
		}
	}
}

// ringTimedOut ends a call nobody answered.
func (h *Hub) ringTimedOut(callerID, calleeID string, deadline time.Time) {
	key := callerID + "|" + calleeID
	h.mu.Lock()
	pc, ok := h.pendingCalls[key]
	if !ok || !pc.deadline.Equal(deadline) {
		h.mu.Unlock()
		return // answered, declined, cancelled or replaced by a newer call
	}
	delete(h.pendingCalls, key)
	h.mu.Unlock()
	h.EmitToUser(callerID, "call:unanswered", map[string]any{"friendId": calleeID})
	h.EmitToUser(calleeID, "call:terminated", map[string]any{"fromUserId": callerID})
	h.missedCall(calleeID, callerID, pc)
}

// finishCall records how a call ended and refreshes both sides' recent calls.
// It does not depend on the connection that ended the call.
func (h *Hub) finishCall(callerID, calleeID string, pc pendingCall, outcome string) {
	if pc.callID == 0 {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := h.store.FinishCall(ctx, pc.callID, outcome); err != nil {
		slog.Error("save call outcome", "err", err)
		return
	}
	h.CallsChanged(callerID, calleeID)
}

// CallsChanged tells the users' devices to reload their recent calls.
func (h *Hub) CallsChanged(userIDs ...string) {
	h.emitToUsers(userIDs, "calls:changed", nil)
}

// missedCall saves an unanswered call and replaces the ringing notification
// on the callee's devices.
func (h *Hub) missedCall(calleeID, callerID string, pc pendingCall) {
	h.finishCall(callerID, calleeID, pc, store.CallMissed)
	if pc.pushed {
		h.NotifyIfOffline(calleeID, push.Message{
			Type: "call-ended", Title: pc.callerName, Body: "Missed call",
			Tag: "call-" + callerID, URL: "/dashboard", TTL: 24 * time.Hour,
		})
	}
}

// takePendingCall consumes a ringing call from caller to callee. An expired
// one is left to ringTimedOut, which also records it as missed.
func (h *Hub) takePendingCall(caller, callee string) (pendingCall, bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	key := caller + "|" + callee
	pc, ok := h.pendingCalls[key]
	if !ok || !time.Now().Before(pc.deadline) {
		return pendingCall{}, false
	}
	delete(h.pendingCalls, key)
	return pc, true
}

// AnswerCall accepts or declines the call from callerID that rings for userID:
// from an open app (c), or from the buttons of the push notification, without
// a connection (c is nil). It returns the room to join, "" when declined, and
// false if nothing rings (any more).
func (h *Hub) AnswerCall(ctx context.Context, userID string, c *Conn, callerID string, accepted bool) (string, bool) {
	// Only a call that is actually ringing for this user can be answered –
	// otherwise any friend could pull the caller into a call or learn the
	// id of the room the caller is currently in.
	if !validate.UUID(callerID) {
		return "", false
	}
	pc, ok := h.takePendingCall(callerID, userID)
	if !ok {
		return "", false
	}
	outcome := store.CallDeclined
	if accepted {
		outcome = store.CallAnswered
	}
	h.finishCall(callerID, userID, pc, outcome)
	if !h.areFriends(ctx, userID, callerID) {
		return "", false
	}
	if accepted {
		// Both called each other: the other call is settled, too.
		if back, ok := h.takePendingCall(userID, callerID); ok {
			h.finishCall(userID, callerID, back, store.CallAnswered)
		}
	}
	// The call rang on all of the callee's devices: stop it on the others.
	h.emitToUserExcept(userID, c, "call:handled", map[string]any{"callerId": callerID, "accepted": accepted})
	if !accepted {
		h.EmitToUser(callerID, "call:rejected", map[string]any{"fromUserId": userID})
		return "", true
	}
	var roomID string
	if lr := h.currentRoom(callerID); lr != nil {
		id, _, kind, _ := h.roomSnapshot(lr)
		if kind != "group" {
			if err := h.store.GrantRoomAccess(ctx, id, userID); err != nil {
				return "", false
			}
		}
		roomID = id
	} else {
		// Fresh private call room with an explicit access list.
		roomID = validate.NewRoomID()
		creator := callerID
		if err := h.store.CreateRoom(ctx, store.Room{
			ID: roomID, Name: "Call", Kind: "call", CreatedBy: &creator,
		}, []string{callerID, userID}); err != nil {
			slog.Error("create call room", "err", err)
			return "", false
		}
	}
	payload := map[string]any{"roomId": roomID}
	h.EmitToUser(callerID, "call:accepted", payload)
	if c != nil {
		c.emit("call:accepted", payload)
	}
	return roomID, true
}

func (h *Hub) onCallTerminate(ctx context.Context, c *Conn, friendID string) {
	if !validate.UUID(friendID) || !h.areFriends(ctx, c.userID, friendID) {
		return
	}
	h.mu.Lock()
	outgoing, wasRinging := h.pendingCalls[c.userID+"|"+friendID]
	delete(h.pendingCalls, c.userID+"|"+friendID)
	incoming, wasCalled := h.pendingCalls[friendID+"|"+c.userID]
	delete(h.pendingCalls, friendID+"|"+c.userID)
	h.mu.Unlock()
	h.EmitToUser(friendID, "call:terminated", map[string]any{"fromUserId": c.userID})
	if wasRinging {
		h.missedCall(friendID, c.userID, outgoing)
	}
	if wasCalled {
		h.finishCall(friendID, c.userID, incoming, store.CallDeclined)
	}
}

// ── Rooms ────────────────────────────────────────────────────────────────────

type memberInfo struct {
	ConnID    string `json:"connId"`
	UserID    string `json:"userId"`
	Name      string `json:"name"`
	PublicKey string `json:"publicKey"`
	JoinedAt  int64  `json:"joinedAt"`
	Guest     bool   `json:"guest,omitempty"`
}

func memberOf(m *Conn) memberInfo {
	return memberInfo{ConnID: m.id, UserID: m.userID, Name: m.name, PublicKey: m.publicKey, JoinedAt: m.joinedAt.UnixMilli(), Guest: m.guest}
}

// validPublicKey accepts an uncompressed P-256 point (65 bytes, base64).
func validPublicKey(s string) bool {
	if len(s) > 200 {
		return false
	}
	b, err := base64.StdEncoding.DecodeString(s)
	if err != nil || len(b) != 65 || b[0] != 0x04 {
		return false
	}
	// Must be on the curve: nobody could wrap a key for it otherwise, which
	// would look like a silent leader (keywait.go).
	_, err = ecdh.P256().NewPublicKey(b)
	return err == nil
}

func (h *Hub) onRoomJoin(ctx context.Context, c *Conn, roomID, publicKey string) {
	if !validate.RoomID(roomID) || !validPublicKey(publicKey) {
		c.emit("room:error", map[string]string{"roomId": roomID, "code": "bad_request", "message": "Invalid call or key."})
		return
	}
	room, err := h.CheckRoomAccess(ctx, c.userID, roomID)
	if err != nil {
		code := "forbidden"
		if errors.Is(err, store.ErrNotFound) {
			code = "not_found"
		}
		c.emit("room:error", map[string]string{"roomId": roomID, "code": code, "message": "You cannot join this call."})
		return
	}

	h.leaveRoom(ctx, c) // a connection is in at most one room

	h.mu.Lock()
	lr := h.rooms[roomID]
	if lr == nil {
		lr = &liveRoom{id: room.ID, name: room.Name, kind: room.Kind}
		h.rooms[roomID] = lr
	}
	if lr.timer != nil {
		lr.timer.Stop()
		lr.timer = nil
	}
	if !c.guest && lr.guestTimer != nil {
		lr.guestTimer.Stop()
		lr.guestTimer = nil
	}
	c.roomID = roomID
	c.publicKey = publicKey
	c.joinedAt = time.Now()
	wasEmpty := !h.membersInRoomLocked(roomID)
	existing := make([]memberInfo, 0, len(lr.members))
	for _, m := range lr.members {
		existing = append(existing, memberOf(m))
	}
	lr.members = append(lr.members, c)
	joined := memberOf(c)
	others := append([]*Conn(nil), lr.members[:len(lr.members)-1]...)
	isOpen := lr.open
	h.awaitKeyLocked(c)
	h.mu.Unlock()

	c.emit("room:joined", map[string]any{
		"roomId": roomID, "roomName": room.Name, "kind": room.Kind,
		"isOpen": isOpen, "self": joined, "members": existing,
	})
	msg := encode("room:member-joined", joined)
	for _, m := range others {
		m.enqueue(msg)
	}

	_ = h.store.TouchRoom(ctx, roomID)
	if !c.guest {
		h.broadcastOpenRooms(ctx, c.userID)
	}
	if room.Kind == "group" && !c.guest {
		h.broadcastGroupPresence(ctx, roomID)
		if wasEmpty {
			h.mu.Lock()
			joinerName := c.name
			h.mu.Unlock()
			go h.groupBecameActive(context.WithoutCancel(ctx), roomID, room.Name, c.userID, joinerName)
		}
	}
}

func (h *Hub) leaveRoom(ctx context.Context, c *Conn) {
	h.mu.Lock()
	roomID := c.roomID
	lr := h.rooms[roomID]
	if roomID == "" || lr == nil {
		c.roomID = ""
		h.mu.Unlock()
		return
	}
	c.roomID = ""
	c.publicKey = ""
	c.stopKeyWaitLocked()
	for i, m := range lr.members {
		if m == c {
			lr.members = append(lr.members[:i], lr.members[i+1:]...)
			break
		}
	}
	remaining := append([]*Conn(nil), lr.members...)
	_, inMedia := h.media[roomID][c.userID]
	strayMedia := inMedia && !h.userInRoomLocked(c.userID, roomID)
	if len(lr.members) == 0 {
		lr.timer = time.AfterFunc(emptyRoomGrace, func() { h.reapRoom(roomID) })
	}
	if g := h.guests[c.userID]; g != nil && !h.userInRoomLocked(c.userID, roomID) {
		h.armGuestTimerLocked(g)
	}
	if !c.guest && !h.membersInRoomLocked(roomID) {
		if lr.guestTimer != nil {
			lr.guestTimer.Stop()
		}
		lr.guestTimer = time.AfterFunc(h.guestGrace, func() { h.endGuestsIfAlone(roomID) })
	}
	isGroup := lr.kind == "group" && !c.guest
	h.mu.Unlock()

	msg := encode("room:member-left", map[string]string{"connId": c.id, "userId": c.userID})
	for _, m := range remaining {
		m.enqueue(msg)
	}
	if strayMedia {
		// Left the room (or lost the connection) but still in the call.
		h.scheduleMediaCheck(roomID, c.userID)
	}
	if !c.guest {
		h.broadcastOpenRooms(ctx, c.userID)
	}
	if isGroup {
		h.broadcastGroupPresence(ctx, roomID)
	}
}

func (h *Hub) reapRoom(roomID string) {
	h.mu.Lock()
	lr := h.rooms[roomID]
	if lr == nil || len(lr.members) > 0 {
		h.mu.Unlock()
		return
	}
	delete(h.rooms, roomID)
	kind := lr.kind
	h.mu.Unlock()
	h.endStrayMedia(roomID)
	if kind == "call" {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if err := h.store.DeleteRoom(ctx, roomID); err != nil {
			slog.Error("delete call room", "err", err)
		}
	}
}

func (h *Hub) onSetOpen(ctx context.Context, c *Conn, roomID string, isOpen bool) {
	h.mu.Lock()
	lr := h.rooms[roomID]
	if c.roomID != roomID || lr == nil {
		h.mu.Unlock()
		c.emit("room:error", map[string]string{"roomId": roomID, "code": "forbidden", "message": "You are not in this call."})
		return
	}
	if lr.kind == "group" {
		// Only members may enter a group; "open to friends" does not apply.
		h.mu.Unlock()
		return
	}
	lr.open = isOpen
	members := append([]*Conn(nil), lr.members...)
	h.mu.Unlock()

	msg := encode("room:open-status", map[string]bool{"isOpen": isOpen})
	userIDs := []string{}
	seen := map[string]bool{}
	for _, m := range members {
		m.enqueue(msg)
		if !seen[m.userID] {
			seen[m.userID] = true
			userIDs = append(userIDs, m.userID)
		}
	}
	h.broadcastOpenRooms(ctx, userIDs...)
}

// ── E2EE key relay ───────────────────────────────────────────────────────────

// onKey forwards an opaque, recipient-wrapped room key to one member of the
// sender's room. The server cannot decrypt it.
func (h *Hub) onKey(c *Conn, to string, keyIndex int, payload string) {
	if len(payload) == 0 || len(payload) > 1024 || keyIndex < 0 || keyIndex > 1<<30 {
		return
	}
	h.mu.Lock()
	lr := h.rooms[c.roomID]
	var target *Conn
	if lr != nil {
		for _, m := range lr.members {
			if m.id == to {
				target = m
				break
			}
		}
		if target != nil && target != c && lr.leaderLocked() == c {
			target.stopKeyWaitLocked()
		}
	}
	h.mu.Unlock()
	if target == nil || target == c {
		return
	}
	target.emit("e2ee:key", map[string]any{"from": c.id, "keyIndex": keyIndex, "payload": payload})
}

// onKeyRequest asks the other members of the room to (re)send the current key.
func (h *Hub) onKeyRequest(c *Conn) {
	h.mu.Lock()
	lr := h.rooms[c.roomID]
	var others []*Conn
	if lr != nil {
		h.awaitKeyLocked(c)
		for _, m := range lr.members {
			if m != c {
				others = append(others, m)
			}
		}
	}
	h.mu.Unlock()
	msg := encode("e2ee:key-requested", map[string]string{"from": c.id})
	for _, m := range others {
		m.enqueue(msg)
	}
}
