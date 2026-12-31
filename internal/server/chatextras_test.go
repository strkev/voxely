package server_test

import (
	"context"
	"net/http"
	"testing"
	"time"

	"github.com/strkev/voxely/internal/store"
)

func notice(epoch int) map[string]any {
	return map[string]any{"id": newUUID(), "epoch": epoch, "ciphertext": randB64(60)}
}

// friends: alice and bob with an open 1:1 chat in its first epoch.
func friends(t *testing.T, e *env) (alice, bob *client, aliceID, bobID, id string) {
	t.Helper()
	alice, bob = e.client(), e.client()
	aliceID, bobID = alice.registerWithKeys("alice"), bob.registerWithKeys("bob")
	befriend(t, alice, bob, "bob")
	id = openDirect(t, alice, bobID)
	startEpoch(t, alice, id, 1, aliceID, bobID)
	return alice, bob, aliceID, bobID, id
}

func posted(t *testing.T, c *client, id string, epoch int) string {
	t.Helper()
	code, body := postMsg(c, id, epoch)
	if code != http.StatusCreated {
		t.Fatalf("post: %d %v", code, body)
	}
	return body["message"].(map[string]any)["id"].(string)
}

func TestChatStorage(t *testing.T) {
	e := setup(t)
	pool := testPool(t)
	ctx := context.Background()
	alice, bob, aliceID, bobID, id := friends(t, e)
	base := "/api/groups/" + id + "/chat"

	// What the triggers count is what is there.
	exact := func() {
		t.Helper()
		var counted, real int64
		if err := pool.QueryRow(ctx, `SELECT chat_bytes, (SELECT COALESCE(sum(octet_length(ciphertext) + 200), 0) FROM (
			SELECT COALESCE(ciphertext, '') AS ciphertext FROM chat_messages WHERE room_id = $1
			UNION ALL SELECT ciphertext FROM chat_card_responses WHERE room_id = $1) x) FROM rooms WHERE id = $1`, id).Scan(&counted, &real); err != nil {
			t.Fatal(err)
		}
		if counted != real {
			t.Fatalf("counted %d bytes, there are %d", counted, real)
		}
	}
	old, kept := posted(t, alice, id, 1), posted(t, bob, id, 1)
	exact()
	respond := func(c *client, what, msg string, size int) int {
		code, _ := c.do("PUT", base+"/messages/"+msg+"/"+what, map[string]any{"epoch": 1, "ciphertext": randB64(size)})
		return code
	}
	if code := respond(bob, "response", old, 100); code != http.StatusOK {
		t.Fatalf("response: %d", code)
	}
	if code := respond(bob, "reaction", old, 60); code != http.StatusOK {
		t.Fatalf("reaction: %d", code)
	}
	if code := respond(bob, "reaction", old, 90); code != http.StatusOK {
		t.Fatalf("another reaction: %d", code)
	}
	if code := respond(bob, "reaction", old, store.MaxReaction+1); code != http.StatusBadRequest {
		t.Fatalf("huge reaction: %d", code)
	}
	exact()
	// The vote and the reaction of one member do not replace each other.
	_, body := alice.do("GET", base+"/responses?ids="+old, nil)
	if n := len(body["responses"].([]any)); n != 2 {
		t.Fatalf("responses: %v", body)
	}
	alice.do("PATCH", base+"/messages/"+old, map[string]any{"ciphertext": randB64(500)})
	exact()
	bob.do("DELETE", base+"/messages/"+old+"/reaction", nil)
	exact()

	// ── how old it is, and deleting what is older ───────────────────────
	if _, err := pool.Exec(ctx, `UPDATE chat_messages SET created_at = now() - interval '40 days' WHERE id = $1`, old); err != nil {
		t.Fatal(err)
	}
	_, body = bob.do("GET", base+"/storage", nil)
	ages := body["ages"].([]any)
	if body["limit"] != float64(store.MaxChatBytes) || len(ages) != 2 || ages[1].(map[string]any)["days"] != float64(40) ||
		ages[0].(map[string]any)["bytes"].(float64)+ages[1].(map[string]any)["bytes"].(float64) != body["used"] {
		t.Fatalf("storage: %v", body)
	}
	if d := direct(t, bob, id); d["storageUsed"] != body["used"] || d["storageLimit"] != body["limit"] {
		t.Fatalf("in the list: %v", d)
	}
	wa := alice.ws()
	if code, body := bob.do("POST", base+"/purge", map[string]any{"days": 30, "notice": notice(1)}); code != http.StatusOK {
		t.Fatalf("purge: %d %v", code, body)
	}
	if ev := wa.expect("chat:purged"); ev["groupId"] != id || ev["before"] == nil {
		t.Fatalf("purged: %v", ev)
	}
	if ev := wa.expect("chat:message"); ev["message"].(map[string]any)["silent"] != true {
		t.Fatalf("notice: %v", ev)
	}
	if n := count(t, pool, `chat_messages WHERE room_id = $1 AND id = $2`, id, old); n != 0 {
		t.Fatal("old message still there")
	}
	if n := count(t, pool, `chat_messages WHERE room_id = $1 AND id = $2`, id, kept); n != 1 {
		t.Fatal("newer message gone")
	}
	exact()

	// ── full ────────────────────────────────────────────────────────────
	if _, err := pool.Exec(ctx, `UPDATE rooms SET chat_bytes = $2 WHERE id = $1`, id, store.MaxChatBytes); err != nil {
		t.Fatal(err)
	}
	if code, body := postMsg(alice, id, 1); code != http.StatusInsufficientStorage || body["code"] != "chat_full" {
		t.Fatalf("post into a full chat: %d %v", code, body)
	}
	if code := respond(bob, "reaction", kept, 60); code != http.StatusInsufficientStorage {
		t.Fatalf("reaction in a full chat: %d", code)
	}
	if code, body := alice.do("POST", base+"/purge", map[string]any{"days": 0, "notice": notice(1)}); code != http.StatusOK {
		t.Fatalf("purge a full chat: %d %v", code, body)
	}
	if n := count(t, pool, `chat_messages WHERE room_id = $1 AND NOT held`, id); n != 0 {
		t.Fatalf("%d messages left", n)
	}

	// ── groups: admins only; and gone groups don't trip the triggers ────
	_, body = alice.do("POST", "/api/groups", map[string]any{"name": "Group", "memberIds": []string{bobID}})
	gid := body["group"].(map[string]any)["id"].(string)
	startEpoch(t, alice, gid, 1, aliceID, bobID)
	posted(t, bob, gid, 1)
	for _, p := range []string{"/purge", "/expiry"} {
		method, body := "POST", map[string]any{"days": 0, "notice": notice(1)}
		if p == "/expiry" {
			method, body = "PUT", map[string]any{"seconds": 86400, "notice": notice(1)}
		}
		if code, _ := bob.do(method, "/api/groups/"+gid+"/chat"+p, body); code != http.StatusForbidden {
			t.Fatalf("a plain member may %s: %d", p, code)
		}
		if code, res := alice.do(method, "/api/groups/"+gid+"/chat"+p, body); code != http.StatusOK {
			t.Fatalf("the owner may not %s: %d %v", p, code, res)
		}
	}
	posted(t, bob, gid, 1)
	if g := groupByID(t, alice, gid); g["storageUsed"].(float64) < 200 || g["expireAfter"] != float64(86400) {
		t.Fatalf("group: %v", g)
	}
	if code, _ := alice.do("DELETE", "/api/groups/"+gid, nil); code != http.StatusNoContent {
		t.Fatalf("delete group: %d", code)
	}
}

