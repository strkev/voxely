package server

import (
	"errors"
	"log/slog"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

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
		// Members named with @ in the (encrypted) text: they get a push even
		// with the group muted. The server learns who, not what.
		Mentions []string `json:"mentions"`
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
	mentioned, ok := chatMentions(g, u.ID, req.Mentions)
	if !ok {
		writeError(w, http.StatusBadRequest, "Invalid mentions")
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
		s.hub.ChatMessagePush(without(notify, mentioned), g.ID, g.Name, u.ID, u.Name)
	}
	s.hub.ChatMentionPush(mentioned, g.ID, g.Name, u.Name)
	writeJSON(w, http.StatusCreated, map[string]any{"message": m})
}

// handleEditChatMessage replaces the ciphertext of one of the caller's own
// messages (within store.ChatEditWindow, in the current epoch).
func (s *Server) handleEditChatMessage(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	var req struct {
		Ciphertext []byte `json:"ciphertext"`
	}
	if !readJSONLimit(w, r, &req, store.MaxChatCiphertext*4/3+1024) {
		return
	}
	g, ok := s.groupActor(w, r, u)
	if !ok {
		return
	}
	if !s.chatLimiter.Allow(u.ID) {
		writeError(w, http.StatusTooManyRequests, "You are editing messages too fast.")
		return
	}
	id := r.PathValue("msgId")
	if !validate.UUID(id) || len(req.Ciphertext) < 28 || len(req.Ciphertext) > store.MaxChatCiphertext {
		writeError(w, http.StatusBadRequest, "Invalid message")
		return
	}
	m, err := s.store.EditChatMessage(r.Context(), g.ID, u.ID, id, req.Ciphertext)
	if !s.chatMessageError(w, err, "edit chat message") {
		return
	}
	s.hub.ChatMessageUpdate(memberIDs(g), g.ID, m)
	writeJSON(w, http.StatusOK, map[string]any{"message": m})
}

// handleDeleteChatMessage deletes the text of one of the caller's own
// messages for everyone. A tombstone stays in its place.
func (s *Server) handleDeleteChatMessage(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	g, ok := s.groupActor(w, r, u)
	if !ok {
		return
	}
	if !s.chatLimiter.Allow(u.ID) {
		writeError(w, http.StatusTooManyRequests, "You are deleting messages too fast.")
		return
	}
	id := r.PathValue("msgId")
	if !validate.UUID(id) {
		writeError(w, http.StatusBadRequest, "Invalid message")
		return
	}
	m, wasPinned, err := s.store.DeleteChatMessage(r.Context(), g.ID, u.ID, id)
	if !s.chatMessageError(w, err, "delete chat message") {
		return
	}
	s.hub.ChatMessageUpdate(memberIDs(g), g.ID, m)
	if wasPinned {
		s.hub.ChatPins(memberIDs(g), g.ID)
	}
	writeJSON(w, http.StatusOK, map[string]any{"message": m})
}

// handleChatPins lists the pinned messages the caller can read.
func (s *Server) handleChatPins(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	g, ok := s.groupActor(w, r, u)
	if !ok {
		return
	}
	pins, err := s.store.ChatPins(r.Context(), g.ID, u.ID)
	if err != nil {
		s.internalError(w, "chat pins", err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"pins": pins})
}

// handlePinChatMessage pins (PUT) or unpins (DELETE) a message for the whole
// group. Any member can, for a message they can read.
func (s *Server) handlePinChatMessage(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	g, ok := s.groupActor(w, r, u)
	if !ok {
		return
	}
	if !s.chatLimiter.Allow(u.ID) {
		writeError(w, http.StatusTooManyRequests, "You are pinning messages too fast.")
		return
	}
	id := r.PathValue("msgId")
	if !validate.UUID(id) {
		writeError(w, http.StatusBadRequest, "Invalid message")
		return
	}
	err := s.store.PinChatMessage(r.Context(), g.ID, u.ID, id, r.Method == http.MethodPut)
	if !s.chatMessageError(w, err, "pin chat message") {
		return
	}
	s.hub.ChatPins(memberIDs(g), g.ID)
	w.WriteHeader(http.StatusNoContent)
}

// handleChatResponses returns the encrypted responses to some cards (votes,
// RSVPs, ticked items, random seeds): ?ids=id,id.
func (s *Server) handleChatResponses(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	g, ok := s.groupActor(w, r, u)
	if !ok {
		return
	}
	ids := strings.Split(r.URL.Query().Get("ids"), ",")
	if len(ids) == 0 || len(ids) > store.MaxResponseCards {
		writeError(w, http.StatusBadRequest, "Invalid cards")
		return
	}
	for _, id := range ids {
		if !validate.UUID(id) {
			writeError(w, http.StatusBadRequest, "Invalid cards")
			return
		}
	}
	responses, err := s.store.CardResponses(r.Context(), g.ID, u.ID, ids)
	if err != nil {
		s.internalError(w, "chat responses", err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"responses": responses})
}

