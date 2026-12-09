package server_test

import (
	"context"
	"crypto/rand"
	"fmt"
	"net/http"
	"os"
	"testing"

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