func TestDisappearingMessages(t *testing.T) {
	e := setup(t)
	pool := testPool(t)
	ctx := context.Background()
	alice, bob, _, _, id := friends(t, e)
	base := "/api/groups/" + id + "/chat"
	stays := posted(t, alice, id, 1)

	expiry := func(seconds int) (int, map[string]any) {
		return bob.do("PUT", base+"/expiry", map[string]any{"seconds": seconds, "notice": notice(1)})
	}
	if code, _ := expiry(60); code != http.StatusBadRequest {
		t.Fatalf("odd time: %d", code)
	}
	code, body := expiry(86400)
	if code != http.StatusOK || body["message"].(map[string]any)["expiresAt"] != nil {
		t.Fatalf("switch on: %d %v", code, body)
	}
	if code, body := expiry(86400); code != http.StatusConflict || body["code"] != "unchanged" {
		t.Fatalf("again: %d %v", code, body)
	}
	_, body = postMsg(alice, id, 1)
	m := body["message"].(map[string]any)
	at, err := time.Parse(time.RFC3339Nano, m["expiresAt"].(string))
	if err != nil || time.Until(at) < 23*time.Hour || time.Until(at) > 25*time.Hour {
		t.Fatalf("expires: %v", m)
	}
	goes := m["id"].(string)

	// A change to a message disappears with it, not later.
	soon := time.Now().Add(time.Hour).UTC()
	_, body = alice.do("POST", base+"/messages", map[string]any{"id": newUUID(), "epoch": 1, "ciphertext": randB64(60), "silent": true, "expiresAt": soon})
	if got, _ := time.Parse(time.RFC3339Nano, body["message"].(map[string]any)["expiresAt"].(string)); got.Sub(soon).Abs() > time.Second {
		t.Fatalf("change expires %v, want %v", got, soon)
	}

	if rooms, err := e.st.PurgeExpired(ctx); err != nil || len(rooms) != 0 {
		t.Fatalf("too early: %v %v", rooms, err)
	}
	if _, err := pool.Exec(ctx, `UPDATE chat_messages SET expires_at = now() - interval '1 second' WHERE id = $1`, goes); err != nil {
		t.Fatal(err)
	}
	wb := bob.ws()
	run, cancel := context.WithCancel(ctx)
	defer cancel()
	go e.hub.RunExpiry(run)
	wb.expect("groups:changed")
	if n := count(t, pool, `chat_messages WHERE id = $1`, goes); n != 0 {
		t.Fatal("expired message still there")
	}
	if n := count(t, pool, `chat_messages WHERE id = $1`, stays); n != 1 {
		t.Fatal("earlier message gone")
	}
	cancel()

	// ── a held message does not wait forever ────────────────────────────
	if code, _ := expiry(0); code != http.StatusOK {
		t.Fatal("switch off")
	}
	if code, _ := switchZK(alice, id, 1, true); code != http.StatusOK {
		t.Fatal("zero knowledge")
	}
	// Long ago sent, but it waits only since the switch.
	if _, err := pool.Exec(ctx, `UPDATE chat_messages SET created_at = now() - interval '1 year' WHERE id = $1`, stays); err != nil {
		t.Fatal(err)
	}
	if rooms, err := e.st.PurgeExpired(ctx); err != nil || len(rooms) != 0 {
		t.Fatalf("too early: %v %v", rooms, err)
	}
	if _, err := pool.Exec(ctx, `UPDATE chat_messages SET held_at = now() - interval '31 days' WHERE id = $1`, stays); err != nil {
		t.Fatal(err)
	}
	if rooms, err := e.st.PurgeExpired(ctx); err != nil || len(rooms) != 1 || rooms[0] != id {
		t.Fatalf("held too long: %v %v", rooms, err)
	}
}