// handleRespondToCard stores (PUT) or takes back (DELETE) the caller's
// response to a card.
func (s *Server) handleRespondToCard(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	var req struct {
		Epoch      int    `json:"epoch"`
		Ciphertext []byte `json:"ciphertext"`
	}
	if r.Method == http.MethodPut && !readJSONLimit(w, r, &req, store.MaxChatResponse*4/3+256) {
		return
	}
	g, ok := s.groupActor(w, r, u)
	if !ok {
		return
	}
	if !s.chatLimiter.Allow(u.ID) {
		writeError(w, http.StatusTooManyRequests, "You are going too fast.")
		return
	}
	id := r.PathValue("msgId")
	if !validate.UUID(id) {
		writeError(w, http.StatusBadRequest, "Invalid card")
		return
	}
	var ciphertext []byte
	if r.Method == http.MethodPut {
		if req.Epoch < 1 || len(req.Ciphertext) < 28 || len(req.Ciphertext) > store.MaxChatResponse {
			writeError(w, http.StatusBadRequest, "Invalid response")
			return
		}
		ciphertext = req.Ciphertext
	}
	v, err := s.store.RespondToCard(r.Context(), g.ID, u.ID, id, req.Epoch, ciphertext)
	if errors.Is(err, store.ErrEpochStale) {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "The chat key changed", "code": "epoch_stale"})
		return
	}
	if !s.chatMessageError(w, err, "card response") {
		return
	}
	s.hub.ChatResponse(memberIDs(g), g.ID, v)
	writeJSON(w, http.StatusOK, map[string]any{"response": v})
}

// handleChatReminders lists the caller's reminders in a group.
func (s *Server) handleChatReminders(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	g, ok := s.groupActor(w, r, u)
	if !ok {
		return
	}
	list, err := s.store.ChatReminders(r.Context(), g.ID, u.ID)
	if err != nil {
		s.internalError(w, "chat reminders", err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"reminders": list})
}

// handleChatReminder sets (PUT {kind, at}) or cancels (DELETE) the caller's
// reminder for an event or countdown card. Only the time reaches the server.
func (s *Server) handleChatReminder(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	var req struct {
		Kind string    `json:"kind"`
		At   time.Time `json:"at"`
	}
	if r.Method == http.MethodPut && !readJSONLimit(w, r, &req, 256) {
		return
	}
	g, ok := s.groupActor(w, r, u)
	if !ok {
		return
	}
	id := r.PathValue("msgId")
	if !validate.UUID(id) {
		writeError(w, http.StatusBadRequest, "Invalid card")
		return
	}
	if r.Method == http.MethodDelete {
		if err := s.store.DeleteChatReminder(r.Context(), g.ID, u.ID, id); err != nil {
			s.internalError(w, "delete chat reminder", err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
		return
	}
	now := time.Now()
	if (req.Kind != "event" && req.Kind != "countdown") || req.At.Before(now.Add(-time.Minute)) || req.At.After(now.Add(store.MaxReminderAhead)) {
		writeError(w, http.StatusBadRequest, "Invalid reminder")
		return
	}
	if !s.chatMessageError(w, s.store.SetChatReminder(r.Context(), g.ID, u.ID, id, req.Kind, req.At), "set chat reminder") {
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// chatMessageError answers an edit or delete that failed; true when err is nil.
func (s *Server) chatMessageError(w http.ResponseWriter, err error, what string) bool {
	switch {
	case err == nil:
		return true
	case errors.Is(err, store.ErrNotFound):
		writeError(w, http.StatusNotFound, "Message not found")
	case errors.Is(err, store.ErrNotSender):
		writeError(w, http.StatusForbidden, "You can only change your own messages")
	case errors.Is(err, store.ErrMessageDeleted):
		writeJSON(w, http.StatusConflict, map[string]string{"error": "The message was deleted", "code": "deleted"})
	case errors.Is(err, store.ErrEditWindow):
		writeJSON(w, http.StatusConflict, map[string]string{"error": "Messages can only be edited for 30 minutes", "code": "edit_window"})
	case errors.Is(err, store.ErrEpochStale):
		writeJSON(w, http.StatusConflict, map[string]string{"error": "The group members changed, so this message can no longer be edited", "code": "epoch_stale"})
	default:
		s.internalError(w, what, err)
	}
	return false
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

// chatMentions checks the members a message mentions: other members of the
// group, each once. Unknown ids are refused (not silently dropped), so a
// client bug shows up.
func chatMentions(g store.Group, senderID string, ids []string) ([]string, bool) {
	if len(ids) > store.MaxChatMentions {
		return nil, false
	}
	member := make(map[string]bool, len(g.Members))
	for _, m := range g.Members {
		member[m.ID] = true
	}
	seen := make(map[string]bool, len(ids))
	out := make([]string, 0, len(ids))
	for _, id := range ids {
		if !member[id] {
			return nil, false
		}
		if id == senderID || seen[id] {
			continue
		}
		seen[id] = true
		out = append(out, id)
	}
	return out, true
}

// without returns ids minus those in drop.
func without(ids, drop []string) []string {
	if len(drop) == 0 {
		return ids
	}
	out := make([]string, 0, len(ids))
	for _, id := range ids {
		if !slices.Contains(drop, id) {
			out = append(out, id)
		}
	}
	return out
}
