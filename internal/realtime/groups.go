package realtime

import (
	"context"
	"log/slog"
	"time"

	"github.com/strkev/voxely/internal/push"
	"github.com/strkev/voxely/internal/validate"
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

// chatPushGap limits "new message" pushes per group and member: a burst of
// messages rings once (later ones replace it, same tag).
const chatPushGap = 2 * time.Minute

type groupPresence struct {
	RoomID       string   `json:"roomId"`
	Participants []string `json:"participants"`
}

// GroupParticipants returns the members currently in a group room. Invisible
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
		if m.guest || seen[m.userID] {
			continue
		}
		seen[m.userID] = true
		if h.status[m.userID] != StatusInvisible {
			out = append(out, m.userID)
		}
	}
	return out
}

// broadcastGroupPresence tells every online member who is in the group call.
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
			Type: "group-active", Title: roomName, Body: joinerName + " is in the group call",
			Tag: "group-" + roomID, URL: "/room/" + roomID, TTL: 30 * time.Minute,
		})
	}
}

// RemoveFromRoom takes a user out of a live room (removed from a group, or
// the group was deleted). The remaining members see them leave, and the
// key leader rotates the room key, so nothing said afterwards can be read
// with the old key. Their unused guest links stop working too: otherwise they
// could come back as a guest.
func (h *Hub) RemoveFromRoom(ctx context.Context, roomID, userID string) {
	h.mu.Lock()
	for k, l := range h.guestLinks {
		if l.roomID == roomID && l.inviterID == userID {
			delete(h.guestLinks, k)
		}
	}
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

// ChatMessageUpdate delivers an edited or deleted group chat message (the new
// ciphertext, or a tombstone without one) to every member's connections.
func (h *Hub) ChatMessageUpdate(memberIDs []string, roomID string, msg any) {
	h.emitToUsers(memberIDs, "chat:update", map[string]any{"groupId": roomID, "message": msg})
}

// ChatPins tells members that the pinned messages changed; open chats fetch
// the list again.
func (h *Hub) ChatPins(memberIDs []string, roomID string) {
	h.emitToUsers(memberIDs, "chat:pins", map[string]any{"groupId": roomID})
}

// ChatReceipt tells the given members how far someone has read.
func (h *Hub) ChatReceipt(memberIDs []string, roomID, userID string, seq int64) {
	if len(memberIDs) > 0 {
		h.emitToUsers(memberIDs, "chat:receipt", map[string]any{"groupId": roomID, "userId": userID, "seq": seq})
	}
}

// ChatPurged: everything stored of a chat from before `before` was deleted.
func (h *Hub) ChatPurged(memberIDs []string, roomID string, before time.Time) {
	h.emitToUsers(memberIDs, "chat:purged", map[string]any{"groupId": roomID, "before": before})
}

// onTyping passes "is typing" on to the others in a stored chat. Not from
// invisible users: they are not revealed anywhere.
func (h *Hub) onTyping(ctx context.Context, c *Conn, roomID string, typing bool) {
	if !validate.RoomID(roomID) {
		return
	}
	if _, visible := h.connection(c.userID); !visible {
		return
	}
	peers, err := h.store.ChatPeers(ctx, roomID, c.userID)
	if err != nil {
		return
	}
	h.emitToUsers(peers, "chat:typing", map[string]any{"groupId": roomID, "userId": c.userID, "typing": typing})
}

// RunExpiry deletes messages whose time is up, every minute, and tells the
// members so their unread badges are right.
func (h *Hub) RunExpiry(ctx context.Context) {
	t := time.NewTicker(time.Minute)
	defer t.Stop()
	for {
		rooms, err := h.store.PurgeExpired(ctx)
		if err != nil && ctx.Err() == nil {
			slog.Error("purge expired messages", "err", err)
		}
		for _, id := range rooms {
			if members, err := h.store.GroupMemberIDs(ctx, id, false); err == nil {
				h.GroupsChanged(members...)
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// ChatResponse delivers a member's (encrypted) response to a card, or that it
// was taken back, to every member.
func (h *Hub) ChatResponse(memberIDs []string, roomID string, response any) {
	h.emitToUsers(memberIDs, "chat:response", map[string]any{"groupId": roomID, "response": response})
}

// RunReminders delivers due chat reminders (events, countdowns): an event to
// open apps and a push to every device. The card's text is end-to-end
// encrypted, so the push only names the group.
func (h *Hub) RunReminders(ctx context.Context) {
	t := time.NewTicker(10 * time.Second)
	defer t.Stop()
	for {
		due, err := h.store.TakeDueReminders(ctx, 200)
		if err != nil && ctx.Err() == nil {
			slog.Error("chat reminders", "err", err)
		}
		for _, r := range due {
			h.emitToUsers([]string{r.UserID}, "chat:reminder", map[string]any{
				"groupId": r.RoomID, "groupName": r.RoomName, "messageId": r.MessageID, "kind": r.Kind,
			})
			body := "An event starts soon"
			if r.Kind == "countdown" {
				body = "A countdown has ended"
			}
			// Pushed even with the app open (it may be a background tab); the
			// service worker shows nothing while Voxely has the focus.
			h.notify(r.UserID, push.Message{
				Type: "chat-reminder", Title: r.RoomName, Body: body,
				Tag: "reminder-" + r.MessageID, URL: "/dashboard?chat=" + r.RoomID,
				TTL: time.Hour, Urgency: "high",
			})
		}
		if len(due) == 200 {
			continue // more are due
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// ChatMessagePush notifies members who want it (and are not connected) that
// a new group chat message arrived. The text stays end-to-end encrypted, so
// the push only says who wrote. Throttled per member and group.
func (h *Hub) ChatMessagePush(recipients []string, roomID, title, body, senderID string) {
	if h.notifier == nil {
		return
	}
	now := time.Now()
	for _, uid := range recipients {
		if uid == senderID {
			continue
		}
		key := roomID + "/" + uid
		h.mu.Lock()
		throttled := now.Sub(h.chatPushAt[key]) < chatPushGap
		if !throttled {
			h.chatPushAt[key] = now
		}
		h.mu.Unlock()
		if throttled {
			continue
		}
		if h.NotifyIfOffline(uid, push.Message{
			Type: "group-message", Title: title, Body: body,
			Tag: "chat-" + roomID, URL: "/dashboard?chat=" + roomID, TTL: 6 * time.Hour,
		}) == 0 {
			// Not sent (online or no device): the next message may push again.
			h.mu.Lock()
			delete(h.chatPushAt, key)
			h.mu.Unlock()
		}
	}
}

// ChatMentionPush notifies members named with @ in a message, also when they
// muted the group: live in the app, else by push. Not throttled: a mention
// is meant for one person, and sending is rate limited.
func (h *Hub) ChatMentionPush(recipients []string, roomID, roomName, senderName string) {
	h.emitToUsers(recipients, "chat:mention", map[string]any{"groupId": roomID, "groupName": roomName, "senderName": senderName})
	if h.notifier == nil {
		return
	}
	for _, uid := range recipients {
		h.NotifyIfOffline(uid, push.Message{
			Type: "group-mention", Title: roomName, Body: senderName + " mentioned you",
			Tag: "mention-" + roomID, URL: "/dashboard?chat=" + roomID, TTL: 24 * time.Hour,
		})
	}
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
