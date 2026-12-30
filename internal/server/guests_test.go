package server_test

import (
	"context"
	"net/http"
	"strings"
	"testing"
	"time"
)

func (c *client) createRoom() string {
	c.e.t.Helper()
	code, body := c.do("POST", "/api/rooms", map[string]any{})
	if code != http.StatusCreated {
		c.e.t.Fatalf("create room: %d %v", code, body)
	}
	return body["room"].(map[string]any)["id"].(string)
}

func (w *wsConn) join(roomID string) map[string]any {
	w.t.Helper()
	w.send("room:join", map[string]string{"roomId": roomID, "publicKey": pubKey(w.t)})
	return w.expect("room:joined")
}

// guestLink creates a link and returns its secret.
func (c *client) guestLink(roomID string) string {
	c.e.t.Helper()
	code, body := c.do("POST", "/api/rooms/"+roomID+"/guest-links", nil)
	if code != http.StatusCreated {
		c.e.t.Fatalf("guest link: %d %v", code, body)
	}
	_, token, ok := strings.Cut(body["link"].(string), "/guest#")
	if !ok {
		c.e.t.Fatalf("link: %v", body)
	}
	return token
}

func (c *client) guestJoin(token, name string) (int, string) {
	c.e.t.Helper()
	code, body := c.do("POST", "/api/guest/join", map[string]string{"token": token, "name": name})
	if code != http.StatusOK {
		return code, ""
	}
	return code, body["user"].(map[string]any)["id"].(string)
}