func TestReceiptsAndTyping(t *testing.T) {
	e := setup(t)
	alice, bob, aliceID, bobID, id := friends(t, e)
	carol := e.client()
	carol.registerWithKeys("carol")
	base := "/api/groups/" + id + "/chat"
	readSeq := func(c *client, of string) any {
		for _, m := range direct(t, c, id)["members"].([]any) {
			if mm := m.(map[string]any); mm["id"] == of {
				return mm["readSeq"]
			}
		}
		return nil
	}

	wa, wb, wc := alice.ws(), bob.ws(), carol.ws()
	_, body := postMsg(alice, id, 1)
	seq := body["message"].(map[string]any)["seq"].(float64)
	if ev := wb.expect("chat:receipt"); ev["userId"] != aliceID {
		t.Fatalf("the sender has read it too: %v", ev)
	}
	bob.do("PUT", base+"/read", map[string]any{"seq": seq})
	if ev := wa.expect("chat:receipt"); ev["userId"] != bobID || ev["seq"] != seq || ev["groupId"] != id {
		t.Fatalf("receipt: %v", ev)
	}
	if readSeq(alice, bobID) != seq {
		t.Fatalf("bob read up to %v", readSeq(alice, bobID))
	}

	// Off: neither side sees the other's any more.
	if code, _ := bob.do("PUT", "/api/auth/read-receipts", map[string]any{"on": false}); code != http.StatusNoContent {
		t.Fatalf("switch off: %d", code)
	}
	wa.expect("groups:changed")
	if _, me := bob.do("GET", "/api/auth/me", nil); me["readReceipts"] != false {
		t.Fatalf("me: %v", me)
	}
	if readSeq(alice, bobID) != nil || readSeq(bob, aliceID) != nil || readSeq(alice, aliceID) == nil {
		t.Fatal("receipts are still visible")
	}
	bob.do("PUT", base+"/read", map[string]any{"seq": seq + 1})

	// ── typing: only to the other members, not from invisible users ─────
	typing := func(w *wsConn, on bool) {
		w.send("chat:typing", map[string]any{"groupId": id, "typing": on})
	}
	typing(wb, true)
	if ev := wa.expectFirstOf("chat:receipt", "chat:typing"); ev != "chat:typing" {
		t.Fatal("receipt although switched off")
	}
	wb.send("presence:set-status", map[string]string{"status": "invisible"})
	typing(wb, true)
	wb.send("presence:set-status", map[string]string{"status": "online"})
	typing(wc, true) // not in this chat
	wc.send("ping", nil)
	wc.expect("pong")
	typing(wb, false)
	if ev := wa.expect("chat:typing"); ev["userId"] != bobID || ev["typing"] != false {
		t.Fatalf("an invisible user or a stranger was shown typing: %v", ev)
	}
}

