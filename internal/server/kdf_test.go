package server_test

import (
	"crypto/rand"
	"encoding/base64"
	"net/http"
	"testing"
)

// The server treats the login key as opaque, so the tests use random bytes
// where a browser would send Argon2id/HKDF output.
func randB64(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return base64.StdEncoding.EncodeToString(b)
}

func p256Pub() string {
	b := make([]byte, 65)
	_, _ = rand.Read(b)
	b[0] = 4
	return base64.StdEncoding.EncodeToString(b)
}

func newCredentials(withKeys bool) map[string]any {
	c := map[string]any{
		"kdf":       map[string]any{"salt": randB64(16), "memory": 65536, "time": 3, "threads": 1},
		"keyBackup": randB64(120),
	}
	if withKeys {
		c["ecdhPublic"], c["signPublic"] = p256Pub(), p256Pub()
	}
	return c
}

func TestClientKDF(t *testing.T) {
	e := setup(t)

	// ── Legacy account (old browser) is upgraded silently on login ──
	old := e.client()
	old.register("lena") // password "password-lena", sent in the clear like before
	code, body := e.client().do("POST", "/api/auth/prelogin", map[string]string{"name": "LENA"})
	if code != 200 || body["legacy"] != true {
		t.Fatalf("prelogin legacy: %d %v", code, body)
	}

	loginKey := randB64(32)
	upgrade := newCredentials(true)
	upgrade["loginKey"] = loginKey
	b := e.client()
	code, body = b.do("POST", "/api/auth/login", map[string]any{"name": "lena", "password": "password-lena", "upgrade": upgrade})
	if code != 200 || body["upgraded"] != true {
		t.Fatalf("upgrade login: %d %v", code, body)
	}
	code, body = e.client().do("POST", "/api/auth/prelogin", map[string]string{"name": "lena"})
	kdf, _ := body["kdf"].(map[string]any)
	if code != 200 || body["legacy"] != false || kdf["salt"] != upgrade["kdf"].(map[string]any)["salt"] {
		t.Fatalf("prelogin after upgrade: %d %v", code, body)
	}
	// The password itself no longer works; the login key does and returns the backup.
	if code, _ := e.client().do("POST", "/api/auth/login", map[string]any{"name": "lena", "password": "password-lena"}); code != http.StatusUnauthorized {
		t.Fatalf("old password after upgrade: %d", code)
	}
	c := e.client()
	code, body = c.do("POST", "/api/auth/login", map[string]any{"name": "lena", "password": loginKey})
	if code != 200 || body["keyBackup"] != upgrade["keyBackup"] {
		t.Fatalf("login with key: %d %v", code, body)
	}
	// A second upgrade attempt is ignored once the account is upgraded.
	again := newCredentials(true)
	again["loginKey"] = randB64(32)
	if _, body := e.client().do("POST", "/api/auth/login", map[string]any{"name": "lena", "password": loginKey, "upgrade": again}); body["upgraded"] != false {
		t.Fatalf("re-upgrade must be ignored: %v", body)
	}

	// ── Unknown names get stable, plausible parameters ──
	_, u1 := e.client().do("POST", "/api/auth/prelogin", map[string]string{"name": "nobody"})
	_, u2 := e.client().do("POST", "/api/auth/prelogin", map[string]string{"name": "Nobody"})
	k1, _ := u1["kdf"].(map[string]any)
	k2, _ := u2["kdf"].(map[string]any)
	if u1["legacy"] != false || k1["salt"] == nil || k1["salt"] != k2["salt"] || k1["memory"] != float64(65536) {
		t.Fatalf("prelogin unknown: %v %v", u1, u2)
	}

	// ── Key backup needs the login key, not just the session ──
	if code, _ := c.do("POST", "/api/auth/key-backup", map[string]string{"password": "wrong"}); code != http.StatusUnauthorized {
		t.Fatalf("key-backup wrong password: %d", code)
	}
	if code, body := c.do("POST", "/api/auth/key-backup", map[string]string{"password": loginKey}); code != 200 || body["keyBackup"] != upgrade["keyBackup"] {
		t.Fatalf("key-backup: %d %v", code, body)
	}

	// ── Password change: upgraded accounts must send a re-encrypted backup ──
	if code, _ := c.do("PATCH", "/api/auth/me", map[string]any{"currentPassword": loginKey, "newPassword": randB64(32)}); code != http.StatusBadRequest {
		t.Fatalf("change without credentials: %d", code)
	}
	newKey := randB64(32)
	changed := newCredentials(false) // account keys stay, only the backup is re-encrypted
	if code, body := c.do("PATCH", "/api/auth/me", map[string]any{"currentPassword": loginKey, "newPassword": newKey, "credentials": changed}); code != 200 {
		t.Fatalf("change password: %d %v", code, body)
	}
	if code, body := e.client().do("POST", "/api/auth/login", map[string]any{"name": "lena", "password": newKey}); code != 200 || body["keyBackup"] != changed["keyBackup"] {
		t.Fatalf("login after change: %d %v", code, body)
	}

	// ── New registration with credentials ──
	regKey := randB64(32)
	reg := e.client()
	code, body = reg.do("POST", "/api/auth/register", map[string]any{"name": "mira", "password": regKey, "credentials": newCredentials(true)})
	if code != http.StatusCreated {
		t.Fatalf("register with credentials: %d %v", code, body)
	}
	if _, body := e.client().do("POST", "/api/auth/prelogin", map[string]string{"name": "mira"}); body["legacy"] != false {
		t.Fatalf("new account must not be legacy: %v", body)
	}
	// Bad key material is rejected.
	bad := newCredentials(true)
	bad["kdf"].(map[string]any)["memory"] = 1024
	if code, _ := e.client().do("POST", "/api/auth/register", map[string]any{"name": "weak", "password": randB64(32), "credentials": bad}); code != http.StatusBadRequest {
		t.Fatalf("weak kdf accepted: %d", code)
	}
	if code, _ := e.client().do("POST", "/api/auth/register", map[string]any{"name": "short", "password": "not-a-key", "credentials": newCredentials(true)}); code != http.StatusBadRequest {
		t.Fatalf("non-key password accepted: %d", code)
	}
	// Account deletion works with the login key.
	if code, _ := reg.do("DELETE", "/api/auth/me", map[string]string{"password": regKey}); code != 200 {
		t.Fatalf("delete with login key: %d", code)
	}
}
