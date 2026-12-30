package server_test

import (
	"testing"
	"time"
)

// A leader that does not hand out the room key (frozen tab, dead connection)
// must not keep others from joining; one that does stays.
func TestSilentKeyLeader(t *testing.T) {
	e := setup(t)
	e.hub.SetKeyTimeout(300 * time.Millisecond)
	alice, bob, carol := e.client(), e.client(), e.client()
	alice.register("alice")
	bobID, carolID := bob.register("bob"), carol.register("carol")
	room := alice.createRoom()
	for _, id := range []string{bobID, carolID} {
		if _, err := e.pool.Exec(t.Context(), `INSERT INTO room_access (room_id, user_id) VALUES ($1, $2)`, room, id); err != nil {
			t.Fatal(err)
		}
	}
	connID := func(joined map[string]any) string { return joined["self"].(map[string]any)["connId"].(string) }

	// Alice answers bob: she stays the leader, however long ago that was.
	wa, wb, wc := alice.ws(), bob.ws(), carol.ws()
	aliceConn := connID(wa.join(room))
	time.Sleep(5 * time.Millisecond) // joins in the same millisecond are ordered by connection id
	bobConn := connID(wb.join(room))
	wa.expect("room:member-joined")
	wa.send("e2ee:key", map[string]any{"to": bobConn, "keyIndex": 0, "payload": "x"})
	wb.expect("e2ee:key")
	time.Sleep(700 * time.Millisecond)

	// She does not answer carol. A key from bob, who does not lead, is no answer.
	carolConn := connID(wc.join(room))
	if m := wb.expect("room:member-joined"); m["connId"] != carolConn {
		t.Fatalf("bob sees %v: alice was replaced although she had answered", m)
	}
	wb.send("e2ee:key", map[string]any{"to": carolConn, "keyIndex": 0, "payload": "x"})
	if d := wb.expect("room:member-left"); d["connId"] != aliceConn {
		t.Fatalf("left: %v", d)
	}
	wc.expect("room:member-left")

	// Bob leads now, but is silent as well: carol becomes the leader.
	if d := wc.expect("room:member-left"); d["connId"] != bobConn {
		t.Fatalf("left: %v", d)
	}

	// Alice's client connects again and joins as the newest member.
	wa = alice.ws()
	if n := len(wa.join(room)["members"].([]any)); n != 1 {
		t.Fatalf("members: %d", n)
	}
	if m := wc.expect("room:member-joined"); m["name"] != "alice" {
		t.Fatalf("carol sees: %v", m)
	}
}
