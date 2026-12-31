package server

import (
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/strkev/voxely/internal/push"
	"github.com/strkev/voxely/internal/store"
	"github.com/strkev/voxely/internal/validate"
)

func (s *Server) internalError(w http.ResponseWriter, what string, err error) {
	slog.Error(what, "err", err)
	writeError(w, http.StatusInternalServerError, "Internal server error")
}

func (s *Server) handleFriends(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	friends, err := s.store.Friends(r.Context(), u.ID)
	if err != nil {
		s.internalError(w, "list friends", err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"friends": friends})
}

func (s *Server) handleRequests(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	in, err := s.store.IncomingRequests(r.Context(), u.ID)
	if err != nil {
		s.internalError(w, "incoming requests", err)
		return
	}
	out, err := s.store.OutgoingRequests(r.Context(), u.ID)
	if err != nil {
		s.internalError(w, "outgoing requests", err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"incoming": in, "outgoing": out})
}

func (s *Server) handleSendRequest(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	var req struct {
		Name string `json:"name"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	if !s.friendLimiter.Allow(u.ID) {
		writeError(w, http.StatusTooManyRequests, "Too many friend requests. Please wait a moment.")
		return
	}
	name := strings.TrimSpace(req.Name)
	if name == "" || len(name) > 128 {
		writeError(w, http.StatusBadRequest, "A valid username is required")
		return
	}
	target, err := s.store.UserByName(r.Context(), name)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "User not found")
		return
	}
	if err != nil {
		s.internalError(w, "find user", err)
		return
	}
	if target.ID == u.ID {
		writeError(w, http.StatusBadRequest, "You cannot send a friend request to yourself")
		return
	}
	if ok, err := s.store.AreFriends(r.Context(), u.ID, target.ID); err != nil {
		s.internalError(w, "are friends", err)
		return
	} else if ok {
		writeError(w, http.StatusConflict, "You are already friends with this user")
		return
	}
	if exists, err := s.store.RequestExistsBetween(r.Context(), u.ID, target.ID); err != nil {
		s.internalError(w, "request exists", err)
		return
	} else if exists {
		writeError(w, http.StatusConflict, "A friend request already exists between you and this user")
		return
	}
	fr, err := s.store.CreateRequest(r.Context(), u.ID, target.ID)
	if errors.Is(err, store.ErrConflict) {
		writeError(w, http.StatusConflict, "A friend request already exists between you and this user")
		return
	}
	if err != nil {
		s.internalError(w, "create request", err)
		return
	}
	sender := u
	receiver := target.PublicUser
	fr.Sender, fr.Receiver = &sender, &receiver
	s.hub.EmitToUser(target.ID, "friend:request-received", map[string]any{
		"id": fr.ID, "senderId": u.ID, "sender": sender, "createdAt": fr.CreatedAt,
	})
	s.hub.NotifyIfOffline(target.ID, push.Message{
		Type: "friend-request", Title: u.Name, Body: "sent you a friend request",
		Tag: "friend-request-" + u.ID, URL: "/dashboard", TTL: 24 * time.Hour,
	})
	writeJSON(w, http.StatusCreated, map[string]any{"request": fr})
}

func (s *Server) handleAcceptRequest(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	id := r.PathValue("id")
	if !validate.UUID(id) {
		writeError(w, http.StatusBadRequest, "Invalid request ID")
		return
	}
	fr, err := s.store.RequestByID(r.Context(), id)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "Friend request not found")
		return
	}
	if err != nil {
		s.internalError(w, "get request", err)
		return
	}
	if fr.ReceiverID != u.ID {
		writeError(w, http.StatusForbidden, "You can only accept requests sent to you")
		return
	}
	if err := s.store.AcceptRequest(r.Context(), fr); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeError(w, http.StatusNotFound, "Friend request not found")
			return
		}
		s.internalError(w, "accept request", err)
		return
	}
	friend, err := s.store.UserByID(r.Context(), fr.SenderID)
	if err != nil {
		s.internalError(w, "get friend", err)
		return
	}
	s.hub.InvalidateFriends(r.Context(), u.ID, fr.SenderID)
	s.hub.EmitToUser(fr.SenderID, "friend:request-accepted", map[string]any{"requestId": id, "friend": u})
	s.hub.GroupsChanged(u.ID, fr.SenderID) // an earlier 1:1 chat is back
	// Exchange presence immediately.
	if st, online := s.hub.Presence(u.ID); online {
		s.hub.EmitToUser(fr.SenderID, "friend:online", map[string]any{"userId": u.ID, "status": st})
	}
	if st, online := s.hub.Presence(fr.SenderID); online {
		s.hub.EmitToUser(u.ID, "friend:online", map[string]any{"userId": fr.SenderID, "status": st})
	}
	writeJSON(w, http.StatusOK, map[string]any{"friend": friend.PublicUser})
}

func (s *Server) handleDeclineRequest(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	id := r.PathValue("id")
	if !validate.UUID(id) {
		writeError(w, http.StatusBadRequest, "Invalid request ID")
		return
	}
	fr, err := s.store.RequestByID(r.Context(), id)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "Friend request not found")
		return
	}
	if err != nil {
		s.internalError(w, "get request", err)
		return
	}
	if fr.SenderID != u.ID && fr.ReceiverID != u.ID {
		writeError(w, http.StatusForbidden, "You are not part of this friend request")
		return
	}
	if err := s.store.DeleteRequest(r.Context(), id); err != nil {
		s.internalError(w, "delete request", err)
		return
	}
	other := fr.SenderID
	if other == u.ID {
		other = fr.ReceiverID
	}
	s.hub.EmitToUser(other, "friend:request-declined", map[string]string{"requestId": id})
	writeJSON(w, http.StatusOK, map[string]string{"message": "Friend request removed"})
}

func (s *Server) handleRemoveFriend(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	fid := r.PathValue("friendId")
	if !validate.UUID(fid) {
		writeError(w, http.StatusBadRequest, "Invalid friend ID")
		return
	}
	removed, err := s.store.RemoveFriendship(r.Context(), u.ID, fid)
	if err != nil {
		s.internalError(w, "remove friend", err)
		return
	}
	if !removed {
		writeError(w, http.StatusNotFound, "Friendship not found")
		return
	}
	s.hub.InvalidateFriends(r.Context(), u.ID, fid)
	s.hub.EmitToUser(fid, "friend:removed", map[string]string{"userId": u.ID})
	s.hub.GroupsChanged(u.ID, fid) // their 1:1 chat is closed
	writeJSON(w, http.StatusOK, map[string]string{"message": "Friend removed"})
}
