package server

import (
	"crypto/subtle"
	"errors"
	"log/slog"
	"net/http"
	"strings"

	"github.com/strkev/voxely/internal/auth"
	"github.com/strkev/voxely/internal/push"
	"github.com/strkev/voxely/internal/store"
	"github.com/strkev/voxely/internal/validate"
)

func (s *Server) inviteCodeValid(code string) bool {
	if len(s.cfg.InviteCodes) == 0 {
		return true
	}
	ok := 0
	for _, c := range s.cfg.InviteCodes {
		// constant time, and always iterate over all codes
		if len(c) == len(code) {
			ok |= subtle.ConstantTimeCompare([]byte(c), []byte(code))
		}
	}
	return ok == 1
}

func (s *Server) handleRegister(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name       string `json:"name"`
		Password   string `json:"password"`
		InviteCode string `json:"inviteCode"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	ip := s.clientIP(r)
	if s.registerLimit.Blocked(ip) {
		writeError(w, http.StatusTooManyRequests, "Too many attempts, please try again later.")
		return
	}
	// Server codes (INVITE_CODES, or open registration) and single-use user
	// codes are both accepted. A user code is consumed together with the
	// account and makes inviter and new user friends.
	code := strings.TrimSpace(req.InviteCode)
	userCode, isUserCode := validate.InviteCode(code)
	serverCodeOK := (code == "" && len(s.cfg.InviteCodes) == 0) || (code != "" && len(s.cfg.InviteCodes) > 0 && s.inviteCodeValid(code))
	if serverCodeOK {
		isUserCode = false
	} else if !isUserCode {
		s.registerLimit.Penalize(ip)
		writeError(w, http.StatusForbidden, "Ungültiger Einladungscode")
		return
	}
	name, ok := validate.Username(req.Name)
	if !ok {
		writeError(w, http.StatusBadRequest, "Username must be 2–32 characters (letters, digits, space, . _ -)")
		return
	}
	if !validate.Password(req.Password) {
		writeError(w, http.StatusBadRequest, "Password must be at least 8 characters")
		return
	}
	hash, err := auth.HashPassword(r.Context(), req.Password)
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, "Server busy, please retry")
		return
	}
	var user store.PublicUser
	var inviter string
	if isUserCode {
		user, inviter, err = s.store.RegisterWithInvite(r.Context(), name, hash, userCode)
	} else {
		user, err = s.store.CreateUser(r.Context(), name, hash)
	}
	if errors.Is(err, store.ErrInviteInvalid) {
		s.registerLimit.Penalize(ip)
		writeError(w, http.StatusForbidden, "Einladungscode ist ungültig, abgelaufen oder schon benutzt")
		return
	}
	if errors.Is(err, store.ErrConflict) {
		writeError(w, http.StatusConflict, "Username is already taken")
		return
	}
	if err != nil {
		slog.Error("create user", "err", err)
		writeError(w, http.StatusInternalServerError, "Internal server error")
		return
	}
	s.registerLimit.Penalize(ip) // counts successful registrations as well
	if inviter != "" {
		s.hub.InvalidateFriends(r.Context(), inviter, user.ID)
		s.hub.EmitToUser(inviter, "friend:request-accepted", map[string]any{"requestId": "", "friend": user})
		s.hub.NotifyIfOffline(inviter, push.Message{
			Type: "friend-joined", Title: user.Name, Body: "joined Voxely with your invite and is now your friend",
			Tag: "friend-joined-" + user.ID, URL: "/dashboard", TTL: pushTTL,
		})
	}
	if err := s.startSession(r.Context(), w, r, user.ID); err != nil {
		slog.Error("create session", "err", err)
		writeError(w, http.StatusInternalServerError, "Internal server error")
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"user": user})
}

func (s *Server) handleLogin(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name     string `json:"name"`
		Password string `json:"password"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	ip := s.clientIP(r)
	nameKey := strings.ToLower(strings.TrimSpace(req.Name))
	if s.loginIPLimiter.Blocked(ip) || s.loginUserLimit.Blocked(nameKey) {
		w.Header().Set("Retry-After", "900")
		writeError(w, http.StatusTooManyRequests, "Too many login attempts, please try again in 15 minutes.")
		return
	}
	if req.Name == "" || req.Password == "" || len(req.Password) > 256 || len(req.Name) > 128 {
		writeError(w, http.StatusBadRequest, "Username and password are required")
		return
	}

	fail := func() {
		s.loginIPLimiter.Penalize(ip)
		s.loginUserLimit.Penalize(nameKey)
		writeError(w, http.StatusUnauthorized, "Invalid credentials")
	}

	user, err := s.store.UserByName(r.Context(), strings.TrimSpace(req.Name))
	if errors.Is(err, store.ErrNotFound) {
		auth.VerifyDummy(r.Context(), req.Password) // equalise timing
		fail()
		return
	}
	if err != nil {
		slog.Error("login lookup", "err", err)
		writeError(w, http.StatusInternalServerError, "Internal server error")
		return
	}
	ok, err := auth.VerifyPassword(r.Context(), req.Password, user.PasswordHash)
	if err != nil {
		slog.Error("verify password", "err", err)
	}
	if !ok {
		fail()
		return
	}
	s.loginUserLimit.Reset(nameKey)
	if auth.NeedsRehash(user.PasswordHash) {
		// Imported (bcrypt) account: upgrade to Argon2id now that we know the password.
		if hash, err := auth.HashPassword(r.Context(), req.Password); err == nil {
			if _, err := s.store.UpdateUser(r.Context(), user.ID, store.UserUpdate{PasswordHash: &hash}); err != nil {
				slog.Error("rehash password", "err", err)
			}
		}
	}
	if err := s.startSession(r.Context(), w, r, user.ID); err != nil {
		slog.Error("create session", "err", err)
		writeError(w, http.StatusInternalServerError, "Internal server error")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"user": user.PublicUser})
}

