package realtime

import (
	"context"
	"log/slog"
	"time"

	"github.com/strkev/voxely/internal/push"
)

// ── Groups ───────────────────────────────────────────────────────────────────
//
// A group room works like any other room once someone is inside (same key
// exchange, same relay). The hub adds three things:
//   - who is in a group room right now, sent live to every member;
//   - a push to members who want it when the room goes from empty to busy;
//   - kicking a member out of the live room when they are removed.

// groupPushGap limits "someone is in <group>" pushes per group.
const groupPushGap = 10 * time.Minute

type groupPresence struct {
	RoomID       string   `json:"roomId"`
	Participants []string `json:"participants"`
}

// GroupParticipants returns the users currently in a group room. Invisible
// users are left out: being invisible means not being revealed anywhere.
func (h *Hub) GroupParticipants(roomID string) []string {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.groupParticipantsLocked(roomID)
}

func (h *Hub) groupParticipantsLocked(roomID string) []string {
	out := []string{}
	lr := h.rooms[roomID]
	if lr == nil {
		return out
	}
	seen := map[string]bool{}
	for _, m := range lr.members {
		if seen[m.userID] {
			continue
		}
		seen[m.userID] = true
		if h.status[m.userID] != StatusInvisible {
			out = append(out, m.userID)
		}
	}
	return out
}

// broadcastGroupPresence tells every online member who is in the group room.
func (h *Hub) broadcastGroupPresence(ctx context.Context, roomID string) {
	members, err := h.store.GroupMemberIDs(ctx, roomID, false)
	if err != nil {
		slog.Error("group members", "err", err)
		return
	}
	h.mu.Lock()
	msg := encode("group:presence", groupPresence{RoomID: roomID, Participants: h.groupParticipantsLocked(roomID)})
	for _, uid := range members {
		for c := range h.byUser[uid] {
			c.enqueue(msg)
		}
	}
	h.mu.Unlock()
}

// groupBecameActive sends a push to members who asked for it when the first
// person enters an empty group room. At most one push per group per
// groupPushGap, and none for invisible users.
func (h *Hub) groupBecameActive(ctx context.Context, roomID, roomName, joinerID, joinerName string) {
	if h.notifier == nil {
		return
	}
	h.mu.Lock()
	invisible := h.status[joinerID] == StatusInvisible
	last := h.groupPushAt[roomID]
	throttled := time.Since(last) < groupPushGap
	if !invisible && !throttled {
		h.groupPushAt[roomID] = time.Now()
	}
	h.mu.Unlock()
	if invisible || throttled {
		return
	}
	ids, err := h.store.GroupMemberIDs(ctx, roomID, true)
	if err != nil {
		slog.Error("group notify members", "err", err)
		return
	}
	for _, uid := range ids {
		if uid == joinerID {
			continue
		}
		h.NotifyIfOffline(uid, push.Message{
			Type: "group-active", Title: roomName, Body: joinerName + " is in the group room",
			Tag: "group-" + roomID, URL: "/room/" + roomID, TTL: 30 * time.Minute,
		})
	}
}

// RemoveFromRoom takes a user out of a live room (removed from a group, or
// the group was deleted). The remaining members see them leave, and the
// key leader rotates the room key, so nothing said afterwards can be read
// with the old key.
func (h *Hub) RemoveFromRoom(ctx context.Context, roomID, userID string) {
	h.mu.Lock()
	var victims []*Conn
	for c := range h.byUser[userID] {
		if c.roomID == roomID {
			victims = append(victims, c)
		}
	}
	h.mu.Unlock()
	for _, c := range victims {
		h.leaveRoom(ctx, c)
		c.emit("room:removed", map[string]string{"roomId": roomID})
	}
}

// GroupsChanged tells users to reload their group list.
func (h *Hub) GroupsChanged(userIDs ...string) {
	for _, uid := range userIDs {
		h.EmitToUser(uid, "groups:changed", nil)
	}
}

// RenameRoom updates the name of a live room (shown in invites and pushes).
func (h *Hub) RenameRoom(roomID, name string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if lr := h.rooms[roomID]; lr != nil {
		lr.name = name
	}
}

// ChatMessage delivers a stored (encrypted) group chat message to every
// connection of every member, the sender's other devices included.
func (h *Hub) ChatMessage(memberIDs []string, roomID string, msg any) {
	h.emitToUsers(memberIDs, "chat:message", map[string]any{"groupId": roomID, "message": msg})
}

// ChatEpoch tells members that a new chat epoch exists, so open chats fetch
// their key for it.
func (h *Hub) ChatEpoch(memberIDs []string, roomID string, epoch int) {
	h.emitToUsers(memberIDs, "chat:epoch", map[string]any{"groupId": roomID, "epoch": epoch})
}

// emitToUsers sends one event to all connections of the given users.
func (h *Hub) emitToUsers(userIDs []string, event string, data any) {
	msg := encode(event, data) // once, however many receivers
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, uid := range userIDs {
		for c := range h.byUser[uid] {
			c.enqueue(msg)
		}
	}
}
