package realtime

import (
	"context"
	"sync"
	"testing"
	"time"
)

type fakeMedia struct {
	mu      sync.Mutex
	removed []string
	deleted []string
}

func (f *fakeMedia) RemoveParticipant(_ context.Context, room, identity string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.removed = append(f.removed, room+"/"+identity)
	return nil
}

func (f *fakeMedia) DeleteRoom(_ context.Context, room string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.deleted = append(f.deleted, room)
	return nil
}

func (f *fakeMedia) snapshot() (removed, deleted []string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.removed...), append([]string(nil), f.deleted...)
}

func testHub(grace time.Duration) (*Hub, *fakeMedia) {
	h := NewHub(nil, nil)
	f := &fakeMedia{}
	h.SetMediaControl(f)
	h.mediaGrace = grace
	return h, f
}

// putInRoom adds a connection to the hub room without the store-backed join.
func putInRoom(h *Hub, roomID, userID string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	c := &Conn{id: userID + "-conn", userID: userID, roomID: roomID}
	lr := h.rooms[roomID]
	if lr == nil {
		lr = &liveRoom{id: roomID, kind: "room"}
		h.rooms[roomID] = lr
	}
	lr.members = append(lr.members, c)
}

func TestMediaWithoutMembershipIsRemoved(t *testing.T) {
	h, f := testHub(20 * time.Millisecond)
	h.MediaJoined("room1", "stranger", "PA_1")
	time.Sleep(100 * time.Millisecond)
	removed, _ := f.snapshot()
	if len(removed) != 1 || removed[0] != "room1/stranger" {
		t.Fatalf("removed %v", removed)
	}
	if h.InMedia("room1", "stranger") {
		t.Fatal("still tracked after removal")
	}
}

func TestMediaWithMembershipStays(t *testing.T) {
	h, f := testHub(20 * time.Millisecond)
	putInRoom(h, "room1", "member")
	h.MediaJoined("room1", "member", "PA_1")
	time.Sleep(100 * time.Millisecond)
	if removed, _ := f.snapshot(); len(removed) != 0 {
		t.Fatalf("member removed: %v", removed)
	}
	if !h.InMedia("room1", "member") || h.Snapshot().InMedia != 1 {
		t.Fatal("member not tracked")
	}
}

func TestMediaRejoinWithinGraceStays(t *testing.T) {
	h, f := testHub(50 * time.Millisecond)
	h.MediaJoined("room1", "late", "PA_1") // media first, hub join a moment later
	putInRoom(h, "room1", "late")
	time.Sleep(150 * time.Millisecond)
	if removed, _ := f.snapshot(); len(removed) != 0 {
		t.Fatalf("removed although in room: %v", removed)
	}
}

func TestMediaLeftIgnoresOlderSession(t *testing.T) {
	h, _ := testHub(time.Hour)
	putInRoom(h, "room1", "u")
	h.MediaJoined("room1", "u", "PA_new")
	h.MediaLeft("room1", "u", "PA_old")
	if !h.InMedia("room1", "u") {
		t.Fatal("late 'left' of an older session removed the current one")
	}
	h.MediaLeft("room1", "u", "PA_new")
	if h.InMedia("room1", "u") {
		t.Fatal("still tracked")
	}
}

func TestReapEndsStrayMediaRoom(t *testing.T) {
	h, f := testHub(time.Hour)
	h.mu.Lock()
	h.rooms["room1"] = &liveRoom{id: "room1", kind: "room"}
	h.mu.Unlock()
	h.MediaJoined("room1", "ghost", "PA_1")
	h.reapRoom("room1")
	if _, deleted := f.snapshot(); len(deleted) != 1 || deleted[0] != "room1" {
		t.Fatalf("deleted %v", deleted)
	}
	h.MediaRoomFinished("room1")
	if h.Snapshot().InMedia != 0 {
		t.Fatal("room not forgotten")
	}
}
