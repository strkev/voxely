package livekit

import (
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

const (
	testKey    = "APIkey"
	testSecret = "webhook-secret-webhook-secret-webhook"
)

type webhookClaims struct {
	Issuer    string `json:"iss"`
	NotBefore int64  `json:"nbf"`
	Expires   int64  `json:"exp"`
	Sha256    string `json:"sha256"`
}

// signWebhook signs a body the way livekit-server does.
func signWebhook(t *testing.T, key, secret, body string, now time.Time) string {
	t.Helper()
	sum := sha256.Sum256([]byte(body))
	tok, err := signAny(secret, webhookClaims{
		Issuer: key, NotBefore: now.Unix(), Expires: now.Add(5 * time.Minute).Unix(),
		Sha256: base64.StdEncoding.EncodeToString(sum[:]),
	})
	if err != nil {
		t.Fatal(err)
	}
	return tok
}

func webhookRequest(body, auth string) *http.Request {
	r := httptest.NewRequest(http.MethodPost, "/api/livekit/webhook", strings.NewReader(body))
	r.Header.Set("Authorization", auth)
	r.Header.Set("Content-Type", "application/webhook+json")
	return r
}

const joinedBody = `{"event":"participant_joined","room":{"sid":"RM_1","name":"AAAAAAAAAAAAAAAAAAAAAA"},` +
	`"participant":{"sid":"PA_1","identity":"user-1","attributes":{}},"id":"EV_1","createdAt":"1700000000"}`

func TestReceiveWebhook(t *testing.T) {
	now := time.Now()
	tok := signWebhook(t, testKey, testSecret, joinedBody, now)
	for _, auth := range []string{tok, "Bearer " + tok} {
		ev, err := ReceiveWebhook(webhookRequest(joinedBody, auth), testKey, testSecret, now)
		if err != nil {
			t.Fatal(err)
		}
		if ev.Event != EventParticipantJoined || ev.RoomName() != "AAAAAAAAAAAAAAAAAAAAAA" ||
			ev.ParticipantIdentity() != "user-1" || ev.ParticipantSid() != "PA_1" {
			t.Fatalf("event %+v", ev)
		}
	}
}

func TestReceiveWebhookRejects(t *testing.T) {
	now := time.Now()
	good := signWebhook(t, testKey, testSecret, joinedBody, now)
	cases := map[string]struct {
		body, auth string
		at         time.Time
	}{
		"no token":      {joinedBody, "", now},
		"wrong secret":  {joinedBody, signWebhook(t, testKey, "another-secret-another-secret-xx", joinedBody, now), now},
		"wrong key":     {joinedBody, signWebhook(t, "other", testSecret, joinedBody, now), now},
		"swapped body":  {strings.Replace(joinedBody, "user-1", "user-2", 1), good, now},
		"expired":       {joinedBody, good, now.Add(time.Hour)},
		"not yet valid": {joinedBody, good, now.Add(-time.Hour)},
		"alg none":      {joinedBody, "eyJhbGciOiJub25lIn0." + strings.Split(good, ".")[1] + ".", now},
		"garbage":       {joinedBody, "a.b.c", now},
		"truncated sig": {joinedBody, good[:len(good)-4], now},
	}
	for name, c := range cases {
		_, err := ReceiveWebhook(webhookRequest(c.body, c.auth), testKey, testSecret, c.at)
		if !errors.Is(err, ErrWebhookAuth) {
			t.Errorf("%s: got %v, want ErrWebhookAuth", name, err)
		}
	}
}

func TestReceiveWebhookTooLarge(t *testing.T) {
	body := strings.Repeat("x", MaxWebhookBody+1)
	if _, err := ReceiveWebhook(webhookRequest(body, signWebhook(t, testKey, testSecret, body, time.Now())), testKey, testSecret, time.Now()); err == nil {
		t.Fatal("oversized body accepted")
	}
}
