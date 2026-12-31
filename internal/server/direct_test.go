package server_test

import (
	"context"
	"net/http"
	"os"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/strkev/voxely/internal/store"
)

func testPool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	pool, err := pgxpool.New(context.Background(), os.Getenv("VOXELY_TEST_DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	return pool
}

func count(t *testing.T, pool *pgxpool.Pool, sql string, args ...any) (n int) {
	t.Helper()
	if err := pool.QueryRow(context.Background(), "SELECT count(*) FROM "+sql, args...).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

// openDirect opens the 1:1 chat with a friend and returns its id.
func openDirect(t *testing.T, c *client, friendID string) string {
	t.Helper()
	code, body := c.do("POST", "/api/friends/"+friendID+"/chat", map[string]any{})
	if code != http.StatusOK {
		t.Fatalf("open chat: %d %v", code, body)
	}
	return body["chat"].(map[string]any)["id"].(string)
}

func startEpoch(t *testing.T, c *client, id string, epoch int, members ...string) {
	t.Helper()
	if code, body := c.do("POST", "/api/groups/"+id+"/chat/epochs", map[string]any{"epoch": epoch, "keys": epochKeys(members...)}); code != http.StatusNoContent {
		t.Fatalf("epoch %d: %d %v", epoch, code, body)
	}
}

func direct(t *testing.T, c *client, id string) map[string]any {
	t.Helper()
	_, body := c.do("GET", "/api/groups", nil)
	for _, d := range body["directs"].([]any) {
		if dm := d.(map[string]any); dm["id"] == id {
			return dm
		}
	}
	return nil
}

func switchZK(c *client, id string, epoch int, on bool) (int, map[string]any) {
	return c.do("PUT", "/api/groups/"+id+"/chat/zero-knowledge", map[string]any{
		"on": on, "notice": map[string]any{"id": newUUID(), "epoch": epoch, "ciphertext": randB64(60)},
	})
}

// collect stores everything held, like a browser does; returns the messages.
func collect(t *testing.T, c *client, id string) []any {
	t.Helper()
	code, body := c.do("GET", "/api/groups/"+id+"/chat/held", nil)
	if code != http.StatusOK {
		t.Fatalf("held: %d %v", code, body)
	}
	msgs := body["messages"].([]any)
	if len(msgs) > 0 {
		seq := msgs[len(msgs)-1].(map[string]any)["seq"]
		if code, body := c.do("PUT", "/api/groups/"+id+"/chat/stored", map[string]any{"seq": seq, "round": body["round"]}); code != http.StatusNoContent {
			t.Fatalf("stored: %d %v", code, body)
		}
	}
	return msgs
}

func TestDirectChat(t *testing.T) {
	e := setup(t)
	pool := testPool(t)
	alice, bob, carol := e.client(), e.client(), e.client()
	aliceID, bobID, carolID := alice.registerWithKeys("alice"), bob.registerWithKeys("bob"), carol.registerWithKeys("carol")
	befriend(t, alice, bob, "bob")

	// ── friends only, one chat per pair ─────────────────────────────────
	if code, _ := alice.do("POST", "/api/friends/"+carolID+"/chat", map[string]any{}); code != http.StatusForbidden {
		t.Fatalf("chat with a stranger: %d", code)
	}
	if code, _ := alice.do("POST", "/api/friends/"+aliceID+"/chat", map[string]any{}); code != http.StatusForbidden {
		t.Fatalf("chat with oneself: %d", code)
	}
	id := openDirect(t, alice, bobID)
	if other := openDirect(t, bob, aliceID); other != id {
		t.Fatalf("two chats for one pair: %s %s", id, other)
	}
	if d := direct(t, bob, id); d["name"] != "alice" || d["kind"] != "direct" || d["zeroKnowledge"] != false || len(d["members"].([]any)) != 2 {
		t.Fatalf("bob's view: %v", d)
	}
	if g := groupByID(t, alice, id); g != nil {
		t.Fatal("the 1:1 chat is listed as a group")
	}

	// ── it is no group and no room ──────────────────────────────────────
	for _, r := range []struct {
		method, path string
		body         any
	}{
		{"PATCH", "/api/groups/" + id, map[string]string{"name": "x"}},
		{"DELETE", "/api/groups/" + id, nil},
		{"POST", "/api/groups/" + id + "/members", map[string]string{"userId": carolID}},
		{"DELETE", "/api/groups/" + id + "/members/" + aliceID, nil},
		{"GET", "/api/groups/" + id + "/chat/keys", nil},
	} {
		who, want := alice, http.StatusNotFound
		if r.method == "GET" {
			who = carol // not hers
		}
		if code, _ := who.do(r.method, r.path, r.body); code != want {
			t.Fatalf("%s %s: %d", r.method, r.path, code)
		}
	}
	if code, _ := alice.do("GET", "/api/rooms/"+id, nil); code != http.StatusForbidden {
		t.Fatalf("entering the chat as a room: %d", code)
	}

	// ── messages: live, unread, push without a name twice ───────────────
	startEpoch(t, alice, id, 1, aliceID, bobID)
	wb := bob.ws()
	if code, body := postMsg(alice, id, 1); code != http.StatusCreated {
		t.Fatalf("post: %d %v", code, body)
	}
	if ev := wb.expect("chat:message"); ev["groupId"] != id {
		t.Fatalf("live: %v", ev)
	}
	if d := direct(t, bob, id); d["unread"] != float64(1) || d["held"] != false {
		t.Fatalf("bob's unread: %v", d)
	}
	if code, _ := bob.do("PUT", "/api/groups/"+id+"/notify", map[string]bool{"notify": false}); code != http.StatusNoContent {
		t.Fatalf("notify: %d", code)
	}

	// ── no longer friends: closed; friends again: back ──────────────────
	if code, _ := bob.do("DELETE", "/api/friends/"+aliceID, nil); code != http.StatusOK {
		t.Fatalf("unfriend: %d", code)
	}
	if code, _ := postMsg(alice, id, 1); code != http.StatusNotFound {
		t.Fatalf("message after unfriending: %d", code)
	}
	if direct(t, alice, id) != nil {
		t.Fatal("closed chat still listed")
	}
	if n, err := e.st.PurgeClosedChats(context.Background(), store.ClosedChatAge); err != nil || n != 0 {
		t.Fatalf("purged too early: %d %v", n, err)
	}
	befriend(t, alice, bob, "bob")
	if openDirect(t, alice, bobID) != id || len(messages(t, bob, id, "")) != 1 {
		t.Fatal("the chat did not come back")
	}
	if code, _ := bob.do("DELETE", "/api/friends/"+aliceID, nil); code != http.StatusOK {
		t.Fatal("unfriend")
	}
	time.Sleep(5 * time.Millisecond)
	if n, err := e.st.PurgeClosedChats(context.Background(), time.Millisecond); err != nil || n != 1 || count(t, pool, "chat_messages") != 0 {
		t.Fatalf("closed chat not purged: %d %v", n, err)
	}

	// ── deleting an account takes its 1:1 chats along ───────────────────
	befriend(t, alice, bob, "bob")
	id = openDirect(t, alice, bobID)
	startEpoch(t, alice, id, 1, aliceID, bobID)
	postMsg(alice, id, 1)
	// Rooms used long ago are purged, chats are not.
	if _, err := e.st.PurgeInactiveRooms(context.Background(), 0); err != nil || direct(t, alice, id) == nil {
		t.Fatalf("chat purged as an unused room: %v", err)
	}
	if err := e.st.DeleteUser(context.Background(), bobID); err != nil {
		t.Fatal(err)
	}
	if n := count(t, pool, "rooms WHERE kind = 'direct'") + count(t, pool, "chat_messages"); n != 0 {
		t.Fatalf("left after account deletion: %d", n)
	}
}

func TestZeroKnowledgeChat(t *testing.T) {
	e := setup(t)
	pool := testPool(t)
	alice, bob := e.client(), e.client()
	aliceID, bobID := alice.registerWithKeys("alice"), bob.registerWithKeys("bob")
	befriend(t, alice, bob, "bob")
	id := openDirect(t, alice, bobID)
	base := "/api/groups/" + id + "/chat"
	startEpoch(t, alice, id, 1, aliceID, bobID)
	stored := func() int { return count(t, pool, "chat_messages WHERE room_id = $1", id) }

	_, body := postMsg(alice, id, 1)
	early := body["message"].(map[string]any)["id"].(string)
	if code, _ := bob.do("PUT", base+"/messages/"+early+"/response", map[string]any{"epoch": 1, "ciphertext": randB64(60)}); code != http.StatusOK {
		t.Fatalf("vote: %d", code)
	}
	if len(collect(t, alice, id)) != 0 || stored() != 1 {
		t.Fatal("a normal chat has held messages")
	}

	// ── switching needs the notice, and tells both ──────────────────────
	if code, body := switchZK(alice, id, 2, true); code != http.StatusConflict || body["code"] != "epoch_stale" || direct(t, alice, id)["zeroKnowledge"] != false {
		t.Fatalf("switched without a valid notice: %d %v", code, body)
	}
	wb := bob.ws()
	if code, body := switchZK(alice, id, 1, true); code != http.StatusOK {
		t.Fatalf("switch on: %d %v", code, body)
	}
	if m := wb.expect("chat:message")["message"].(map[string]any); m["held"] != true || m["silent"] != true {
		t.Fatalf("notice: %v", m)
	}
	wb.expect("groups:changed")
	if code, body := switchZK(bob, id, 1, true); code != http.StatusConflict || body["code"] != "unchanged" {
		t.Fatalf("switched on twice: %d %v", code, body)
	}

	// ── earlier messages leave too, but only once both have them ────────
	if d := direct(t, bob, id); d["zeroKnowledge"] != true || d["held"] != true || d["unread"] != float64(0) || d["heldUnread"] != float64(1) {
		t.Fatalf("bob after the switch: %v", d)
	}
	if n := len(collect(t, alice, id)); n != 2 || stored() != 2 {
		t.Fatalf("alice stored %d, %d left", n, stored())
	}
	if len(collect(t, alice, id)) != 2 {
		t.Fatal("alice's other device gets nothing while bob is away")
	}
	_, held := bob.do("GET", base+"/held", nil)
	if r := held["responses"].([]any); len(r) != 1 || r[0].(map[string]any)["messageId"] != early {
		t.Fatalf("votes from before: %v", r)
	}
	if n := len(collect(t, bob, id)); n != 2 || stored() != 0 || count(t, pool, "chat_card_responses") != 0 {
		t.Fatalf("bob stored %d, %d left", n, stored())
	}
	if d := direct(t, bob, id); d["held"] != false || d["heldUnread"] != float64(0) {
		t.Fatalf("bob after storing: %v", d)
	}

	// ── a message for someone who is away waits; changes are messages ───
	_, body = postMsg(alice, id, 1)
	msg := body["message"].(map[string]any)
	mid := msg["id"].(string)
	collect(t, alice, id)
	if stored() != 1 {
		t.Fatal("gone before bob got it")
	}
	for _, r := range []struct {
		method, path string
		body         any
	}{
		{"PATCH", "", map[string]any{"ciphertext": randB64(60)}},
		{"PUT", "/pin", nil},
		{"PUT", "/response", map[string]any{"epoch": 1, "ciphertext": randB64(60)}},
		{"PUT", "/reminder", map[string]any{"kind": "event", "at": time.Now().Add(time.Hour)}},
	} {
		if code, body := alice.do(r.method, base+"/messages/"+mid+r.path, r.body); code != http.StatusConflict || body["code"] != "held" {
			t.Fatalf("%s %s on a held message: %d %v", r.method, r.path, code, body)
		}
	}
	// Claiming to have stored more than there is does not touch later messages.
	if code, _ := bob.do("PUT", base+"/stored", map[string]any{"seq": int64(1) << 60, "round": 1}); code != http.StatusNoContent || stored() != 0 {
		t.Fatalf("bob stored: %d, %d left", code, stored())
	}
	postMsg(alice, id, 1)
	collect(t, alice, id)
	if stored() != 1 || len(collect(t, bob, id)) != 1 || stored() != 0 {
		t.Fatal("a later message was lost")
	}
	// Deleting works while it is held: the text is gone at once.
	_, body = postMsg(alice, id, 1)
	mid = body["message"].(map[string]any)["id"].(string)
	if code, _ := alice.do("DELETE", base+"/messages/"+mid, nil); code != http.StatusOK || count(t, pool, "chat_messages WHERE ciphertext IS NOT NULL") != 0 {
		t.Fatal("held message not deleted")
	}

	// ── silent messages: no badge, no push ──────────────────────────────
	if code, body := alice.do("POST", base+"/messages", map[string]any{"id": newUUID(), "epoch": 1, "ciphertext": randB64(60), "silent": true}); code != http.StatusCreated {
		t.Fatalf("silent: %d %v", code, body)
	}
	if d := direct(t, bob, id); d["held"] != true || d["heldUnread"] != float64(0) {
		t.Fatalf("silent counted: %v", d)
	}

	// ── switched off: kept from now on, what was held still goes ────────
	if code, _ := switchZK(bob, id, 1, false); code != http.StatusOK {
		t.Fatal("switch off")
	}
	postMsg(bob, id, 1)
	// A change to a message that only the devices have: held in any mode.
	alice.do("POST", base+"/messages", map[string]any{"id": newUUID(), "epoch": 1, "ciphertext": randB64(60), "silent": true})
	collect(t, alice, id)
	collect(t, bob, id)
	if n := stored(); n != 1 {
		t.Fatalf("after switching off: %d stored", n)
	}

	// ── on again: the kept message is older than what both had stored ───
	_, last := bob.do("GET", base+"/held", nil)
	if code, _ := switchZK(bob, id, 1, true); code != http.StatusOK {
		t.Fatal("switch on again")
	}
	if n, err := e.st.PurgeDelivered(context.Background()); err != nil || n != 0 || stored() != 2 {
		t.Fatalf("lost a message nobody has stored: %d %v", n, err)
	}
	// Reports from before the switch do not count.
	for _, c := range []*client{alice, bob} {
		if code, _ := c.do("PUT", base+"/stored", map[string]any{"seq": int64(1) << 60, "round": last["round"]}); code != http.StatusNoContent || stored() != 2 {
			t.Fatalf("late report: %d, %d left", code, stored())
		}
	}
	if n := len(collect(t, bob, id)); n != 2 || stored() != 2 {
		t.Fatalf("on again: bob stored %d, %d left", n, stored())
	}
	if collect(t, alice, id); stored() != 0 {
		t.Fatalf("on again: %d left", stored())
	}
}

func TestZeroKnowledgeGroup(t *testing.T) {
	e := setup(t)
	pool := testPool(t)
	alice, bob, carol := e.client(), e.client(), e.client()
	aliceID, bobID, carolID := alice.registerWithKeys("alice"), bob.registerWithKeys("bob"), carol.registerWithKeys("carol")
	befriend(t, alice, bob, "bob")
	befriend(t, alice, carol, "carol")
	_, body := alice.do("POST", "/api/groups", map[string]any{"name": "Chat", "memberIds": []string{bobID}})
	gid := body["group"].(map[string]any)["id"].(string)
	startEpoch(t, alice, gid, 1, aliceID, bobID)
	left := func() int { return count(t, pool, "chat_messages") }

	if code, _ := switchZK(bob, gid, 1, true); code != http.StatusForbidden {
		t.Fatalf("a plain member switched: %d", code)
	}
	if code, _ := switchZK(alice, gid, 1, true); code != http.StatusOK {
		t.Fatal("the owner could not switch")
	}
	postMsg(alice, gid, 1)

	// Someone who joins later cannot read the held messages: nobody waits for them.
	if code, _ := alice.do("POST", "/api/groups/"+gid+"/members", map[string]string{"userId": carolID}); code != http.StatusNoContent {
		t.Fatal("add carol")
	}
	if len(collect(t, carol, gid)) != 0 {
		t.Fatal("newcomer got earlier messages")
	}
	collect(t, alice, gid)
	if left() != 2 {
		t.Fatalf("gone before bob got them: %d", left())
	}
	if collect(t, bob, gid); left() != 0 {
		t.Fatalf("still here though both have them: %d", left())
	}

	// Everyone is waited for – until they leave.
	startEpoch(t, alice, gid, 2, aliceID, bobID, carolID)
	postMsg(bob, gid, 2)
	collect(t, alice, gid)
	collect(t, bob, gid)
	if left() != 1 {
		t.Fatal("not waited for carol")
	}
	if code, _ := carol.do("DELETE", "/api/groups/"+gid+"/members/"+carolID, nil); code != http.StatusOK {
		t.Fatal("carol leaves")
	}
	if n, err := e.st.PurgeDelivered(context.Background()); err != nil || n != 1 || left() != 0 {
		t.Fatalf("purge delivered: %d %v", n, err)
	}
}

func TestDirectChatPush(t *testing.T) {
	e := setup(t)
	alice, bob := e.client(), e.client()
	aliceID, bobID := alice.registerWithKeys("alice"), bob.registerWithKeys("bob")
	befriend(t, alice, bob, "bob")
	id := openDirect(t, alice, bobID)
	startEpoch(t, alice, id, 1, aliceID, bobID)
	n := &fakeNotifier{devices: 1}
	e.hub.SetNotifier(n)
	if code, _ := alice.do("POST", "/api/groups/"+id+"/chat/messages", map[string]any{"id": newUUID(), "epoch": 1, "ciphertext": randB64(60), "silent": true}); code != http.StatusCreated {
		t.Fatal("silent")
	}
	if got := n.sent(); len(got) != 0 {
		t.Fatalf("push for a silent message: %v", got)
	}
	postMsg(alice, id, 1)
	if got := n.got; len(got) != 1 || n.to[0] != bobID || got[0].Title != "alice" || got[0].Body != "sent you a message" || got[0].URL != "/dashboard?chat="+id {
		t.Fatalf("pushes: %+v", got)
	}
}
