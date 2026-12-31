package server

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"time"

	"github.com/strkev/voxely/internal/store"
	"github.com/strkev/voxely/internal/validate"
)

// Groups are named rooms with a fixed member list (see store/groups.go).
// Permissions:
//
//	owner  – rename, add/remove anyone, make/unmake admins, delete the group
//	admin  – rename, add friends, remove plain members
//	member – leave, choose whether to get a push

type groupView struct {
	store.Group
	// Users in the group room right now (live, from the hub).
	Participants []string `json:"participants"`
}

func (s *Server) groupView(g store.Group) groupView {
	return groupView{Group: g, Participants: s.hub.GroupParticipants(g.ID)}
}

func (s *Server) handleGroups(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	groups, err := s.store.GroupsForUser(r.Context(), u.ID)
	if err != nil {
		s.internalError(w, "list groups", err)
		return
	}
	out := make([]groupView, 0, len(groups))
	for _, g := range groups {
		out = append(out, s.groupView(g))
	}
	directs, err := s.store.DirectChatsForUser(r.Context(), u.ID)
	if err != nil {
		s.internalError(w, "list 1:1 chats", err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"groups": out, "directs": directs})
}

// handleOpenDirectChat returns the caller's 1:1 chat with a friend, made on
// first use.
func (s *Server) handleOpenDirectChat(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	fid := r.PathValue("friendId")
	if !validate.UUID(fid) {
		writeError(w, http.StatusBadRequest, "Invalid friend ID")
		return
	}
	id, created, err := s.store.OpenDirectChat(r.Context(), validate.NewRoomID(), u.ID, fid)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusForbidden, "You can only chat with your friends")
		return
	}
	if err != nil {
		s.internalError(w, "open 1:1 chat", err)
		return
	}
	g, err := s.store.ChatForUser(r.Context(), id, u.ID)
	if err != nil {
		s.internalError(w, "load 1:1 chat", err)
		return
	}
	if created {
		s.hub.GroupsChanged(fid)
	}
	writeJSON(w, http.StatusOK, map[string]any{"chat": g})
}

// friendsOnly keeps the ids that are friends of userID (deduplicated).
func (s *Server) friendsOnly(ctx context.Context, userID string, ids []string) ([]string, error) {
	friends, err := s.store.FriendIDs(ctx, userID)
	if err != nil {
		return nil, err
	}
	isFriend := make(map[string]bool, len(friends))
	for _, f := range friends {
		isFriend[f] = true
	}
	seen := map[string]bool{}
	out := []string{}
	for _, id := range ids {
		if isFriend[id] && !seen[id] {
			seen[id] = true
			out = append(out, id)
		}
	}
	return out, nil
}