func TestGuests(t *testing.T) {
	e := setup(t)
	alice, mallory, guest, anon := e.client(), e.client(), e.client(), e.client()
	alice.register("alice")
	mallory.register("mallory")
	room := alice.createRoom()

	// Only accounts that are in the call can invite.
	if code, _ := alice.do("POST", "/api/rooms/"+room+"/guest-links", nil); code != http.StatusForbidden {
		t.Fatalf("link before joining: %d", code)
	}
	wa := alice.ws()
	wa.join(room)
	for name, c := range map[string]*client{"stranger": mallory, "anonymous": anon} {
		if code, _ := c.do("POST", "/api/rooms/"+room+"/guest-links", nil); code != http.StatusForbidden && code != http.StatusUnauthorized {
			t.Fatalf("%s made a link: %d", name, code)
		}
	}
	token := alice.guestLink(room)

	// Checking a link does not use it up; a bad name or an account does not either.
	for range 2 {
		if code, body := guest.do("POST", "/api/guest/check", map[string]string{"token": token}); code != 200 || body["inviter"] != "alice" {
			t.Fatalf("check: %d %v", code, body)
		}
	}
	if code, _ := guest.guestJoin(token, "x"); code != http.StatusBadRequest {
		t.Fatalf("short name: %d", code)
	}
	if code, _ := guest.guestJoin(token, "Anna (Guest)"); code != http.StatusBadRequest {
		t.Fatalf("parentheses: %d", code)
	}
	if code, _ := mallory.guestJoin(token, "Mallory"); code != http.StatusConflict {
		t.Fatalf("signed in: %d", code)
	}
	code, guestID := guest.guestJoin(token, "Anna")
	if code != http.StatusOK {
		t.Fatalf("join: %d", code)
	}
	if code, _ := anon.guestJoin(token, "Second"); code != http.StatusNotFound {
		t.Fatalf("link used twice: %d", code)
	}

	// The guest can enter this room and nothing else.
	if code, me := guest.do("GET", "/api/auth/me", nil); code != 200 || me["guestRoomId"] != room || me["user"].(map[string]any)["name"] != "Anna (Guest)" {
		t.Fatalf("guest me: %d %v", code, me)
	}
	for _, r := range [][2]string{
		{"POST", "/api/rooms"}, {"GET", "/api/friends"}, {"GET", "/api/groups"}, {"GET", "/api/calls"}, {"PATCH", "/api/auth/me"},
		{"DELETE", "/api/auth/me"}, {"POST", "/api/rooms/" + room + "/guest-links"}, {"DELETE", "/api/rooms/" + room + "/guests/" + guestID}, {"GET", "/api/admin/overview"},
	} {
		if code, _ := guest.do(r[0], r[1], map[string]string{}); code != http.StatusUnauthorized {
			t.Fatalf("guest %s %s: %d", r[0], r[1], code)
		}
	}
	other := alice.createRoom()
	if code, _ := guest.do("GET", "/api/rooms/"+other, nil); code != http.StatusForbidden {
		t.Fatalf("other room: %d", code)
	}
	wg := guest.ws()
	wg.send("room:join", map[string]string{"roomId": other, "publicKey": pubKey(t)})
	if d := wg.expect("room:error"); d["code"] != "forbidden" {
		t.Fatalf("joined another room: %v", d)
	}
	if n := len(wg.join(room)["members"].([]any)); n != 1 {
		t.Fatalf("members: %d", n)
	}
	if m := wa.expect("room:member-joined"); m["name"] != "Anna (Guest)" || m["guest"] != true || m["userId"] != guestID {
		t.Fatalf("alice sees: %v", m)
	}
	if code, _ := guest.do("POST", "/api/livekit/token", map[string]string{"roomId": room}); code != http.StatusOK {
		t.Fatalf("media token: %d", code)
	}
	// Opening the room to friends is not for guests: the event is ignored.
	wg.send("room:set-open", map[string]any{"roomId": room, "isOpen": true})
	wg.send("e2ee:request-key", map[string]any{})
	if ev := wa.expectFirstOf("room:open-status", "e2ee:key-requested"); ev != "e2ee:key-requested" {
		t.Fatal("a guest opened the room")
	}
	if s := e.hub.Snapshot(); s.Guests != 1 || s.OnlineUsers != 1 || s.InRooms != 2 || s.Online[guestID] {
		t.Fatalf("snapshot: %+v", s)
	}

	// Leaving ends the visit; the old link and session do not work again.
	if code, _ := guest.do("POST", "/api/guest/leave", nil); code != http.StatusOK {
		t.Fatalf("leave: %d", code)
	}
	wa.expect("room:member-left")
	if code, _ := guest.do("GET", "/api/auth/me", nil); code != http.StatusUnauthorized {
		t.Fatalf("me after leaving: %d", code)
	}
	if code, _ := guest.guestJoin(token, "Anna"); code != http.StatusNotFound {
		t.Fatalf("rejoin with the old link: %d", code)
	}

	// Removed by a member – not by someone outside the call.
	_, guestID = guest.guestJoin(alice.guestLink(room), "Anna")
	wg = guest.ws()
	wg.join(room)
	if code, _ := mallory.do("DELETE", "/api/rooms/"+room+"/guests/"+guestID, nil); code != http.StatusForbidden {
		t.Fatalf("outsider removed a guest: %d", code)
	}
	if code, _ := alice.do("DELETE", "/api/rooms/"+room+"/guests/"+guestID, nil); code != http.StatusOK {
		t.Fatalf("remove: %d", code)
	}
	if d := wg.expect("guest:ended"); d["reason"] != "removed" {
		t.Fatalf("reason: %v", d)
	}

	// Statistics: counts per day, and no trace of the guests anywhere.
	alice.guestLink(room)
	days, err := e.st.GuestStats(context.Background(), 365)
	if err != nil || len(days) != 1 || days[0].Invited != 3 || days[0].Joined != 2 {
		t.Fatalf("stats: %+v %v", days, err)
	}
	var tables []string
	rows, err := e.pool.Query(context.Background(), `
		WITH t AS MATERIALIZED (SELECT table_name FROM information_schema.tables WHERE table_schema = 'public')
		SELECT table_name FROM t WHERE position('Anna' in query_to_xml(format('SELECT * FROM %I', table_name), true, false, '')::text) > 0`)
	if err != nil {
		t.Fatal(err)
	}
	for rows.Next() {
		var n string
		_ = rows.Scan(&n)
		tables = append(tables, n)
	}
	if rows.Err() != nil || len(tables) != 0 {
		t.Fatalf("guest stored in %v (%v)", tables, rows.Err())
	}
}

// The call is over for guests when nobody with an account is left, and links
// that were not used end with it.
func TestGuestsEndWithCall(t *testing.T) {
	e := setup(t)
	if days, err := e.st.GuestStats(context.Background(), 365); err != nil || len(days) != 0 {
		t.Fatalf("stats before any invitation: %v %v", days, err)
	}
	e.hub.SetGuestGrace(300 * time.Millisecond)
	alice, guest, idle := e.client(), e.client(), e.client()
	alice.register("alice")
	room := alice.createRoom()
	wa := alice.ws()
	wa.join(room)
	unused := alice.guestLink(room)
	guest.guestJoin(alice.guestLink(room), "Anna")
	wg := guest.ws()
	wg.join(room)

	// A guest who never shows up loses the session.
	idle.guestJoin(alice.guestLink(room), "Idle")
	// A reload is fine: the guest comes back in time.
	wg.ws.CloseNow()
	wg = guest.ws()
	wg.join(room)
	// So is a member's short absence.
	wa.send("room:leave", map[string]any{})
	wg.expect("room:member-left")
	wa.join(room)
	time.Sleep(600 * time.Millisecond)
	if code, _ := idle.do("GET", "/api/auth/me", nil); code != http.StatusUnauthorized {
		t.Fatalf("idle guest: %d", code)
	}
	if code, _ := guest.do("GET", "/api/auth/me", nil); code != http.StatusOK {
		t.Fatalf("guest in the call: %d", code)
	}

	wa.send("room:leave", map[string]any{})
	if d := wg.expect("guest:ended"); d["reason"] != "ended" {
		t.Fatalf("reason: %v", d)
	}
	if code, _ := guest.do("GET", "/api/rooms/"+room, nil); code != http.StatusUnauthorized {
		t.Fatalf("guest after the call: %d", code)
	}
	if code, _ := idle.guestJoin(unused, "Late"); code != http.StatusNotFound {
		t.Fatalf("unused link after the call: %d", code)
	}
}

