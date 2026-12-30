package server

import (
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/strkev/voxely/internal/livekit"
	"github.com/strkev/voxely/internal/realtime"
	"github.com/strkev/voxely/internal/store"
	"github.com/strkev/voxely/internal/validate"
)

func defaultRoomName() string {
	n, _ := rand.Int(rand.Reader, big.NewInt(90000))
	return fmt.Sprintf("Room %d", 10000+n.Int64())
}

func (s *Server) handleCreateRoom(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	var req struct {
		Name string `json:"name"`
	}
	if r.ContentLength != 0 {
		if !readJSON(w, r, &req) {
			return
		}
	}
	if !s.roomLimiter.Allow(u.ID) {
		writeError(w, http.StatusTooManyRequests, "Too many rooms created, please wait.")
		return
	}
	name, ok := validate.RoomName(req.Name)
	if !ok {
		writeError(w, http.StatusBadRequest, "Room name must be at most 60 characters")
		return
	}
	if name == "" {
		name = defaultRoomName()
	}
	creator := u.ID
	room := store.Room{ID: validate.NewRoomID(), Name: name, Kind: "room", CreatedBy: &creator}
	if err := s.store.CreateRoom(r.Context(), room, nil); err != nil {
		s.internalError(w, "create room", err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"room": room})
}

func (s *Server) roomAccess(w http.ResponseWriter, r *http.Request, userID, roomID string) (store.Room, bool) {
	if !validate.RoomID(roomID) {
		writeError(w, http.StatusNotFound, "Room not found")
		return store.Room{}, false
	}
	room, err := s.hub.CheckRoomAccess(r.Context(), userID, roomID)
	switch {
	case errors.Is(err, store.ErrNotFound):
		writeError(w, http.StatusNotFound, "Room not found")
		return room, false
	case errors.Is(err, realtime.ErrNoAccess):
		writeError(w, http.StatusForbidden, "You are not allowed to join this room")
		return room, false
	case err != nil:
		s.internalError(w, "room access", err)
		return room, false
	}
	return room, true
}

func (s *Server) handleGetRoom(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	room, ok := s.roomAccess(w, r, u.ID, r.PathValue("id"))
	if !ok {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"room": room})
}

// handleLiveKitToken issues a media token. The identity and display name come
// from the authenticated session – never from the client. No encryption key
// is involved: room keys are generated and exchanged by the clients only.
func (s *Server) handleLiveKitToken(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	var req struct {
		RoomID string `json:"roomId"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	if !s.tokenLimiter.Allow(u.ID) {
		writeError(w, http.StatusTooManyRequests, "Too many requests, please wait.")
		return
	}
	room, ok := s.roomAccess(w, r, u.ID, req.RoomID)
	if !ok {
		return
	}
	// The user must have joined the room over the realtime channel first; that
	// is where membership and the key exchange are coordinated.
	if !s.hub.UserInRoom(u.ID, room.ID) {
		writeError(w, http.StatusConflict, "Join the room first")
		return
	}
	ttl := 6 * time.Hour
	if s.hub.IsGuest(u.ID) {
		ttl = guestTokenTTL
	}
	meta, _ := json.Marshal(map[string]string{"avatarColor": u.AvatarColor})
	token, err := livekit.NewToken(livekit.TokenParams{
		APIKey:    s.cfg.LiveKitAPIKey,
		APISecret: s.cfg.LiveKitAPISecret,
		Room:      room.ID,
		Identity:  u.ID,
		Name:      u.Name,
		Metadata:  string(meta),
		TTL:       ttl,
	}, time.Now())
	if err != nil {
		s.internalError(w, "livekit token", err)
		return
	}
	url := s.cfg.LiveKitPublicURL
	if url == "" {
		// Same origin; the Go server proxies /rtc to LiveKit.
		origin := s.cfg.PublicOrigin
		if o := r.Header.Get("Origin"); slices.Contains(s.cfg.AllowedOrigins(), o) {
			origin = o
		}
		if after, ok := strings.CutPrefix(origin, "https://"); ok {
			url = "wss://" + after
		} else {
			url = "ws://" + strings.TrimPrefix(origin, "http://")
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"token": token, "url": url})
}
