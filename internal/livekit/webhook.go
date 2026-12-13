package livekit

import (
	"crypto/hmac"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

// Webhook events Voxely acts on. LiveKit sends more (track_published, …);
// those are accepted and ignored.
const (
	EventParticipantJoined = "participant_joined"
	EventParticipantLeft   = "participant_left"
	EventRoomFinished      = "room_finished"
)

// MaxWebhookBody bounds a webhook request body; real events are a few KiB.
const MaxWebhookBody = 1 << 20

// WebhookEvent is the part of LiveKit's WebhookEvent (protojson) Voxely uses.
type WebhookEvent struct {
	ID    string `json:"id"`
	Event string `json:"event"`
	Room  *struct {
		Name string `json:"name"`
		Sid  string `json:"sid"`
	} `json:"room"`
	Participant *struct {
		Identity string `json:"identity"`
		Sid      string `json:"sid"`
	} `json:"participant"`
}

// RoomName returns the room the event is about ("" if none).
func (e WebhookEvent) RoomName() string {
	if e.Room == nil {
		return ""
	}
	return e.Room.Name
}

// ParticipantIdentity returns the participant the event is about ("" if none).
func (e WebhookEvent) ParticipantIdentity() string {
	if e.Participant == nil {
		return ""
	}
	return e.Participant.Identity
}

// ParticipantSid returns the participant session id ("" if none).
func (e WebhookEvent) ParticipantSid() string {
	if e.Participant == nil {
		return ""
	}
	return e.Participant.Sid
}

var ErrWebhookAuth = errors.New("webhook: invalid signature")

// ReceiveWebhook reads and authenticates a webhook request from the LiveKit
// server. LiveKit signs each delivery with a JWT (HS256, API key as issuer)
// in the Authorization header; its "sha256" claim is the base64 SHA-256 of
// the body, so the body cannot be swapped under a valid token.
// See https://docs.livekit.io/home/server/webhooks/
func ReceiveWebhook(r *http.Request, apiKey, apiSecret string, now time.Time) (WebhookEvent, error) {
	var ev WebhookEvent
	body, err := io.ReadAll(io.LimitReader(r.Body, MaxWebhookBody+1))
	if err != nil {
		return ev, fmt.Errorf("webhook: read body: %w", err)
	}
	if len(body) > MaxWebhookBody {
		return ev, errors.New("webhook: body too large")
	}
	token := strings.TrimSpace(r.Header.Get("Authorization"))
	token = strings.TrimPrefix(token, "Bearer ")
	var c struct {
		Issuer    string `json:"iss"`
		NotBefore int64  `json:"nbf"`
		Expires   int64  `json:"exp"`
		Sha256    string `json:"sha256"`
	}
	if err := verify(token, apiSecret, &c); err != nil {
		return ev, err
	}
	if apiKey == "" || subtle.ConstantTimeCompare([]byte(c.Issuer), []byte(apiKey)) != 1 {
		return ev, ErrWebhookAuth
	}
	const leeway = 60 // seconds of clock skew between the two services
	unix := now.Unix()
	if c.Expires == 0 || unix > c.Expires+leeway || (c.NotBefore != 0 && unix < c.NotBefore-leeway) {
		return ev, ErrWebhookAuth
	}
	sum := sha256.Sum256(body)
	if subtle.ConstantTimeCompare([]byte(c.Sha256), []byte(base64.StdEncoding.EncodeToString(sum[:]))) != 1 {
		return ev, ErrWebhookAuth
	}
	if err := json.Unmarshal(body, &ev); err != nil {
		return ev, fmt.Errorf("webhook: decode: %w", err)
	}
	return ev, nil
}

// verify checks an HS256 JWT and decodes its claims into dst.
func verify(token, secret string, dst any) error {
	if secret == "" {
		return ErrWebhookAuth
	}
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return ErrWebhookAuth
	}
	head, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return ErrWebhookAuth
	}
	var h struct {
		Alg string `json:"alg"`
	}
	if json.Unmarshal(head, &h) != nil || h.Alg != "HS256" {
		return ErrWebhookAuth
	}
	sig, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil {
		return ErrWebhookAuth
	}
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(parts[0] + "." + parts[1]))
	if !hmac.Equal(sig, mac.Sum(nil)) {
		return ErrWebhookAuth
	}
	payload, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil || json.Unmarshal(payload, dst) != nil {
		return ErrWebhookAuth
	}
	return nil
}
