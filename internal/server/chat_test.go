package server_test

import (
	"context"
	"crypto/rand"
	"fmt"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

// registerWithKeys creates an account the way a current browser does: login
// key instead of password, public account keys and an (opaque) key backup.
func (c *client) registerWithKeys(name string) string {
	c.e.t.Helper()
	code, body := c.do("POST", "/api/auth/register", map[string]any{
		"name": name, "password": randB64(32), "credentials": newCredentials(true),
	})
	if code != http.StatusCreated {
		c.e.t.Fatalf("register %s: %d %v", name, code, body)
	}
	return body["user"].(map[string]any)["id"].(string)
}

func newUUID() string {
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:])
}

// epochKeys builds (fake) wrapped keys for the given users – the server
// treats them as opaque, it only checks sizes and the member set.
func epochKeys(userIDs ...string) []map[string]string {
	out := []map[string]string{}
	for _, id := range userIDs {
		out = append(out, map[string]string{"userId": id, "wrapped": randB64(60), "signature": randB64(64)})
	}
	return out
}

func chatState(t *testing.T, c *client, gid string) (epoch float64, current bool, keys []any) {
	t.Helper()
	code, body := c.do("GET", "/api/groups/"+gid+"/chat/keys", nil)
	if code != http.StatusOK {
		t.Fatalf("chat keys: %d %v", code, body)
	}
	return body["epoch"].(float64), body["current"].(bool), body["keys"].([]any)
}

func postMsg(c *client, gid string, epoch int) (int, map[string]any) {
	return c.do("POST", "/api/groups/"+gid+"/chat/messages", map[string]any{
		"id": newUUID(), "epoch": epoch, "ciphertext": randB64(80),
	})
}

func messages(t *testing.T, c *client, gid, query string) []any {
	t.Helper()
	code, body := c.do("GET", "/api/groups/"+gid+"/chat/messages"+query, nil)
	if code != http.StatusOK {
		t.Fatalf("messages: %d %v", code, body)
	}
	return body["messages"].([]any)
}

