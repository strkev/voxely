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

// Stored chat of a group or of two friends: end-to-end encrypted (see
// store/chat.go and KONZEPT_GRUPPENCHAT.md). The server checks membership,
// epochs and sizes; it never sees a key or a plaintext. Every endpoint is
// members only. For zero knowledge chats see store/heldchat.go.

// chatActor loads the chat (a group or a 1:1 chat) for one of its members.
func (s *Server) chatActor(w http.ResponseWriter, r *http.Request, u store.PublicUser) (store.Group, bool) {
	id := r.PathValue("id")
	if !validate.RoomID(id) {
		writeError(w, http.StatusNotFound, "Chat not found")
		return store.Group{}, false
	}
	g, err := s.store.ChatForUser(r.Context(), id, u.ID)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "Chat not found")
		return g, false
	}
	if err != nil {
		s.internalError(w, "load chat", err)
		return g, false
	}
	return g, true
}

// handleChatKeys returns everything a member's browser needs to read and
// write: the current epoch and whether it is still valid, the epoch keys
// wrapped for the caller, and the members' public account keys (to wrap the
// next epoch for them).
func (s *Server) handleChatKeys(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	g, ok := s.chatActor(w, r, u)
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
	g, ok := s.chatActor(w, r, u)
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
		writeJSON(w, http.StatusConflict, map[string]string{"error": "Sign in again to unlock the chat", "code": "no_account_keys"})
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
	g, ok := s.chatActor(w, r, u)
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
		// An encrypted change to an earlier message (zero knowledge chats):
		// no badge and no push. The server learns that, not which change.
		Silent bool `json:"silent"`
		// With silent: when the message it changes disappears.
		ExpiresAt *time.Time `json:"expiresAt"`
	}
	// Base64 makes the ciphertext a third larger.
	if !readJSONLimit(w, r, &req, store.MaxChatCiphertext*4/3+1024) {
		return
	}
	g, ok := s.chatActor(w, r, u)
	if !ok {
		return
	}
	if !s.chatLimiter.Allow(u.ID) {
		writeError(w, http.StatusTooManyRequests, "You are sending messages too fast.")
		return
	}
	if !validChatMessage(req.ID, req.Epoch, req.Ciphertext) {
		writeError(w, http.StatusBadRequest, "Invalid message")
		return
	}
	mentioned, ok := chatMentions(g, u.ID, req.Mentions)
	if !ok {
		writeError(w, http.StatusBadRequest, "Invalid mentions")
		return
	}
	m, err := s.store.PostChatMessage(r.Context(), g.ID, u.ID, store.NewChatMessage{
		ID: req.ID, Epoch: req.Epoch, Ciphertext: req.Ciphertext, Silent: req.Silent, ExpiresAt: req.ExpiresAt,
	})
	if !s.postChatError(w, err, "post chat message") {
		return
	}
	s.hub.ChatMessage(memberIDs(g), g.ID, m)
	if req.Silent {
		writeJSON(w, http.StatusCreated, map[string]any{"message": m})
		return
	}
	// The sender has read everything up to their own message.
	if err := s.store.MarkGroupChatRead(r.Context(), g.ID, u.ID, m.Seq); err != nil {
		slog.Warn("mark own message read", "err", err)
	} else {
		s.hub.ChatReceipt(receiptMembers(g, u.ID), g.ID, u.ID, m.Seq)
	}
	if notify, err := s.store.GroupMemberIDs(r.Context(), g.ID, true); err != nil {
		slog.Error("chat push members", "err", err)
	} else {
		title, body := g.Name, u.Name+" sent a message"
		if g.Kind == store.KindDirect {
			title, body = u.Name, "sent you a message"
		}
		s.hub.ChatMessagePush(without(notify, mentioned), g.ID, title, body, u.ID)
	}
	s.hub.ChatMentionPush(mentioned, g.ID, g.Name, u.Name)
	writeJSON(w, http.StatusCreated, map[string]any{"message": m})
}

// validChatMessage: 12-byte IV + 16-byte tag at least.
func validChatMessage(id string, epoch int, ciphertext []byte) bool {
	return validate.UUID(id) && epoch >= 1 && len(ciphertext) >= 28 && len(ciphertext) <= store.MaxChatCiphertext
}

