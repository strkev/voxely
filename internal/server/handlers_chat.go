package server

import (
	"errors"
	"log/slog"
	"net/http"
	"strconv"

	"github.com/strkev/voxely/internal/store"
	"github.com/strkev/voxely/internal/validate"
)

// Group chat: persistent and end-to-end encrypted (see store/chat.go and
// KONZEPT_GRUPPENCHAT.md). The server checks membership, epochs and sizes;
// it never sees a key or a plaintext. Every endpoint is members only.

// handleChatKeys returns everything a member's browser needs to read and
// write: the current epoch and whether it is still valid, the epoch keys
// wrapped for the caller, and the members' public account keys (to wrap the
// next epoch for them).
func (s *Server) handleChatKeys(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	g, ok := s.groupActor(w, r, u)
	if !ok {
		return
	}
	epoch, current, err := s.store.ChatState(r.Context(), g.ID)
	if err != nil {
		s.internalError(w, "chat state", err)
		return
	}
	keys, err := s.store.ChatKeys(r.Context(), g.ID, u.ID)
	if err != nil {
		s.internalError(w, "chat keys", err)
		return
	}
	members, err := s.store.ChatMembers(r.Context(), g.ID)
	if err != nil {
		s.internalError(w, "chat members", err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"epoch": epoch, "current": current, "keys": keys, "members": members,
	})
}

func (s *Server) handleCreateChatEpoch(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	var req struct {
		Epoch int                 `json:"epoch"`
		Keys  []store.NewEpochKey `json:"keys"`
	}
	// ~250 bytes of JSON per member.
	if !readJSONLimit(w, r, &req, 64<<10) {
		return
	}
	g, ok := s.groupActor(w, r, u)
	if !ok {
		return
	}
	if !s.epochLimiter.Allow(u.ID) {
		writeError(w, http.StatusTooManyRequests, "Too many key changes, please wait.")
		return
	}
	if req.Epoch < 1 || len(req.Keys) == 0 || len(req.Keys) > store.MaxGroupMembers {
		writeError(w, http.StatusBadRequest, "Invalid epoch")
		return
	}
	for _, k := range req.Keys {
		if !validate.UUID(k.UserID) || len(k.Wrapped) != store.ChatWrappedKeyLen || len(k.Signature) != store.ChatSignatureLen {
			writeError(w, http.StatusBadRequest, "Invalid epoch key")
			return
		}
	}
	switch err := s.store.CreateChatEpoch(r.Context(), g.ID, u.ID, req.Epoch, req.Keys); {
	case errors.Is(err, store.ErrConflict):
		writeJSON(w, http.StatusConflict, map[string]string{"error": "Someone else started a new epoch", "code": "epoch_taken"})
		return
	case errors.Is(err, store.ErrMembersChanged):
		writeJSON(w, http.StatusConflict, map[string]string{"error": "The group members changed", "code": "members_changed"})
		return
	case errors.Is(err, store.ErrNoAccountKeys):
		writeJSON(w, http.StatusConflict, map[string]string{"error": "Sign in again to unlock the group chat", "code": "no_account_keys"})
		return
	case errors.Is(err, store.ErrNotFound):
		writeError(w, http.StatusNotFound, "Group not found")
		return
	case err != nil:
		s.internalError(w, "create chat epoch", err)
		return
	}
	s.hub.ChatEpoch(memberIDs(g), g.ID, req.Epoch)
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleChatMessages(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	g, ok := s.groupActor(w, r, u)
	if !ok {
		return
	}
	var before int64
	if v := r.URL.Query().Get("before"); v != "" {
		n, err := strconv.ParseInt(v, 10, 64)
		if err != nil || n < 1 {
			writeError(w, http.StatusBadRequest, "Invalid cursor")
			return
		}
		before = n
	}
	limit := 50
	if v := r.URL.Query().Get("limit"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 || n > store.ChatPageMax {
			writeError(w, http.StatusBadRequest, "Invalid limit")
			return
		}
		limit = n
	}
	msgs, err := s.store.ChatMessages(r.Context(), g.ID, u.ID, before, limit)
	if err != nil {
		s.internalError(w, "chat messages", err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"messages": msgs, "hasMore": len(msgs) == limit})
}

func (s *Server) handlePostChatMessage(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	var req struct {
		ID         string `json:"id"`
		Epoch      int    `json:"epoch"`
		Ciphertext []byte `json:"ciphertext"`
	}
	// Base64 makes the ciphertext a third larger.
	if !readJSONLimit(w, r, &req, store.MaxChatCiphertext*4/3+1024) {
		return
	}
	g, ok := s.groupActor(w, r, u)
	if !ok {
		return
	}
	if !s.chatLimiter.Allow(u.ID) {
		writeError(w, http.StatusTooManyRequests, "You are sending messages too fast.")
		return
	}
	// 12-byte IV + 16-byte tag at least.
	if !validate.UUID(req.ID) || req.Epoch < 1 || len(req.Ciphertext) < 28 || len(req.Ciphertext) > store.MaxChatCiphertext {
		writeError(w, http.StatusBadRequest, "Invalid message")
		return
	}
	m, err := s.store.PostChatMessage(r.Context(), g.ID, u.ID, req.ID, req.Epoch, req.Ciphertext)
	switch {
	case errors.Is(err, store.ErrEpochStale):
		writeJSON(w, http.StatusConflict, map[string]string{"error": "The chat key changed", "code": "epoch_stale"})
		return
	case errors.Is(err, store.ErrConflict):
		writeJSON(w, http.StatusConflict, map[string]string{"error": "Message already sent", "code": "duplicate"})
		return
	case errors.Is(err, store.ErrNotFound):
		writeError(w, http.StatusNotFound, "Group not found")
		return
	case err != nil:
		s.internalError(w, "post chat message", err)
		return
	}
	s.hub.ChatMessage(memberIDs(g), g.ID, m)
	// The sender has read everything up to their own message.
	if err := s.store.MarkGroupChatRead(r.Context(), g.ID, u.ID, m.Seq); err != nil {
		slog.Warn("mark own message read", "err", err)
	}
	if notify, err := s.store.GroupMemberIDs(r.Context(), g.ID, true); err != nil {
		slog.Error("chat push members", "err", err)
	} else {
		s.hub.ChatMessagePush(notify, g.ID, g.Name, u.ID, u.Name)
	}
	writeJSON(w, http.StatusCreated, map[string]any{"message": m})
}

// handleChatRead marks the group chat as read up to a message (seq). The
// user's other devices update their unread badge.
func (s *Server) handleChatRead(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	var req struct {
		Seq int64 `json:"seq"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	if req.Seq < 0 {
		writeError(w, http.StatusBadRequest, "Invalid position")
		return
	}
	g, ok := s.groupActor(w, r, u)
	if !ok {
		return
	}
	if err := s.store.MarkGroupChatRead(r.Context(), g.ID, u.ID, req.Seq); err != nil {
		s.internalError(w, "chat read", err)
		return
	}
	s.hub.EmitToUser(u.ID, "chat:read", map[string]any{"groupId": g.ID, "seq": req.Seq})
	w.WriteHeader(http.StatusNoContent)
}