func TestGuestLimits(t *testing.T) {
	e := setup(t)
	alice := e.client()
	alice.register("alice")
	wa := alice.ws()
	room := alice.createRoom()
	wa.join(room)
	for i := range 21 {
		want := http.StatusCreated
		if i == 20 {
			want = http.StatusConflict
		}
		if code, _ := alice.do("POST", "/api/rooms/"+room+"/guest-links", nil); code != want {
			t.Fatalf("link %d: %d", i+1, code)
		}
	}
}

// Guests get into a group's call, but not to anything the group keeps.
func TestGuestsInGroups(t *testing.T) {
	e := setup(t)
	alice, bob, guest, late := e.client(), e.client(), e.client(), e.client()
	alice.register("alice")
	bobID := bob.register("bob")
	if code, body := alice.do("POST", "/api/groups", map[string]any{"name": "Crew"}); code >= 300 {
		t.Fatalf("group: %d %v", code, body)
	}
	_, list := alice.do("GET", "/api/groups", nil)
	gid := list["groups"].([]any)[0].(map[string]any)["id"].(string)
	if _, err := e.pool.Exec(context.Background(), `INSERT INTO room_members (room_id, user_id, role) VALUES ($1, $2, 'member')`, gid, bobID); err != nil {
		t.Fatal(err)
	}
	wa, wb := alice.ws(), bob.ws()
	wa.join(gid)
	wb.join(gid)
	wa.expect("room:member-joined")

	code, guestID := guest.guestJoin(bob.guestLink(gid), "Anna") // plain members may invite
	if code != http.StatusOK {
		t.Fatalf("join: %d", code)
	}
	wg := guest.ws()
	if d := wg.join(gid); d["kind"] != "group" || len(d["members"].([]any)) != 2 {
		t.Fatalf("guest joined: %v", d)
	}
	if m := wa.expect("room:member-joined"); m["userId"] != guestID || m["guest"] != true {
		t.Fatalf("alice sees: %v", m)
	}
	if code, _ := guest.do("POST", "/api/livekit/token", map[string]string{"roomId": gid}); code != http.StatusOK {
		t.Fatalf("media token: %d", code)
	}
	for _, r := range [][2]string{
		{"GET", ""}, {"PATCH", ""}, {"DELETE", ""}, {"POST", "/members"}, {"GET", "/chat/keys"}, {"GET", "/chat/messages"},
		{"POST", "/chat/messages"}, {"POST", "/chat/epochs"}, {"GET", "/chat/pins"}, {"GET", "/chat/responses"}, {"PUT", "/chat/read"},
	} {
		if code, _ := guest.do(r[0], "/api/groups/"+gid+r[1], map[string]string{}); code < 400 {
			t.Fatalf("guest %s %s: %d", r[0], r[1], code)
		}
	}
	if ps := e.hub.GroupParticipants(gid); len(ps) != 2 {
		t.Fatalf("group presence counts the guest: %v", ps)
	}

	// Removed from the group: bob cannot come back with a link he still has.
	token := bob.guestLink(gid)
	if code, _ := alice.do("DELETE", "/api/groups/"+gid+"/members/"+bobID, nil); code != http.StatusOK {
		t.Fatalf("remove bob: %d", code)
	}
	if code, _ := late.guestJoin(token, "Bob"); code != http.StatusNotFound {
		t.Fatalf("link of a removed member: %d", code)
	}

	// The group is deleted: its guests go too, at once.
	if code, _ := alice.do("DELETE", "/api/groups/"+gid, nil); code != http.StatusNoContent {
		t.Fatalf("delete group: %d", code)
	}
	if d := wg.expect("guest:ended"); d["reason"] != "ended" {
		t.Fatalf("reason: %v", d)
	}
}