func TestDoNotDisturb(t *testing.T) {
	e := setup(t)
	alice, bob, _, bobID, id := friends(t, e)
	fake := &fakeNotifier{devices: 1}
	e.hub.SetNotifier(fake)
	wa, wb := alice.ws(), bob.ws()
	wb.send("presence:set-status", map[string]string{"status": "dnd"})
	for wa.expect("friend:status-changed")["status"] != "dnd" {
	}

	// Here: the caller is told, nothing rings, and it is a missed call.
	wa.send("call:initiate", map[string]string{"friendId": bobID})
	if r := wa.expect("call:ringing"); r["via"] != "dnd" {
		t.Fatalf("ringing: %v", r)
	}
	if ev := wb.expectFirstOf("calls:changed", "call:incoming"); ev != "calls:changed" {
		t.Fatal("it rang")
	}

	// App closed: no push at all, and the caller sees "not reachable".
	wb.ws.CloseNow()
	waitOffline(t, e, bobID)
	wa.send("call:initiate", map[string]string{"friendId": bobID})
	if r := wa.expect("call:ringing"); r["via"] != "none" {
		t.Fatalf("ringing while away: %v", r)
	}
	postMsg(alice, id, 1)
	if got := fake.sent(); len(got) != 0 {
		t.Fatalf("pushes: %v", got)
	}

	// It is still on after opening the app again, until it is switched off.
	wb = bob.ws()
	if ev := wb.expect("friend:status-changed"); ev["status"] != "dnd" {
		t.Fatalf("status after a restart: %v", ev)
	}
	wb.send("presence:set-status", map[string]string{"status": "online"})
	for wb.expect("friend:status-changed")["status"] != "online" {
	}
	wb.ws.CloseNow()
	waitOffline(t, e, bobID)
	postMsg(alice, id, 1)
	if got := fake.sent(); len(got) != 1 {
		t.Fatalf("pushes after switching it off: %v", got)
	}
}
