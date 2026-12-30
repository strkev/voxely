package realtime

import (
	"context"
	"log/slog"
	"time"

	"github.com/coder/websocket"
)

// ── Silent key leaders ───────────────────────────────────────────────────────
//
// The room key is handed out by one member only, the leader (who has been in
// the room longest). A leader that does not answer would keep everybody who
// joins waiting at "Securing your connection": a device that changed networks
// and left a dead connection behind (noticed by the ping after half a minute
// or more), or a frozen tab, whose browser keeps answering pings for good.
//
// So the hub, which sees that keys are sent but never what is in them, watches
// for the answer. A leader that stays silent is taken out of the room; the
// next one makes a new key for everybody. If the device was only slow, its
// client connects again by itself and joins as the newest member.

// defaultKeyTimeout is how long a leader has to hand out the key. A healthy
// one answers within a round trip.
const defaultKeyTimeout = 6 * time.Second

// SetKeyTimeout changes how long a key may take (tests). Must be called
// before the hub serves connections.
func (h *Hub) SetKeyTimeout(d time.Duration) { h.keyTimeout = d }

// leaderLocked picks the leader exactly like the clients do (room-keys.ts):
// earliest join in milliseconds, then the lowest connection id.
func (lr *liveRoom) leaderLocked() *Conn {
	var best *Conn
	for _, m := range lr.members {
		if best == nil || m.joinedAt.UnixMilli() < best.joinedAt.UnixMilli() ||
			(m.joinedAt.UnixMilli() == best.joinedAt.UnixMilli() && m.id < best.id) {
			best = m
		}
	}
	return best
}

// awaitKeyLocked starts waiting for the leader's key to reach c, which has
// just joined or asked for it. One wait per connection at a time.
func (h *Hub) awaitKeyLocked(c *Conn) {
	lr := h.rooms[c.roomID]
	if lr == nil || c.keyWait != nil {
		return
	}
	leader := lr.leaderLocked()
	if leader == c {
		return // makes the key itself
	}
	roomID := c.roomID
	c.keyWait = time.AfterFunc(h.keyTimeout, func() { h.keyOverdue(c, leader, roomID) })
}

// stopKeyWaitLocked ends the wait: the key was sent, or c left the room.
func (c *Conn) stopKeyWaitLocked() {
	if c.keyWait != nil {
		c.keyWait.Stop()
		c.keyWait = nil
	}
}

func (h *Hub) keyOverdue(c, leader *Conn, roomID string) {
	h.mu.Lock()
	if c.keyWait == nil || c.roomID != roomID {
		h.mu.Unlock()
		return
	}
	c.keyWait = nil
	if lr := h.rooms[roomID]; lr == nil || lr.leaderLocked() != leader {
		// Somebody else leads by now: they get the full time.
		h.awaitKeyLocked(c)
		h.mu.Unlock()
		return
	}
	h.mu.Unlock()

	slog.Info("key leader does not answer, replacing it", "room", roomID, "conn", leader.id)
	h.leaveRoom(context.Background(), leader)
	go leader.close(websocket.StatusTryAgainLater, "not responding")

	h.mu.Lock()
	h.awaitKeyLocked(c) // the next one may be silent too
	h.mu.Unlock()
}
