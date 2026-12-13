// Package livekit creates LiveKit access tokens. A LiveKit token is a plain
// HS256 JWT with a "video" grant, so no SDK is required.
// See https://docs.livekit.io/home/get-started/authentication/
package livekit

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"time"
)

type VideoGrant struct {
	RoomJoin       bool   `json:"roomJoin"`
	Room           string `json:"room"`
	CanPublish     bool   `json:"canPublish"`
	CanSubscribe   bool   `json:"canSubscribe"`
	CanPublishData bool   `json:"canPublishData"`
	// Participants may not change their own name/metadata: identity and name
	// are authoritative values from the Voxely server.
	CanUpdateOwnMetadata bool `json:"canUpdateOwnMetadata"`
	// Server-side administration (RoomService), never in a participant token.
	RoomAdmin  bool `json:"roomAdmin,omitempty"`
	RoomCreate bool `json:"roomCreate,omitempty"`
}

type claims struct {
	Issuer    string     `json:"iss"`
	Subject   string     `json:"sub"`
	Name      string     `json:"name,omitempty"`
	Metadata  string     `json:"metadata,omitempty"`
	NotBefore int64      `json:"nbf"`
	Expires   int64      `json:"exp"`
	Video     VideoGrant `json:"video"`
}

type TokenParams struct {
	APIKey    string
	APISecret string
	Room      string
	Identity  string
	Name      string
	Metadata  string
	TTL       time.Duration
}

// NewToken signs a LiveKit join token.
func NewToken(p TokenParams, now time.Time) (string, error) {
	return sign(p.APISecret, claims{
		Issuer:    p.APIKey,
		Subject:   p.Identity,
		Name:      p.Name,
		Metadata:  p.Metadata,
		NotBefore: now.Add(-10 * time.Second).Unix(),
		Expires:   now.Add(p.TTL).Unix(),
		Video: VideoGrant{
			RoomJoin:       true,
			Room:           p.Room,
			CanPublish:     true,
			CanSubscribe:   true,
			CanPublishData: true,
		},
	})
}

func sign(secret string, c claims) (string, error) {
	return signAny(secret, c)
}

func signAny(secret string, c any) (string, error) {
	header := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"HS256","typ":"JWT"}`))
	body, err := json.Marshal(c)
	if err != nil {
		return "", err
	}
	signingInput := header + "." + base64.RawURLEncoding.EncodeToString(body)
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(signingInput))
	return signingInput + "." + base64.RawURLEncoding.EncodeToString(mac.Sum(nil)), nil
}