func (s *Server) handleLogout(w http.ResponseWriter, r *http.Request, u store.PublicUser, sessionHash []byte) {
	if err := s.store.DeleteSession(r.Context(), sessionHash); err != nil {
		slog.Error("delete session", "err", err)
		writeError(w, http.StatusInternalServerError, "Internal server error")
		return
	}
	s.hub.CloseSession(sessionHash)
	s.clearSessionCookie(w)
	writeJSON(w, http.StatusOK, map[string]string{"message": "Logged out"})
}

func (s *Server) handleMe(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	isAdmin, err := s.store.IsAdmin(r.Context(), u.ID)
	if err != nil {
		slog.Warn("admin flag", "err", err)
	}
	writeJSON(w, http.StatusOK, map[string]any{"user": u, "isAdmin": isAdmin})
}

func (s *Server) handleUpdateMe(w http.ResponseWriter, r *http.Request, u store.PublicUser, sessionHash []byte) {
	var req struct {
		Name            *string `json:"name"`
		AvatarColor     *string `json:"avatarColor"`
		CurrentPassword *string `json:"currentPassword"`
		NewPassword     *string `json:"newPassword"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	var upd store.UserUpdate

	if req.Name != nil && strings.TrimSpace(*req.Name) != u.Name {
		name, ok := validate.Username(*req.Name)
		if !ok {
			writeError(w, http.StatusBadRequest, "Username must be 2–32 characters (letters, digits, space, . _ -)")
			return
		}
		upd.Name = &name
	}
	if req.AvatarColor != nil {
		c, ok := validate.Color(*req.AvatarColor)
		if !ok {
			writeError(w, http.StatusBadRequest, "Ungültiges Farbformat")
			return
		}
		upd.AvatarColor = &c
	}
	passwordChanged := false
	if req.NewPassword != nil && *req.NewPassword != "" {
		if req.CurrentPassword == nil || *req.CurrentPassword == "" {
			writeError(w, http.StatusBadRequest, "Current password is required to change password")
			return
		}
		full, err := s.store.UserByID(r.Context(), u.ID)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "Internal server error")
			return
		}
		if s.loginUserLimit.Blocked("pw:" + u.ID) {
			writeError(w, http.StatusTooManyRequests, "Too many attempts, please try again later.")
			return
		}
		ok, _ := auth.VerifyPassword(r.Context(), *req.CurrentPassword, full.PasswordHash)
		if !ok {
			s.loginUserLimit.Penalize("pw:" + u.ID)
			writeError(w, http.StatusUnauthorized, "Current password is incorrect")
			return
		}
		if !validate.Password(*req.NewPassword) {
			writeError(w, http.StatusBadRequest, "New password must be at least 8 characters")
			return
		}
		hash, err := auth.HashPassword(r.Context(), *req.NewPassword)
		if err != nil {
			writeError(w, http.StatusServiceUnavailable, "Server busy, please retry")
			return
		}
		upd.PasswordHash = &hash
		passwordChanged = true
	}
	if upd.Name == nil && upd.AvatarColor == nil && upd.PasswordHash == nil {
		writeError(w, http.StatusBadRequest, "No valid fields to update")
		return
	}

	updated, err := s.store.UpdateUser(r.Context(), u.ID, upd)
	if errors.Is(err, store.ErrConflict) {
		writeError(w, http.StatusConflict, "Username is already taken")
		return
	}
	if err != nil {
		slog.Error("update user", "err", err)
		writeError(w, http.StatusInternalServerError, "Internal server error")
		return
	}

	if passwordChanged {
		// Sign out every other device.
		if _, err := s.store.DeleteUserSessions(r.Context(), u.ID, sessionHash); err != nil {
			slog.Error("revoke sessions", "err", err)
		}
		s.hub.CloseUser(u.ID, sessionHash)
	}
	if upd.Name != nil || upd.AvatarColor != nil {
		s.hub.UserUpdated(updated)
		ids, err := s.store.FriendIDs(r.Context(), u.ID)
		if err == nil {
			for _, fid := range ids {
				s.hub.EmitToUser(fid, "friend:profile-updated", map[string]any{
					"userId": updated.ID, "name": updated.Name, "avatarColor": updated.AvatarColor,
				})
			}
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"user": updated})
}

// handleDeleteMe deletes the account. The password is required so that a
// session alone (shared computer, stolen cookie) cannot destroy an account.
func (s *Server) handleDeleteMe(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	var req struct {
		Password string `json:"password"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	if s.loginUserLimit.Blocked("pw:" + u.ID) {
		writeError(w, http.StatusTooManyRequests, "Too many attempts, please try again later.")
		return
	}
	full, err := s.store.UserByID(r.Context(), u.ID)
	if err != nil {
		s.internalError(w, "load user", err)
		return
	}
	if ok, _ := auth.VerifyPassword(r.Context(), req.Password, full.PasswordHash); !ok || len(req.Password) > 256 {
		s.loginUserLimit.Penalize("pw:" + u.ID)
		writeError(w, http.StatusUnauthorized, "Password is incorrect")
		return
	}
	friends, _ := s.store.FriendIDs(r.Context(), u.ID)
	if err := s.store.DeleteUser(r.Context(), u.ID); err != nil {
		slog.Error("delete user", "err", err)
		writeError(w, http.StatusInternalServerError, "Internal server error")
		return
	}
	s.hub.CloseUser(u.ID, nil)
	for _, fid := range friends {
		s.hub.EmitToUser(fid, "friend:removed", map[string]string{"userId": u.ID})
	}
	s.hub.InvalidateFriends(r.Context(), append(friends, u.ID)...)
	s.clearSessionCookie(w)
	writeJSON(w, http.StatusOK, map[string]string{"message": "Account deleted successfully"})
}
