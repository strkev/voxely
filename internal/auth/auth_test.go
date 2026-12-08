package auth

import (
	"bytes"
	"context"
	"strings"
	"testing"

	"golang.org/x/crypto/bcrypt"
)

func TestPasswordRoundTrip(t *testing.T) {
	ctx := context.Background()
	h, err := HashPassword(ctx, "correct horse battery staple")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(h, "$argon2id$v=19$") {
		t.Fatalf("unexpected hash format %q", h)
	}
	ok, err := VerifyPassword(ctx, "correct horse battery staple", h)
	if err != nil || !ok {
		t.Fatalf("verify failed: %v %v", ok, err)
	}
	ok, _ = VerifyPassword(ctx, "wrong password", h)
	if ok {
		t.Fatal("wrong password accepted")
	}
	h2, _ := HashPassword(ctx, "correct horse battery staple")
	if h == h2 {
		t.Fatal("salt not random")
	}
	if ok, err := VerifyPassword(ctx, "x", "$bcrypt$garbage"); ok || err == nil {
		t.Fatal("malformed hash must fail with an error")
	}
}

func TestSessionToken(t *testing.T) {
	tok, hash := NewSessionToken()
	if len(tok) < 40 {
		t.Fatalf("token too short: %d", len(tok))
	}
	if !bytes.Equal(hash, HashToken(tok)) {
		t.Fatal("hash mismatch")
	}
	tok2, _ := NewSessionToken()
	if tok == tok2 {
		t.Fatal("tokens not random")
	}
}

// Accounts imported from the Node.js version carry bcryptjs hashes ($2a$/$2b$, cost 10).
func TestLegacyBcrypt(t *testing.T) {
	ctx := context.Background()
	h, err := bcrypt.GenerateFromPassword([]byte("old-password-1"), 10)
	if err != nil {
		t.Fatal(err)
	}
	for _, enc := range []string{string(h), "$2b$" + string(h[4:])} {
		if ok, err := VerifyPassword(ctx, "old-password-1", enc); !ok || err != nil {
			t.Fatalf("%s: legacy hash not accepted: %v", enc[:4], err)
		}
		if ok, _ := VerifyPassword(ctx, "wrong-password", enc); ok {
			t.Fatal("wrong password accepted")
		}
		if !NeedsRehash(enc) {
			t.Fatal("bcrypt hash must be upgraded")
		}
	}
	native, _ := HashPassword(ctx, "new-password-1")
	if NeedsRehash(native) {
		t.Fatal("current Argon2id hash must not be rehashed")
	}
	// bcryptjs silently ignored bytes after 72; keep that behaviour for imported users.
	long := strings.Repeat("a", 80)
	h2, _ := bcrypt.GenerateFromPassword([]byte(long[:72]), 4)
	if ok, _ := VerifyPassword(ctx, long, string(h2)); !ok {
		t.Fatal("long legacy password not accepted")
	}
}
