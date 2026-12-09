package livekit

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

// RoomService calls LiveKit's server API (Twirp over HTTP+JSON) on the
// internal address. Used to take a participant out of the media session
// when they lose access to a room.
type RoomService struct {
	BaseURL   string // e.g. http://127.0.0.1:7880
	APIKey    string
	APISecret string
	Client    *http.Client
}

// RemoveParticipant disconnects one identity from a room. A participant
// who is not connected is not an error.
func (r RoomService) RemoveParticipant(ctx context.Context, room, identity string) error {
	return r.call(ctx, "RemoveParticipant", room, map[string]string{"room": room, "identity": identity})
}

// DeleteRoom ends a room for everyone in it.
func (r RoomService) DeleteRoom(ctx context.Context, room string) error {
	return r.call(ctx, "DeleteRoom", room, map[string]string{"room": room})
}

func (r RoomService) call(ctx context.Context, method, room string, body any) error {
	if r.BaseURL == "" {
		return nil
	}
	now := time.Now()
	token, err := sign(r.APISecret, claims{
		Issuer:    r.APIKey,
		NotBefore: now.Add(-10 * time.Second).Unix(),
		Expires:   now.Add(time.Minute).Unix(),
		Video:     VideoGrant{Room: room, RoomAdmin: true, RoomCreate: true},
	})
	if err != nil {
		return err
	}
	b, _ := json.Marshal(body)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost,
		strings.TrimRight(r.BaseURL, "/")+"/twirp/livekit.RoomService/"+method, bytes.NewReader(b))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+token)
	client := r.Client
	if client == nil {
		client = &http.Client{Timeout: 10 * time.Second}
	}
	res, err := client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	msg, _ := io.ReadAll(io.LimitReader(res.Body, 2048))
	switch {
	case res.StatusCode < 300:
		return nil
	case res.StatusCode == http.StatusNotFound:
		return nil // room or participant already gone
	case res.StatusCode == http.StatusUnauthorized || res.StatusCode == http.StatusForbidden:
		// LiveKit echoes the token in this error; keep it out of the logs.
		return fmt.Errorf("livekit %s: %s (check LIVEKIT_API_KEY/SECRET)", method, res.Status)
	default:
		return fmt.Errorf("livekit %s: %s: %s", method, res.Status, strings.TrimSpace(string(msg)))
	}
}
