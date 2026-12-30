package server_test

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/strkev/voxely/internal/store"
)

func TestPasswordReset(t *testing.T) {
	e := setup(t)
	ctx := context.Background()
	admin, bob, carol := e.client(), e.client(), e.client()
	adminID, bobID := admin.register("admin"), bob.register("bob")
	carolID := carol.register("carol")
	if err := e.st.SetAdmin(ctx, adminID, true); err != nil {
		t.Fatal(err)
	}

	path := func(id string) string { return "/api/admin/users/" + id + "/password-reset" }
	newLink := func(id string) string {
		t.Helper()
		code, body := admin.do("POST", path(id), map[string]string{"password": "password-admin"})
		if code != http.StatusCreated {
			t.Fatalf("create link: %d %v", code, body)
		}
		token, ok := strings.CutPrefix(body["link"].(string), e.origin+"/reset#")
		if !ok || len(token) < 40 {
			t.Fatalf("link = %v", body["link"])
		}
		return token
	}
	check := func(token string) int {
		code, _ := e.client().do("POST", "/api/auth/reset/check", map[string]string{"token": token})
		return code
	}

	// Who may create links, and for whom.
	if code, _ := bob.do("POST", path(carolID), map[string]string{"password": "password-bob"}); code != http.StatusForbidden {
		t.Fatalf("link as a user: %d", code)
	}
	if code, _ := admin.do("POST", path(bobID), map[string]string{"password": "wrong"}); code != http.StatusUnauthorized {
		t.Fatalf("link with a wrong password: %d", code)
	}
	if code, _ := admin.do("POST", path(adminID), map[string]string{"password": "password-admin"}); code != http.StatusBadRequest {
		t.Fatalf("link for oneself: %d", code)
	}

	// A new link replaces the old one; until it is used nothing changes.
	first, token := newLink(bobID), newLink(bobID)
	if check(first) != http.StatusNotFound || check("") != http.StatusNotFound || check(token) != http.StatusOK {
		t.Fatal("only the newest link may work")
	}
	if code, _ := bob.do("GET", "/api/auth/me", nil); code != http.StatusOK {
		t.Fatalf("session before use: %d", code)
	}
	// The database holds only the hash.
	var plain int
	if err := e.pool.QueryRow(ctx, `SELECT count(*) FROM password_resets WHERE encode(token_hash, 'escape') LIKE '%' || $1 || '%'`, token).Scan(&plain); err != nil || plain != 0 {
		t.Fatalf("token stored in plain: %d %v", plain, err)
	}

	// Use it: malformed keys do not use it up, then it works exactly once.
	key, creds := randB64(32), newCredentials(true)
	if code, _ := e.client().do("POST", "/api/auth/reset", map[string]any{"token": token, "password": key, "credentials": newCredentials(false)}); code != http.StatusBadRequest {
		t.Fatalf("reset without keys: %d", code)
	}
	ws := bob.ws()
	fresh := e.client()
	code, body := fresh.do("POST", "/api/auth/reset", map[string]any{"token": token, "password": key, "credentials": creds})
	if code != http.StatusOK || body["user"].(map[string]any)["name"] != "bob" {
		t.Fatalf("reset: %d %v", code, body)
	}
	if code, _ := e.client().do("POST", "/api/auth/reset", map[string]any{"token": token, "password": randB64(32), "credentials": newCredentials(true)}); code != http.StatusNotFound {
		t.Fatalf("second use: %d", code)
	}
	if code, _ := fresh.do("GET", "/api/auth/me", nil); code != http.StatusOK {
		t.Fatalf("signed in after reset: %d", code)
	}
	if code, _ := bob.do("GET", "/api/auth/me", nil); code != http.StatusUnauthorized {
		t.Fatalf("old session: %d", code)
	}
	if _, _, err := ws.ws.Read(ctx); err == nil {
		// The greeting may still be queued; the connection must end.
		for err == nil {
			_, _, err = ws.ws.Read(ctx)
		}
	}
	if code, _ := e.client().do("POST", "/api/auth/login", map[string]string{"name": "bob", "password": "password-bob"}); code != http.StatusUnauthorized {
		t.Fatalf("old password: %d", code)
	}
	if code, body := e.client().do("POST", "/api/auth/login", map[string]string{"name": "bob", "password": key}); code != http.StatusOK || body["keyBackup"] != creds["keyBackup"] {
		t.Fatalf("new password: %d %v", code, body)
	}

	// Expired, or the password was changed / admin rights granted meanwhile.
	token = newLink(bobID)
	if _, err := e.pool.Exec(ctx, `UPDATE password_resets SET expires_at = now() - interval '1 second'`); err != nil {
		t.Fatal(err)
	}
	if check(token) != http.StatusNotFound {
		t.Fatal("expired link works")
	}
	if code, _ := e.client().do("POST", "/api/auth/reset", map[string]any{"token": token, "password": key, "credentials": creds}); code != http.StatusNotFound {
		t.Fatalf("reset with an expired link: %d", code)
	}
	token = newLink(bobID)
	next := randB64(32)
	if code, body := fresh.do("PATCH", "/api/auth/me", map[string]any{"currentPassword": key, "newPassword": next, "credentials": newCredentials(false)}); code != http.StatusOK {
		t.Fatalf("change password: %d %v", code, body)
	}
	if check(token) != http.StatusNotFound {
		t.Fatal("link works after a password change")
	}
	token = newLink(carolID)
	if err := e.st.SetAdmin(ctx, carolID, true); err != nil {
		t.Fatal(err)
	}
	if check(token) != http.StatusNotFound {
		t.Fatal("link from the panel works for an admin")
	}
	if code, _ := admin.do("POST", path(carolID), map[string]string{"password": "password-admin"}); code != http.StatusForbidden {
		t.Fatalf("link for another admin: %d", code)
	}
}