// postChatError answers a message that was not stored; true when err is nil.
func (s *Server) postChatError(w http.ResponseWriter, err error, what string) bool {
	switch {
	case err == nil:
		return true
	case errors.Is(err, store.ErrEpochStale):
		writeJSON(w, http.StatusConflict, map[string]string{"error": "The chat key changed", "code": "epoch_stale"})
	case errors.Is(err, store.ErrConflict):
		writeJSON(w, http.StatusConflict, map[string]string{"error": "Message already sent", "code": "duplicate"})
	case errors.Is(err, store.ErrChatFull):
		writeChatFull(w)
	case errors.Is(err, store.ErrNotFound):
		writeError(w, http.StatusNotFound, "Chat not found")
	default:
		s.internalError(w, what, err)
	}
	return false
}

func writeChatFull(w http.ResponseWriter) {
	writeJSON(w, http.StatusInsufficientStorage, map[string]string{
		"error": "This chat is full. Delete old messages in its settings to write on.", "code": "chat_full",
	})
}

// chatNotice is the encrypted notice for the members that comes with a change
// to the chat, so both happen or neither.
type chatNotice struct {
	ID         string `json:"id"`
	Epoch      int    `json:"epoch"`
	Ciphertext []byte `json:"ciphertext"`
}

// chatSetting starts a request that changes the chat for everyone in it:
// either friend may in a 1:1 chat, the owner and admins in a group.
func (s *Server) chatSetting(w http.ResponseWriter, r *http.Request, u store.PublicUser, n chatNotice) (g store.Group, m store.NewChatMessage, ok bool) {
	if g, ok = s.chatActor(w, r, u); !ok {
		return g, m, false
	}
	if g.Kind == store.KindGroup && g.MyRole == store.RoleMember {
		writeError(w, http.StatusForbidden, "Only the group's admins can change this")
		return g, m, false
	}
	if !s.chatLimiter.Allow(u.ID) {
		writeError(w, http.StatusTooManyRequests, "You are switching too fast.")
		return g, m, false
	}
	if !validChatMessage(n.ID, n.Epoch, n.Ciphertext) {
		writeError(w, http.StatusBadRequest, "Invalid notice")
		return g, m, false
	}
	return g, store.NewChatMessage{ID: n.ID, Epoch: n.Epoch, Ciphertext: n.Ciphertext}, true
}

// chatSettingDone answers it and tells the members.
func (s *Server) chatSettingDone(w http.ResponseWriter, g store.Group, m store.ChatMessage, err error, what string) {
	if errors.Is(err, store.ErrUnchanged) {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "Someone else just switched it", "code": "unchanged"})
		return
	}
	if !s.postChatError(w, err, what) {
		return
	}
	s.hub.ChatMessage(memberIDs(g), g.ID, m)
	s.hub.GroupsChanged(memberIDs(g)...)
	writeJSON(w, http.StatusOK, map[string]any{"message": m})
}

// handleSetChatExpiry sets after how many seconds new messages disappear.
func (s *Server) handleSetChatExpiry(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	var req struct {
		Seconds int        `json:"seconds"`
		Notice  chatNotice `json:"notice"`
	}
	if !readJSONLimit(w, r, &req, 4<<10) {
		return
	}
	g, n, ok := s.chatSetting(w, r, u, req.Notice)
	if !ok {
		return
	}
	if !store.ValidExpiry(req.Seconds) {
		writeError(w, http.StatusBadRequest, "Invalid time")
		return
	}
	m, err := s.store.SetChatExpiry(r.Context(), g.ID, u.ID, req.Seconds, n)
	s.chatSettingDone(w, g, m, err, "set chat expiry")
}

// handlePurgeChat deletes everything stored of the chat that is older than
// `days` days, for everyone in it.
func (s *Server) handlePurgeChat(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	var req struct {
		Days   int        `json:"days"`
		Notice chatNotice `json:"notice"`
	}
	if !readJSONLimit(w, r, &req, 4<<10) {
		return
	}
	g, n, ok := s.chatSetting(w, r, u, req.Notice)
	if !ok {
		return
	}
	if req.Days < 0 || req.Days > 36500 {
		writeError(w, http.StatusBadRequest, "Invalid number of days")
		return
	}
	m, before, err := s.store.PurgeChatHistory(r.Context(), g.ID, u.ID, req.Days, n)
	if err == nil {
		s.hub.ChatPurged(memberIDs(g), g.ID, before)
	}
	s.chatSettingDone(w, g, m, err, "purge chat")
}

// handleChatStorage tells how full the chat is, and how much of it is how old.
func (s *Server) handleChatStorage(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	g, ok := s.chatActor(w, r, u)
	if !ok {
		return
	}
	st, err := s.store.ChatStorage(r.Context(), g.ID)
	if err != nil {
		s.internalError(w, "chat storage", err)
		return
	}
	writeJSON(w, http.StatusOK, st)
}

