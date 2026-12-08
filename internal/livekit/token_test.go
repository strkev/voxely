package livekit

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func TestNewToken(t *testing.T) {
	now := time.Unix(1_700_000_000, 0)
	tok, err := NewToken(TokenParams{
		APIKey: "APIkey", APISecret: "s3cr3t-s3cr3t-s3cr3t-s3cr3t-s3cr3t",
		Room: "AAAAAAAAAAAAAAAAAAAAAA", Identity: "user-1", Name: "Kevin", TTL: time.Hour,
	}, now)
	if err != nil {
		t.Fatal(err)
	}
	parts := strings.Split(tok, ".")
	if len(parts) != 3 {
		t.Fatalf("not a JWT: %q", tok)
	}
	mac := hmac.New(sha256.New, []byte("s3cr3t-s3cr3t-s3cr3t-s3cr3t-s3cr3t"))
	mac.Write([]byte(parts[0] + "." + parts[1]))
	if base64.RawURLEncoding.EncodeToString(mac.Sum(nil)) != parts[2] {
		t.Fatal("bad signature")
	}
	raw, _ := base64.RawURLEncoding.DecodeString(parts[1])
	var c map[string]any
	if err := json.Unmarshal(raw, &c); err != nil {
		t.Fatal(err)
	}
	if c["iss"] != "APIkey" || c["sub"] != "user-1" || c["exp"].(float64) != float64(now.Add(time.Hour).Unix()) {
		t.Fatalf("claims wrong: %v", c)
	}
	v := c["video"].(map[string]any)
	if v["room"] != "AAAAAAAAAAAAAAAAAAAAAA" || v["roomJoin"] != true || v["canUpdateOwnMetadata"] != false {
		t.Fatalf("grant wrong: %v", v)
	}
}