// After a reset the group chat goes on with a new key; the old keys are gone.
func TestPasswordResetGroupChat(t *testing.T) {
	e := setup(t)
	ctx := context.Background()
	reg := func(name string) (*client, string) {
		c := e.client()
		code, body := c.do("POST", "/api/auth/register", map[string]any{"name": name, "password": randB64(32), "credentials": newCredentials(true)})
		if code != http.StatusCreated {
			t.Fatalf("register: %d %v", code, body)
		}
		return c, body["user"].(map[string]any)["id"].(string)
	}
	alice, aliceID := reg("alice")
	_, bobID := reg("bob")
	if _, err := e.pool.Exec(ctx, `INSERT INTO friendships (user_id, friend_id) VALUES ($1::uuid, $2::uuid), ($2::uuid, $1::uuid)`, aliceID, bobID); err != nil {
		t.Fatal(err)
	}
	_, body := alice.do("POST", "/api/groups", map[string]any{"name": "Crew", "memberIds": []string{bobID}})
	gid := body["group"].(map[string]any)["id"].(string)
	epoch := func(n int) {
		t.Helper()
		keys := []map[string]string{}
		for _, id := range []string{aliceID, bobID} {
			keys = append(keys, map[string]string{"userId": id, "wrapped": randB64(60), "signature": randB64(64)})
		}
		if code, body := alice.do("POST", "/api/groups/"+gid+"/chat/epochs", map[string]any{"epoch": n, "keys": keys}); code >= 300 {
			t.Fatalf("epoch %d: %d %v", n, code, body)
		}
	}
	state := func(want bool) {
		t.Helper()
		if _, current, err := e.st.ChatState(ctx, gid); err != nil || current != want {
			t.Fatalf("current = %v, want %v (%v)", current, want, err)
		}
	}
	epoch(1)
	state(true)

	hash := []byte("a hash")
	if _, err := e.st.CreatePasswordReset(ctx, bobID, hash); err != nil {
		t.Fatal(err)
	}
	if _, err := e.st.ResetPassword(ctx, hash, "x", store.Credentials{
		KDF:  store.ClientKDF{Salt: make([]byte, 16), Memory: 65536, Time: 3, Threads: 1},
		Keys: store.AccountKeys{ECDHPublic: []byte{4}, SignPublic: []byte{4}, Backup: []byte{1}},
	}); err != nil {
		t.Fatal(err)
	}
	state(false)
	epoch(2)
	state(true)
	if keys, err := e.st.ChatKeys(ctx, gid, bobID); err != nil || len(keys) != 1 || keys[0].Epoch != 2 {
		t.Fatalf("bob's keys: %v %v", keys, err)
	}
}