func (s *Server) handleCreateGroup(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	var req struct {
		Name      string   `json:"name"`
		MemberIDs []string `json:"memberIds"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	if !s.roomLimiter.Allow(u.ID) {
		writeError(w, http.StatusTooManyRequests, "Too many groups created, please wait.")
		return
	}
	name, ok := validate.GroupName(req.Name)
	if !ok || name == "" {
		writeError(w, http.StatusBadRequest, "Give the group a name (at most 32 characters)")
		return
	}
	if len(req.MemberIDs) >= store.MaxGroupMembers {
		writeError(w, http.StatusBadRequest, "Too many members")
		return
	}
	members, err := s.friendsOnly(r.Context(), u.ID, req.MemberIDs)
	if err != nil {
		s.internalError(w, "group friends", err)
		return
	}
	id := validate.NewRoomID()
	if err := s.store.CreateGroup(r.Context(), id, name, u.ID, members); err != nil {
		s.internalError(w, "create group", err)
		return
	}
	g, err := s.store.GroupForUser(r.Context(), id, u.ID)
	if err != nil {
		s.internalError(w, "load group", err)
		return
	}
	s.hub.GroupsChanged(members...)
	writeJSON(w, http.StatusCreated, map[string]any{"group": s.groupView(g)})
}

// groupActor loads the group for the acting user and checks their role.
func (s *Server) groupActor(w http.ResponseWriter, r *http.Request, u store.PublicUser, roles ...string) (store.Group, bool) {
	id := r.PathValue("id")
	if !validate.RoomID(id) {
		writeError(w, http.StatusNotFound, "Group not found")
		return store.Group{}, false
	}
	g, err := s.store.GroupForUser(r.Context(), id, u.ID)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "Group not found")
		return g, false
	}
	if err != nil {
		s.internalError(w, "load group", err)
		return g, false
	}
	for _, role := range roles {
		if g.MyRole == role {
			return g, true
		}
	}
	if len(roles) == 0 {
		return g, true
	}
	writeError(w, http.StatusForbidden, "You are not allowed to do that in this group")
	return g, false
}

func memberIDs(g store.Group) []string {
	ids := make([]string, 0, len(g.Members))
	for _, m := range g.Members {
		ids = append(ids, m.ID)
	}
	return ids
}

func memberRole(g store.Group, userID string) (string, bool) {
	for _, m := range g.Members {
		if m.ID == userID {
			return m.Role, true
		}
	}
	return "", false
}

func (s *Server) handleUpdateGroup(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	var req struct {
		Name string `json:"name"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	g, ok := s.groupActor(w, r, u, store.RoleOwner, store.RoleAdmin)
	if !ok {
		return
	}
	name, valid := validate.GroupName(req.Name)
	if !valid || name == "" {
		writeError(w, http.StatusBadRequest, "Give the group a name (at most 32 characters)")
		return
	}
	if err := s.store.RenameRoom(r.Context(), g.ID, name); err != nil {
		s.internalError(w, "rename group", err)
		return
	}
	s.hub.RenameRoom(g.ID, name)
	s.hub.GroupsChanged(memberIDs(g)...)
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleDeleteGroup(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	g, ok := s.groupActor(w, r, u, store.RoleOwner)
	if !ok {
		return
	}
	if err := s.store.DeleteRoom(r.Context(), g.ID); err != nil {
		s.internalError(w, "delete group", err)
		return
	}
	for _, id := range memberIDs(g) {
		s.hub.RemoveFromRoom(r.Context(), g.ID, id)
	}
	s.hub.GroupDeleted(g.ID)
	s.endMediaSession(g.ID, "")
	s.hub.GroupsChanged(memberIDs(g)...)
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleAddGroupMember(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	var req struct {
		UserID string `json:"userId"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	g, ok := s.groupActor(w, r, u, store.RoleOwner, store.RoleAdmin)
	if !ok {
		return
	}
	if !validate.UUID(req.UserID) {
		writeError(w, http.StatusBadRequest, "Unknown user")
		return
	}
	// Members are added from the adder's friends, never by guessing ids.
	if friends, err := s.store.AreFriends(r.Context(), u.ID, req.UserID); err != nil {
		s.internalError(w, "group add friend", err)
		return
	} else if !friends {
		writeError(w, http.StatusForbidden, "You can only add your friends")
		return
	}
	switch err := s.store.AddGroupMember(r.Context(), g.ID, req.UserID); {
	case errors.Is(err, store.ErrConflict):
		writeError(w, http.StatusConflict, "Already in the group")
		return
	case errors.Is(err, store.ErrLimit):
		writeError(w, http.StatusConflict, "The group is full")
		return
	case err != nil:
		s.internalError(w, "add group member", err)
		return
	}
	s.hub.GroupsChanged(append(memberIDs(g), req.UserID)...)
	w.WriteHeader(http.StatusNoContent)
}

// handleRemoveGroupMember removes someone, or – with the own id – leaves.
func (s *Server) handleRemoveGroupMember(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	g, ok := s.groupActor(w, r, u)
	if !ok {
		return
	}
	target := r.PathValue("userId")
	targetRole, isMember := memberRole(g, target)
	if !isMember {
		writeError(w, http.StatusNotFound, "Not a member of this group")
		return
	}
	if target != u.ID {
		allowed := g.MyRole == store.RoleOwner ||
			(g.MyRole == store.RoleAdmin && targetRole == store.RoleMember)
		if !allowed {
			writeError(w, http.StatusForbidden, "You are not allowed to remove this member")
			return
		}
	}
	deleted, err := s.store.RemoveGroupMember(r.Context(), g.ID, target)
	if err != nil {
		s.internalError(w, "remove group member", err)
		return
	}
	s.hub.RemoveFromRoom(r.Context(), g.ID, target)
	if deleted {
		s.hub.GroupDeleted(g.ID)
	}
	s.endMediaSession(g.ID, target)
	s.hub.GroupsChanged(memberIDs(g)...)
	writeJSON(w, http.StatusOK, map[string]any{"groupDeleted": deleted})
}

func (s *Server) handleSetGroupRole(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	var req struct {
		Role string `json:"role"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	g, ok := s.groupActor(w, r, u, store.RoleOwner)
	if !ok {
		return
	}
	target := r.PathValue("userId")
	if req.Role != store.RoleAdmin && req.Role != store.RoleMember {
		writeError(w, http.StatusBadRequest, "Role must be admin or member")
		return
	}
	if target == u.ID {
		writeError(w, http.StatusBadRequest, "The owner keeps the owner role")
		return
	}
	switch err := s.store.SetGroupRole(r.Context(), g.ID, target, req.Role); {
	case errors.Is(err, store.ErrNotFound):
		writeError(w, http.StatusNotFound, "Not a member of this group")
		return
	case err != nil:
		s.internalError(w, "set group role", err)
		return
	}
	s.hub.GroupsChanged(memberIDs(g)...)
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleSetGroupNotify(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	var req struct {
		Notify bool `json:"notify"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	g, ok := s.chatActor(w, r, u)
	if !ok {
		return
	}
	if err := s.store.SetGroupNotify(r.Context(), g.ID, u.ID, req.Notify); err != nil {
		s.internalError(w, "group notify", err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// handleGroupLayout stores the user's arrangement of their groups on the
// dashboard: the order and up to three pinned groups.
func (s *Server) handleGroupLayout(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	var req struct {
		Order  []string `json:"order"`
		Pinned []string `json:"pinned"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	if len(req.Order) > 500 {
		writeError(w, http.StatusBadRequest, "Too many groups")
		return
	}
	for _, id := range append(append([]string{}, req.Order...), req.Pinned...) {
		if !validate.RoomID(id) {
			writeError(w, http.StatusBadRequest, "Invalid group")
			return
		}
	}
	switch err := s.store.SetGroupLayout(r.Context(), u.ID, req.Order, req.Pinned); {
	case errors.Is(err, store.ErrLimit):
		writeError(w, http.StatusBadRequest, "You can pin up to 3 groups")
		return
	case err != nil:
		s.internalError(w, "group layout", err)
		return
	}
	s.hub.GroupsChanged(u.ID)
	w.WriteHeader(http.StatusNoContent)
}

// endMediaSession removes a participant (or, with identity "", everyone)
// from the LiveKit room. The end-to-end key is rotated by the remaining
// members anyway; this also stops the encrypted media from reaching them.
func (s *Server) endMediaSession(roomID, identity string) {
	rs := s.roomService()
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		var err error
		if identity == "" {
			err = rs.DeleteRoom(ctx, roomID)
		} else {
			err = rs.RemoveParticipant(ctx, roomID, identity)
		}
		if err != nil {
			slog.Warn("livekit remove", "room", roomID, "err", err)
		}
	}()
}