func TestGroupChat(t *testing.T) {
	e := setup(t)
	alice, bob, carol, dave, lena := e.client(), e.client(), e.client(), e.client(), e.client()
	aliceID := alice.registerWithKeys("alice")
	bobID := bob.registerWithKeys("bob")
	carolID := carol.registerWithKeys("carol")
	dave.registerWithKeys("dave")
	lenaID := lena.register("lena") // legacy account: no account keys yet
	befriend(t, alice, bob, "bob")
	befriend(t, alice, carol, "carol")
	befriend(t, alice, lena, "lena")

	_, body := alice.do("POST", "/api/groups", map[string]any{"name": "Chat", "memberIds": []string{bobID}})
	gid := body["group"].(map[string]any)["id"].(string)
	base := "/api/groups/" + gid + "/chat"

	// ── members only ────────────────────────────────────────────────────
	for _, req := range []struct{ method, path string }{
		{"GET", base + "/keys"}, {"GET", base + "/messages"}, {"POST", base + "/messages"}, {"POST", base + "/epochs"},
	} {
		var payload any
		switch {
		case req.method == "POST" && req.path == base+"/messages":
			payload = map[string]any{"id": newUUID(), "epoch": 1, "ciphertext": randB64(80)}
		case req.method == "POST":
			payload = map[string]any{"epoch": 1, "keys": epochKeys(aliceID, bobID)}
		}
		if code, _ := dave.do(req.method, req.path, payload); code != http.StatusNotFound {
			t.Fatalf("non-member %s %s: %d", req.method, req.path, code)
		}
	}

	// ── no epoch yet: members see each other's public keys, nothing is sent ──
	code, body := alice.do("GET", base+"/keys", nil)
	if code != 200 || body["epoch"] != float64(0) || body["current"] != false || len(body["members"].([]any)) != 2 {
		t.Fatalf("initial chat state: %d %v", code, body)
	}
	for _, m := range body["members"].([]any) {
		if mm := m.(map[string]any); mm["ecdhPublic"] == nil || mm["signPublic"] == nil {
			t.Fatalf("member without public keys: %v", mm)
		}
	}
	if code, body := postMsg(alice, gid, 1); code != http.StatusConflict || body["code"] != "epoch_stale" {
		t.Fatalf("message without epoch: %d %v", code, body)
	}

	// ── epoch creation: exact member set, next number, sane sizes ───────
	if code, body := alice.do("POST", base+"/epochs", map[string]any{"epoch": 1, "keys": epochKeys(aliceID)}); code != http.StatusConflict || body["code"] != "members_changed" {
		t.Fatalf("epoch missing a member: %d %v", code, body)
	}
	if code, body := alice.do("POST", base+"/epochs", map[string]any{"epoch": 1, "keys": epochKeys(aliceID, bobID, bobID)}); code != http.StatusConflict || body["code"] != "members_changed" {
		t.Fatalf("epoch with duplicate key: %d %v", code, body)
	}
	if code, body := alice.do("POST", base+"/epochs", map[string]any{"epoch": 1, "keys": epochKeys(aliceID, bobID, carolID)}); code != http.StatusConflict {
		t.Fatalf("epoch for a non-member: %d %v", code, body)
	}
	if code, body := alice.do("POST", base+"/epochs", map[string]any{"epoch": 2, "keys": epochKeys(aliceID, bobID)}); code != http.StatusConflict || body["code"] != "epoch_taken" {
		t.Fatalf("epoch skipping a number: %d %v", code, body)
	}
	bad := epochKeys(aliceID, bobID)
	bad[1]["wrapped"] = randB64(200)
	if code, _ := alice.do("POST", base+"/epochs", map[string]any{"epoch": 1, "keys": bad}); code != http.StatusBadRequest {
		t.Fatalf("oversized wrapped key: %d", code)
	}
	wb := bob.ws()
	if code, body := alice.do("POST", base+"/epochs", map[string]any{"epoch": 1, "keys": epochKeys(aliceID, bobID)}); code != http.StatusNoContent {
		t.Fatalf("create epoch 1: %d %v", code, body)
	}
	if ev := wb.expect("chat:epoch"); ev["groupId"] != gid || ev["epoch"] != float64(1) {
		t.Fatalf("chat:epoch event: %v", ev)
	}
	if code, _ := bob.do("POST", base+"/epochs", map[string]any{"epoch": 1, "keys": epochKeys(aliceID, bobID)}); code != http.StatusConflict {
		t.Fatalf("second epoch 1: %d", code)
	}
	if ep, cur, keys := chatState(t, bob, gid); ep != 1 || !cur || len(keys) != 1 {
		t.Fatalf("bob after epoch 1: %v %v %v", ep, cur, keys)
	} else if k := keys[0].(map[string]any); k["creatorId"] != aliceID || k["creatorEcdhPublic"] == nil {
		t.Fatalf("bob's key: %v", k)
	}

	// ── messages: stored, delivered live, paged ─────────────────────────
	id := newUUID()
	ct := randB64(100)
	code, body = alice.do("POST", base+"/messages", map[string]any{"id": id, "epoch": 1, "ciphertext": ct})
	if code != http.StatusCreated {
		t.Fatalf("post: %d %v", code, body)
	}
	if m := body["message"].(map[string]any); m["senderId"] != aliceID || m["senderName"] != "alice" {
		t.Fatalf("post result: %v", m)
	}
	ev := wb.expect("chat:message")
	if m := ev["message"].(map[string]any); ev["groupId"] != gid || m["id"] != id || m["ciphertext"] != ct || m["senderId"] != aliceID {
		t.Fatalf("live message: %v", ev)
	}
	if code, body := alice.do("POST", base+"/messages", map[string]any{"id": id, "epoch": 1, "ciphertext": ct}); code != http.StatusConflict || body["code"] != "duplicate" {
		t.Fatalf("duplicate id: %d %v", code, body)
	}
	if code, _ := alice.do("POST", base+"/messages", map[string]any{"id": newUUID(), "epoch": 1, "ciphertext": randB64(17 << 10)}); code != http.StatusBadRequest {
		t.Fatalf("oversized message: %d", code)
	}
	if code, _ := alice.do("POST", base+"/messages", map[string]any{"id": "not-a-uuid", "epoch": 1, "ciphertext": ct}); code != http.StatusBadRequest {
		t.Fatalf("bad id: %d", code)
	}
	for range 3 {
		if code, _ := postMsg(bob, gid, 1); code != http.StatusCreated {
			t.Fatalf("bob post: %d", code)
		}
	}
	page := messages(t, bob, gid, "?limit=3")
	if len(page) != 3 {
		t.Fatalf("page 1: %v", page)
	}
	last := page[2].(map[string]any)["seq"].(float64)
	rest := messages(t, bob, gid, fmt.Sprintf("?limit=3&before=%d", int64(last)))
	if len(rest) != 1 || rest[0].(map[string]any)["id"] != id {
		t.Fatalf("page 2: %v", rest)
	}

	// ── adding a member: old epoch closed, newcomer cannot read history ─
	if code, _ := alice.do("POST", "/api/groups/"+gid+"/members", map[string]string{"userId": carolID}); code != http.StatusNoContent {
		t.Fatalf("add carol: %d", code)
	}
	if _, cur, _ := chatState(t, alice, gid); cur {
		t.Fatal("epoch 1 still current after a member was added")
	}
	if code, body := postMsg(alice, gid, 1); code != http.StatusConflict || body["code"] != "epoch_stale" {
		t.Fatalf("message in old epoch after add: %d %v", code, body)
	}
	if _, _, keys := chatState(t, carol, gid); len(keys) != 0 {
		t.Fatalf("newcomer got old keys: %v", keys)
	}
	if m := messages(t, carol, gid, ""); len(m) != 0 {
		t.Fatalf("newcomer sees old messages: %v", m)
	}
	// The newcomer's own browser may start the next epoch.
	if code, body := carol.do("POST", base+"/epochs", map[string]any{"epoch": 2, "keys": epochKeys(aliceID, bobID, carolID)}); code != http.StatusNoContent {
		t.Fatalf("carol epoch 2: %d %v", code, body)
	}
	if code, _ := postMsg(carol, gid, 2); code != http.StatusCreated {
		t.Fatalf("carol post: %d", code)
	}
	if m := messages(t, carol, gid, ""); len(m) != 1 {
		t.Fatalf("carol should see only epoch 2: %v", m)
	}
	if m := messages(t, bob, gid, ""); len(m) != 5 {
		t.Fatalf("bob should see both epochs: %d", len(m))
	}

	// ── removing a member: no new key, no access ────────────────────────
	if code, _ := alice.do("DELETE", "/api/groups/"+gid+"/members/"+bobID, nil); code != http.StatusOK {
		t.Fatalf("remove bob: %d", code)
	}
	if code, body := postMsg(alice, gid, 2); code != http.StatusConflict || body["code"] != "epoch_stale" {
		t.Fatalf("message in old epoch after removal: %d %v", code, body)
	}
	if code, _ := alice.do("POST", base+"/epochs", map[string]any{"epoch": 3, "keys": epochKeys(aliceID, bobID, carolID)}); code != http.StatusConflict {
		t.Fatalf("epoch 3 including removed bob: %d", code)
	}
	if code, _ := alice.do("POST", base+"/epochs", map[string]any{"epoch": 3, "keys": epochKeys(aliceID, carolID)}); code != http.StatusNoContent {
		t.Fatalf("epoch 3: %d", code)
	}
	if code, _ := postMsg(alice, gid, 3); code != http.StatusCreated {
		t.Fatalf("post in epoch 3: %d", code)
	}
	for _, p := range []string{base + "/keys", base + "/messages"} {
		if code, _ := bob.do("GET", p, nil); code != http.StatusNotFound {
			t.Fatalf("removed member %s: %d", p, code)
		}
	}
	if code, _ := postMsg(bob, gid, 3); code != http.StatusNotFound {
		t.Fatalf("removed member posted: %d", code)
	}

	// ── a legacy member (no account keys) does not block the chat ───────
	if code, _ := alice.do("POST", "/api/groups/"+gid+"/members", map[string]string{"userId": lenaID}); code != http.StatusNoContent {
		t.Fatalf("add lena: %d", code)
	}
	if _, cur, _ := chatState(t, alice, gid); !cur {
		t.Fatal("a member without account keys made the epoch stale")
	}
	if code, body := lena.do("POST", base+"/epochs", map[string]any{"epoch": 4, "keys": epochKeys(aliceID, carolID)}); code != http.StatusConflict || body["code"] != "no_account_keys" {
		t.Fatalf("legacy member created an epoch: %d %v", code, body)
	}

	// ── deleting the group deletes the chat ─────────────────────────────
	if code, _ := alice.do("DELETE", "/api/groups/"+gid, nil); code != http.StatusNoContent {
		t.Fatalf("delete group: %d", code)
	}
	pool, err := pgxpool.New(context.Background(), os.Getenv("VOXELY_TEST_DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	for _, table := range []string{"chat_epochs", "chat_epoch_keys", "chat_messages"} {
		var n int
		if err := pool.QueryRow(context.Background(), "SELECT count(*) FROM "+table).Scan(&n); err != nil || n != 0 {
			t.Fatalf("%s after group deletion: %d %v", table, n, err)
		}
	}
}

func TestGroupChatEditDelete(t *testing.T) {
	e := setup(t)
	alice, bob, carol, dave := e.client(), e.client(), e.client(), e.client()
	aliceID := alice.registerWithKeys("alice")
	bobID := bob.registerWithKeys("bob")
	carolID := carol.registerWithKeys("carol")
	dave.registerWithKeys("dave")
	befriend(t, alice, bob, "bob")
	befriend(t, alice, carol, "carol")

	_, body := alice.do("POST", "/api/groups", map[string]any{"name": "Chat", "memberIds": []string{bobID}})
	gid := body["group"].(map[string]any)["id"].(string)
	base := "/api/groups/" + gid + "/chat"
	if code, _ := alice.do("POST", base+"/epochs", map[string]any{"epoch": 1, "keys": epochKeys(aliceID, bobID)}); code != http.StatusNoContent {
		t.Fatalf("epoch 1: %d", code)
	}
	post := func(c *client) string {
		t.Helper()
		id := newUUID()
		if code, body := c.do("POST", base+"/messages", map[string]any{"id": id, "epoch": 1, "ciphertext": randB64(80)}); code != http.StatusCreated {
			t.Fatalf("post: %d %v", code, body)
		}
		return id
	}
	edit := func(c *client, id string) (int, map[string]any) {
		return c.do("PATCH", base+"/messages/"+id, map[string]any{"ciphertext": randB64(90)})
	}
	find := func(c *client, id string) map[string]any {
		t.Helper()
		for _, m := range messages(t, c, gid, "") {
			if mm := m.(map[string]any); mm["id"] == id {
				return mm
			}
		}
		t.Fatalf("message %s not listed", id)
		return nil
	}

	mine, other, old := post(alice), post(bob), post(alice)

	// ── only the sender, only members ───────────────────────────────────
	if code, _ := edit(bob, mine); code != http.StatusForbidden {
		t.Fatalf("bob edits alice's message: %d", code)
	}
	if code, _ := bob.do("DELETE", base+"/messages/"+mine, nil); code != http.StatusForbidden {
		t.Fatalf("bob deletes alice's message: %d", code)
	}
	if code, _ := edit(dave, mine); code != http.StatusNotFound {
		t.Fatalf("non-member edits: %d", code)
	}
	if code, _ := edit(alice, newUUID()); code != http.StatusNotFound {
		t.Fatalf("edit unknown message: %d", code)
	}
	if code, _ := alice.do("PATCH", base+"/messages/"+mine, map[string]any{"ciphertext": randB64(10)}); code != http.StatusBadRequest {
		t.Fatalf("edit with a too short ciphertext: %d", code)
	}

	// ── edit: new ciphertext, editedAt, delivered live ──────────────────
	wb := bob.ws()
	code, body := edit(alice, mine)
	if code != http.StatusOK {
		t.Fatalf("edit: %d %v", code, body)
	}
	edited := body["message"].(map[string]any)
	if edited["editedAt"] == nil || edited["deletedAt"] != nil || edited["senderName"] != "alice" {
		t.Fatalf("edit result: %v", edited)
	}
	if ev := wb.expect("chat:update"); ev["groupId"] != gid || ev["message"].(map[string]any)["ciphertext"] != edited["ciphertext"] {
		t.Fatalf("chat:update after edit: %v", ev)
	}
	if m := find(bob, mine); m["ciphertext"] != edited["ciphertext"] || m["editedAt"] == nil {
		t.Fatalf("listed after edit: %v", m)
	}
	if m := find(bob, other); m["editedAt"] != nil {
		t.Fatalf("unedited message has editedAt: %v", m)
	}

	// ── 30 minutes to edit, deleting has no limit ───────────────────────
	pool, err := pgxpool.New(context.Background(), os.Getenv("VOXELY_TEST_DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	if _, err := pool.Exec(context.Background(), `UPDATE chat_messages SET created_at = now() - interval '31 minutes' WHERE id = $1`, old); err != nil {
		t.Fatal(err)
	}
	if code, body := edit(alice, old); code != http.StatusConflict || body["code"] != "edit_window" {
		t.Fatalf("edit after 30 minutes: %d %v", code, body)
	}

	// ── delete: tombstone without text, live, not unread ────────────────
	// Bob's own post marked everything before it read: only "old" is unread.
	unread := func() float64 {
		t.Helper()
		_, body := bob.do("GET", "/api/groups", nil)
		return body["groups"].([]any)[0].(map[string]any)["unread"].(float64)
	}
	if n := unread(); n != 1 {
		t.Fatalf("unread before deleting: %v", n)
	}
	if code, body := alice.do("DELETE", base+"/messages/"+old, nil); code != http.StatusOK {
		t.Fatalf("delete: %d %v", code, body)
	}
	if ev := wb.expect("chat:update"); ev["message"].(map[string]any)["deletedAt"] == nil || ev["message"].(map[string]any)["ciphertext"] != nil {
		t.Fatalf("chat:update after delete: %v", ev)
	}
	if m := find(bob, old); m["deletedAt"] == nil || m["ciphertext"] != nil {
		t.Fatalf("listed after delete: %v", m)
	}
	if code, _ := alice.do("DELETE", base+"/messages/"+old, nil); code != http.StatusOK {
		t.Fatalf("delete twice: %d", code)
	}
	if code, body := edit(alice, old); code != http.StatusConflict || body["code"] != "deleted" {
		t.Fatalf("edit deleted message: %d %v", code, body)
	}
	if n := unread(); n != 0 {
		t.Fatalf("unread after deleting the only unread message: %v", n)
	}

	// ── after a member change the old epoch's messages stay as they are ─
	if code, _ := alice.do("POST", "/api/groups/"+gid+"/members", map[string]string{"userId": carolID}); code != http.StatusNoContent {
		t.Fatalf("add carol: %d", code)
	}
	if code, body := edit(alice, mine); code != http.StatusConflict || body["code"] != "epoch_stale" {
		t.Fatalf("edit in a stale epoch: %d %v", code, body)
	}
	if code, _ := alice.do("DELETE", base+"/messages/"+mine, nil); code != http.StatusOK {
		t.Fatalf("delete in a stale epoch: %d", code)
	}
}

func TestGroupChatPins(t *testing.T) {
	e := setup(t)
	alice, bob, carol, dave := e.client(), e.client(), e.client(), e.client()
	aliceID := alice.registerWithKeys("alice")
	bobID := bob.registerWithKeys("bob")
	carolID := carol.registerWithKeys("carol")
	dave.registerWithKeys("dave")
	befriend(t, alice, bob, "bob")
	befriend(t, alice, carol, "carol")

	_, body := alice.do("POST", "/api/groups", map[string]any{"name": "Pins", "memberIds": []string{bobID}})
	gid := body["group"].(map[string]any)["id"].(string)
	base := "/api/groups/" + gid + "/chat"
	if code, _ := alice.do("POST", base+"/epochs", map[string]any{"epoch": 1, "keys": epochKeys(aliceID, bobID)}); code != http.StatusNoContent {
		t.Fatalf("epoch 1: %d", code)
	}
	ids := make([]string, 5)
	for i := range ids {
		ids[i] = newUUID()
		if code, _ := alice.do("POST", base+"/messages", map[string]any{"id": ids[i], "epoch": 1, "ciphertext": randB64(80)}); code != http.StatusCreated {
			t.Fatalf("post %d: %d", i, code)
		}
	}
	pins := func(c *client) []string {
		t.Helper()
		code, body := c.do("GET", base+"/pins", nil)
		if code != http.StatusOK {
			t.Fatalf("pins: %d %v", code, body)
		}
		out := []string{}
		for _, p := range body["pins"].([]any) {
			out = append(out, p.(map[string]any)["id"].(string))
		}
		return out
	}
	pin := func(c *client, id string) int {
		code, _ := c.do("PUT", base+"/messages/"+id+"/pin", nil)
		return code
	}

	// ── any member pins, everyone sees it live ──────────────────────────
	wa := alice.ws()
	if code := pin(bob, ids[0]); code != http.StatusNoContent {
		t.Fatalf("bob pins alice's message: %d", code)
	}
	if ev := wa.expect("chat:pins"); ev["groupId"] != gid {
		t.Fatalf("chat:pins event: %v", ev)
	}
	if code := pin(dave, ids[0]); code != http.StatusNotFound {
		t.Fatalf("non-member pins: %d", code)
	}
	if code := pin(alice, newUUID()); code != http.StatusNotFound {
		t.Fatalf("pin unknown message: %d", code)
	}

	// ── at most three, the newest pin first ─────────────────────────────
	for _, id := range ids[1:4] {
		if code := pin(alice, id); code != http.StatusNoContent {
			t.Fatalf("pin: %d", code)
		}
	}
	if got := pins(bob); len(got) != 3 || got[0] != ids[3] || got[1] != ids[2] || got[2] != ids[1] {
		t.Fatalf("pins after four pins: %v", got)
	}
	if code, _ := bob.do("DELETE", base+"/messages/"+ids[2]+"/pin", nil); code != http.StatusNoContent {
		t.Fatalf("unpin: %d", code)
	}
	if got := pins(alice); len(got) != 2 || got[0] != ids[3] || got[1] != ids[1] {
		t.Fatalf("pins after unpin: %v", got)
	}

	// ── deleting unpins; a deleted message cannot be pinned ─────────────
	wb := bob.ws()
	if code, _ := alice.do("DELETE", base+"/messages/"+ids[3], nil); code != http.StatusOK {
		t.Fatalf("delete pinned: %d", code)
	}
	wb.expect("chat:pins")
	if got := pins(bob); len(got) != 1 || got[0] != ids[1] {
		t.Fatalf("pins after deleting a pinned message: %v", got)
	}
	if code, _ := bob.do("PUT", base+"/messages/"+ids[3]+"/pin", nil); code != http.StatusConflict {
		t.Fatalf("pin deleted message: %d", code)
	}

	// ── a newcomer neither sees nor pins messages from before ───────────
	if code, _ := alice.do("POST", "/api/groups/"+gid+"/members", map[string]string{"userId": carolID}); code != http.StatusNoContent {
		t.Fatalf("add carol: %d", code)
	}
	if got := pins(carol); len(got) != 0 {
		t.Fatalf("newcomer sees old pins: %v", got)
	}
	if code := pin(carol, ids[4]); code != http.StatusNotFound {
		t.Fatalf("newcomer pins an old message: %d", code)
	}
}

func TestGroupChatPollVotes(t *testing.T) {
	e := setup(t)
	alice, bob, carol, dave := e.client(), e.client(), e.client(), e.client()
	aliceID := alice.registerWithKeys("alice")
	bobID := bob.registerWithKeys("bob")
	carolID := carol.registerWithKeys("carol")
	dave.registerWithKeys("dave")
	befriend(t, alice, bob, "bob")
	befriend(t, alice, carol, "carol")

	_, body := alice.do("POST", "/api/groups", map[string]any{"name": "Polls", "memberIds": []string{bobID}})
	gid := body["group"].(map[string]any)["id"].(string)
	base := "/api/groups/" + gid + "/chat"
	if code, _ := alice.do("POST", base+"/epochs", map[string]any{"epoch": 1, "keys": epochKeys(aliceID, bobID)}); code != http.StatusNoContent {
		t.Fatalf("epoch 1: %d", code)
	}
	poll := newUUID()
	if code, _ := alice.do("POST", base+"/messages", map[string]any{"id": poll, "epoch": 1, "ciphertext": randB64(120)}); code != http.StatusCreated {
		t.Fatalf("post poll: %d", code)
	}
	vote := func(c *client, epoch int) (int, map[string]any) {
		return c.do("PUT", base+"/messages/"+poll+"/response", map[string]any{"epoch": epoch, "ciphertext": randB64(40)})
	}
	votes := func(c *client) []any {
		t.Helper()
		code, body := c.do("GET", base+"/responses?ids="+poll, nil)
		if code != http.StatusOK {
			t.Fatalf("votes: %d %v", code, body)
		}
		return body["responses"].([]any)
	}

	// ── members vote, once each, live ───────────────────────────────────
	wa := alice.ws()
	if code, body := vote(bob, 1); code != http.StatusOK {
		t.Fatalf("bob votes: %d %v", code, body)
	}
	if ev := wa.expect("chat:response"); ev["groupId"] != gid || ev["response"].(map[string]any)["userId"] != bobID {
		t.Fatalf("chat:vote event: %v", ev)
	}
	if code, _ := vote(bob, 1); code != http.StatusOK {
		t.Fatalf("bob changes his vote: %d", code)
	}
	if code, _ := vote(alice, 1); code != http.StatusOK {
		t.Fatalf("alice votes: %d", code)
	}
	if v := votes(alice); len(v) != 2 {
		t.Fatalf("two voters, one vote each: %v", v)
	}
	if code, _ := vote(dave, 1); code != http.StatusNotFound {
		t.Fatalf("non-member votes: %d", code)
	}
	if code, _ := vote(bob, 2); code != http.StatusConflict {
		t.Fatalf("vote in a future epoch: %d", code)
	}
	if code, _ := bob.do("PUT", base+"/messages/"+poll+"/response", map[string]any{"epoch": 1, "ciphertext": randB64(9 << 10)}); code != http.StatusBadRequest {
		t.Fatalf("oversized vote: %d", code)
	}
	if code, _ := bob.do("GET", base+"/responses?ids=nope", nil); code != http.StatusBadRequest {
		t.Fatalf("bad poll id: %d", code)
	}

	// ── take a vote back ────────────────────────────────────────────────
	if code, _ := bob.do("DELETE", base+"/messages/"+poll+"/response", nil); code != http.StatusOK {
		t.Fatalf("retract: %d", code)
	}
	if v := votes(bob); len(v) != 1 || v[0].(map[string]any)["userId"] != aliceID {
		t.Fatalf("after retracting: %v", v)
	}

	// ── after a member change: votes go into the new epoch ──────────────
	if code, _ := alice.do("POST", "/api/groups/"+gid+"/members", map[string]string{"userId": carolID}); code != http.StatusNoContent {
		t.Fatalf("add carol: %d", code)
	}
	if code, body := vote(bob, 1); code != http.StatusConflict || body["code"] != "epoch_stale" {
		t.Fatalf("vote in the stale epoch: %d %v", code, body)
	}
	if code, _ := carol.do("POST", base+"/epochs", map[string]any{"epoch": 2, "keys": epochKeys(aliceID, bobID, carolID)}); code != http.StatusNoContent {
		t.Fatalf("epoch 2: %d", code)
	}
	if code, _ := vote(bob, 2); code != http.StatusOK {
		t.Fatalf("vote in epoch 2 on an epoch 1 poll: %d", code)
	}
	// Carol cannot read the poll, so she neither votes nor sees votes.
	if code, _ := vote(carol, 2); code != http.StatusNotFound {
		t.Fatalf("newcomer votes on an old poll: %d", code)
	}
	if v := votes(carol); len(v) != 0 {
		t.Fatalf("newcomer sees votes of an old poll: %v", v)
	}

	// ── deleting the poll drops its votes ───────────────────────────────
	if code, _ := alice.do("DELETE", base+"/messages/"+poll, nil); code != http.StatusOK {
		t.Fatalf("delete poll: %d", code)
	}
	if v := votes(alice); len(v) != 0 {
		t.Fatalf("votes after deleting the poll: %v", v)
	}
	if code, _ := vote(alice, 2); code != http.StatusConflict {
		t.Fatalf("vote on a deleted poll: %d", code)
	}
}

func TestGroupChatReminders(t *testing.T) {
	e := setup(t)
	alice, bob, dave := e.client(), e.client(), e.client()
	aliceID := alice.registerWithKeys("alice")
	bobID := bob.registerWithKeys("bob")
	dave.registerWithKeys("dave")
	befriend(t, alice, bob, "bob")

	_, body := alice.do("POST", "/api/groups", map[string]any{"name": "Events", "memberIds": []string{bobID}})
	gid := body["group"].(map[string]any)["id"].(string)
	base := "/api/groups/" + gid + "/chat"
	if code, _ := alice.do("POST", base+"/epochs", map[string]any{"epoch": 1, "keys": epochKeys(aliceID, bobID)}); code != http.StatusNoContent {
		t.Fatalf("epoch 1: %d", code)
	}
	card := newUUID()
	if code, _ := alice.do("POST", base+"/messages", map[string]any{"id": card, "epoch": 1, "ciphertext": randB64(120)}); code != http.StatusCreated {
		t.Fatalf("post card: %d", code)
	}
	remind := func(c *client, kind string, at time.Time) int {
		code, _ := c.do("PUT", base+"/messages/"+card+"/reminder", map[string]any{"kind": kind, "at": at})
		return code
	}
	reminders := func(c *client) []any {
		t.Helper()
		code, body := c.do("GET", base+"/reminders", nil)
		if code != http.StatusOK {
			t.Fatalf("reminders: %d %v", code, body)
		}
		return body["reminders"].([]any)
	}

	// ── setting one: checked, per member ────────────────────────────────
	if code := remind(bob, "event", time.Now().Add(time.Hour)); code != http.StatusNoContent {
		t.Fatalf("bob sets a reminder: %d", code)
	}
	if code := remind(bob, "birthday", time.Now().Add(time.Hour)); code != http.StatusBadRequest {
		t.Fatalf("unknown kind: %d", code)
	}
	if code := remind(bob, "event", time.Now().Add(-time.Hour)); code != http.StatusBadRequest {
		t.Fatalf("reminder in the past: %d", code)
	}
	if code := remind(bob, "event", time.Now().Add(400*24*time.Hour)); code != http.StatusBadRequest {
		t.Fatalf("reminder too far ahead: %d", code)
	}
	if code := remind(dave, "event", time.Now().Add(time.Hour)); code != http.StatusNotFound {
		t.Fatalf("non-member sets a reminder: %d", code)
	}
	if r := reminders(bob); len(r) != 1 || r[0].(map[string]any)["messageId"] != card {
		t.Fatalf("bob's reminders: %v", r)
	}
	if r := reminders(alice); len(r) != 0 {
		t.Fatalf("alice sees bob's reminder: %v", r)
	}

	// ── due: delivered once, live ───────────────────────────────────────
	if code := remind(bob, "countdown", time.Now()); code != http.StatusNoContent {
		t.Fatalf("move the reminder to now: %d", code)
	}
	wb := bob.ws()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go e.hub.RunReminders(ctx)
	if ev := wb.expect("chat:reminder"); ev["groupId"] != gid || ev["messageId"] != card || ev["kind"] != "countdown" || ev["groupName"] != "Events" {
		t.Fatalf("chat:reminder event: %v", ev)
	}
	if due, err := e.st.TakeDueReminders(context.Background(), 10); err != nil || len(due) != 0 {
		t.Fatalf("delivered twice: %v %v", due, err)
	}
	if r := reminders(bob); len(r) != 1 || r[0].(map[string]any)["sent"] != true {
		t.Fatalf("sent reminder: %v", r)
	}

	// ── cancel, and deleting the card drops reminders ───────────────────
	if code, _ := bob.do("DELETE", base+"/messages/"+card+"/reminder", nil); code != http.StatusNoContent {
		t.Fatalf("cancel: %d", code)
	}
	if r := reminders(bob); len(r) != 0 {
		t.Fatalf("after cancel: %v", r)
	}
	if code := remind(bob, "event", time.Now().Add(time.Hour)); code != http.StatusNoContent {
		t.Fatalf("set again: %d", code)
	}
	if code, _ := alice.do("DELETE", base+"/messages/"+card, nil); code != http.StatusOK {
		t.Fatalf("delete card: %d", code)
	}
	if r := reminders(bob); len(r) != 0 {
		t.Fatalf("reminder of a deleted card: %v", r)
	}
	if code := remind(bob, "event", time.Now().Add(time.Hour)); code != http.StatusConflict {
		t.Fatalf("reminder on a deleted card: %d", code)
	}
}

func TestGroupChatMentions(t *testing.T) {
	e := setup(t)
	fake := &fakeNotifier{devices: 1}
	e.hub.SetNotifier(fake)
	alice, bob, carol, dave := e.client(), e.client(), e.client(), e.client()
	aliceID := alice.registerWithKeys("alice")
	bobID := bob.registerWithKeys("bob")
	carolID := carol.registerWithKeys("carol")
	daveID := dave.registerWithKeys("dave")
	befriend(t, alice, bob, "bob")
	befriend(t, alice, carol, "carol")

	_, body := alice.do("POST", "/api/groups", map[string]any{"name": "Mentions", "memberIds": []string{bobID, carolID}})
	gid := body["group"].(map[string]any)["id"].(string)
	base := "/api/groups/" + gid
	if code, _ := alice.do("POST", base+"/chat/epochs", map[string]any{"epoch": 1, "keys": epochKeys(aliceID, bobID, carolID)}); code != http.StatusNoContent {
		t.Fatalf("epoch 1: %d", code)
	}
	// Bob and Carol muted the group; nobody is connected.
	for _, c := range []*client{bob, carol} {
		if code, _ := c.do("PUT", base+"/notify", map[string]bool{"notify": false}); code != http.StatusNoContent {
			t.Fatalf("mute: %d", code)
		}
	}
	fake.mu.Lock()
	fake.got, fake.to = nil, nil // friend requests from the setup
	fake.mu.Unlock()
	post := func(mentions any) int {
		code, _ := alice.do("POST", base+"/chat/messages", map[string]any{
			"id": newUUID(), "epoch": 1, "ciphertext": randB64(80), "mentions": mentions,
		})
		return code
	}

	// ── checked: members only, not too many ─────────────────────────────
	if code := post([]string{daveID}); code != http.StatusBadRequest {
		t.Fatalf("mentioning a non-member: %d", code)
	}
	if code := post([]string{"not-an-id"}); code != http.StatusBadRequest {
		t.Fatalf("mentioning garbage: %d", code)
	}
	many := make([]string, 21)
	for i := range many {
		many[i] = bobID
	}
	if code := post(many); code != http.StatusBadRequest {
		t.Fatalf("too many mentions: %d", code)
	}
	if len(fake.sent()) != 0 {
		t.Fatalf("refused messages pushed: %v", fake.sent())
	}

	// ── muted, but mentioned: Bob gets a push (once), Carol does not ─────
	if code := post([]string{bobID, bobID, aliceID}); code != http.StatusCreated {
		t.Fatalf("message with mentions: %d", code)
	}
	if got := strings.Join(fake.sent(), ","); got != "group-mention>"+bobID {
		t.Fatalf("pushed: %s", got)
	}
	if m := fake.got[0]; m.Body != "alice mentioned you" || m.Title != "Mentions" {
		t.Fatalf("mention push: %+v", m)
	}

	// ── the read position comes with the group (for "New messages") ──────
	code, body := bob.do("GET", "/api/groups", nil)
	if code != http.StatusOK {
		t.Fatalf("groups: %d %v", code, body)
	}
	if g := body["groups"].([]any)[0].(map[string]any); g["lastReadSeq"] != float64(0) || g["unread"] != float64(1) {
		t.Fatalf("bob's read state: %v %v", g["lastReadSeq"], g["unread"])
	}
}