// receiptMembers are the others who may see what this user has read (none if
// the user keeps it to themselves).
func receiptMembers(g store.Group, userID string) []string {
	var ids []string
	for _, m := range g.Members {
		if m.ReadSeq != nil && m.ID != userID {
			ids = append(ids, m.ID)
		}
	}
	return ids
}

// handleSetZeroKnowledge switches zero knowledge for everyone in the chat.
func (s *Server) handleSetZeroKnowledge(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	var req struct {
		On     bool       `json:"on"`
		Notice chatNotice `json:"notice"`
	}
	if !readJSONLimit(w, r, &req, 4<<10) {
		return
	}
	g, n, ok := s.chatSetting(w, r, u, req.Notice)
	if !ok {
		return
	}
	m, err := s.store.SetZeroKnowledge(r.Context(), g.ID, u.ID, req.On, n)
	s.chatSettingDone(w, g, m, err, "set zero knowledge")
}

// handleHeldMessages returns messages waiting to be stored by the caller's
// browser: ?after=seq.
func (s *Server) handleHeldMessages(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	g, ok := s.chatActor(w, r, u)
	if !ok {
		return
	}
	var after int64
	if v := r.URL.Query().Get("after"); v != "" {
		n, err := strconv.ParseInt(v, 10, 64)
		if err != nil || n < 0 {
			writeError(w, http.StatusBadRequest, "Invalid cursor")
			return
		}
		after = n
	}
	held, err := s.store.HeldMessages(r.Context(), g.ID, u.ID, after, store.ChatPageMax)
	if err != nil {
		s.internalError(w, "held messages", err)
		return
	}
	writeJSON(w, http.StatusOK, held)
}

// handleMarkStored: the caller's browser has stored the held messages up to
// seq. Those everyone has are deleted.
func (s *Server) handleMarkStored(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	var req struct {
		Seq   int64 `json:"seq"`
		Round int   `json:"round"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	g, ok := s.chatActor(w, r, u)
	if !ok {
		return
	}
	if req.Seq < 1 {
		writeError(w, http.StatusBadRequest, "Invalid position")
		return
	}
	if _, err := s.store.MarkStored(r.Context(), g.ID, u.ID, req.Round, req.Seq); err != nil {
		s.internalError(w, "mark stored", err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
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
	g, ok := s.chatActor(w, r, u)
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
	g, ok := s.chatActor(w, r, u)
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
	g, ok := s.chatActor(w, r, u)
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
	g, ok := s.chatActor(w, r, u)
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
	g, ok := s.chatActor(w, r, u)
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
	s.respond(w, r, u, false)
}

// handleReact is the same for an emoji reaction to any message.
func (s *Server) handleReact(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	s.respond(w, r, u, true)
}

func (s *Server) respond(w http.ResponseWriter, r *http.Request, u store.PublicUser, reaction bool) {
	limit := store.MaxChatResponse
	if reaction {
		limit = store.MaxReaction
	}
	var req struct {
		Epoch      int    `json:"epoch"`
		Ciphertext []byte `json:"ciphertext"`
	}
	if r.Method == http.MethodPut && !readJSONLimit(w, r, &req, int64(limit)*4/3+256) {
		return
	}
	g, ok := s.chatActor(w, r, u)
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
		if req.Epoch < 1 || len(req.Ciphertext) < 28 || len(req.Ciphertext) > limit {
			writeError(w, http.StatusBadRequest, "Invalid response")
			return
		}
		ciphertext = req.Ciphertext
	}
	v, err := s.store.RespondToCard(r.Context(), g.ID, u.ID, id, req.Epoch, ciphertext, reaction)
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
	g, ok := s.chatActor(w, r, u)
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
	g, ok := s.chatActor(w, r, u)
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
	case errors.Is(err, store.ErrMessageHeld):
		writeJSON(w, http.StatusConflict, map[string]string{"error": "This chat was switched to zero knowledge", "code": "held"})
	case errors.Is(err, store.ErrChatFull):
		writeChatFull(w)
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
	g, ok := s.chatActor(w, r, u)
	if !ok {
		return
	}
	if err := s.store.MarkGroupChatRead(r.Context(), g.ID, u.ID, req.Seq); err != nil {
		s.internalError(w, "chat read", err)
		return
	}
	s.hub.EmitToUser(u.ID, "chat:read", map[string]any{"groupId": g.ID, "seq": req.Seq})
	s.hub.ChatReceipt(receiptMembers(g, u.ID), g.ID, u.ID, req.Seq)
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
