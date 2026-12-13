package realtime

import (
	"context"
	"log/slog"
	"time"
)

// Media sessions as reported by LiveKit webhooks.
//
// The realtime hub decides who is in a room (membership and the key
// exchange run over the WebSocket); LiveKit only carries the media. The two
// can drift apart: a revoked session closes the WebSocket while the media
// connection keeps running, and a LiveKit token stays valid for hours, so it
// could be used again after its holder left the room. With webhooks enabled
// the hub knows who is connected to LiveKit and takes out anyone who is
// there without being in the room. Without webhooks nothing here runs.

// defaultMediaGrace is how long a media participant may be outside the hub
// room before being removed: long enough for a WebSocket reconnect (the
// client rejoins the room on its own), short enough to close the gap.
const defaultMediaGrace = 60 * time.Second

// MediaControl is the part of LiveKit's RoomService the hub needs.
type MediaControl interface {
	RemoveParticipant(ctx context.Context, room, identity string) error
	DeleteRoom(ctx context.Context, room string) error
}

// SetMediaControl lets the hub end media sessions that have no matching
// room membership. Must be called before the hub serves connections.
func (h *Hub) SetMediaControl(m MediaControl) { h.mediaCtl = m }

// MediaJoined records a participant LiveKit reports as connected.
func (h *Hub) MediaJoined(roomID, identity, sid string) {
	if roomID == "" || identity == "" {
		return
	}
	h.mu.Lock()
	ps := h.media[roomID]
	if ps == nil {
		ps = make(map[string]string)
		h.media[roomID] = ps
	}
	ps[identity] = sid
	inRoom := h.userInRoomLocked(identity, roomID)
	h.mu.Unlock()
	if !inRoom {
		h.scheduleMediaCheck(roomID, identity)
	}
}

// MediaLeft records a participant LiveKit reports as gone. A late "left"
// for an older session (different sid) does not remove a newer one.
func (h *Hub) MediaLeft(roomID, identity, sid string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	ps := h.media[roomID]
	if ps == nil {
		return
	}
	if cur, ok := ps[identity]; ok && (sid == "" || cur == "" || cur == sid) {
		delete(ps, identity)
	}
	if len(ps) == 0 {
		delete(h.media, roomID)
	}
}

// MediaRoomFinished forgets a LiveKit room that has ended.
func (h *Hub) MediaRoomFinished(roomID string) {
	h.mu.Lock()
	delete(h.media, roomID)
	h.mu.Unlock()
}

// InMedia reports whether LiveKit has reported identity as connected to roomID.
func (h *Hub) InMedia(roomID, identity string) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	_, ok := h.media[roomID][identity]
	return ok
}

func (h *Hub) scheduleMediaCheck(roomID, identity string) {
	if h.mediaCtl == nil {
		return
	}
	time.AfterFunc(h.mediaGrace, func() { h.enforceMedia(roomID, identity) })
}

// enforceMedia removes identity from the LiveKit room if it is still
// connected there but not (again) a member of the hub room.
func (h *Hub) enforceMedia(roomID, identity string) {
	h.mu.Lock()
	_, inMedia := h.media[roomID][identity]
	inRoom := h.userInRoomLocked(identity, roomID)
	h.mu.Unlock()
	if !inMedia || inRoom || h.mediaCtl == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	if err := h.mediaCtl.RemoveParticipant(ctx, roomID, identity); err != nil {
		slog.Warn("remove stray media participant", "room", roomID, "err", err)
		return
	}
	slog.Info("removed media participant without room membership", "room", roomID)
	h.MediaLeft(roomID, identity, "")
}

// endStrayMedia ends a LiveKit room whose hub room was reaped while LiveKit
// still reported participants in it.
func (h *Hub) endStrayMedia(roomID string) {
	h.mu.Lock()
	stray := len(h.media[roomID]) > 0
	delete(h.media, roomID)
	h.mu.Unlock()
	if !stray || h.mediaCtl == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	if err := h.mediaCtl.DeleteRoom(ctx, roomID); err != nil {
		slog.Warn("end stray media room", "room", roomID, "err", err)
	}
}
