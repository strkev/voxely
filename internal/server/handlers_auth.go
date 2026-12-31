package server

import (
	"crypto/subtle"
	"encoding/base64"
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

// confirmPassword checks the signed-in user's own password (or login key)
// before a sensitive action. It answers the request itself when it fails.
func (s *Server) confirmPassword(w http.ResponseWriter, r *http.Request, userID, password, wrong string) (store.User, bool) {
	key := "pw:" + userID
	if !s.loginUserLimit.Allow(key) {
		writeError(w, http.StatusTooManyRequests, "Too many attempts, please try again later.")
		return store.User{}, false
	}
	full, err := s.store.UserByID(r.Context(), userID)
	if err != nil {
		s.loginUserLimit.Refund(key)
		s.internalError(w, "load user", err)
		return store.User{}, false
	}
	if len(password) <= 256 {
		if ok, _ := auth.VerifyPassword(r.Context(), password, full.PasswordHash); ok {
			s.loginUserLimit.Refund(key)
			return full, true
		}
	}
	writeError(w, http.StatusUnauthorized, wrong)
	return store.User{}, false
}

func (s *Server) handleRegister(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name       string `json:"name"`
		Password   string `json:"password"` // the derived login key when Credentials is set
		InviteCode string `json:"inviteCode"`
		// Credentials: set by current browsers (password stretched in the browser).
		Credentials *credentialsJSON `json:"credentials"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	ip := s.rateKey(r)
	if !s.registerLimit.Allow(ip) {
		writeError(w, http.StatusTooManyRequests, "Too many attempts, please try again later.")
		return
	}
	// Wrong codes and new accounts count; other mistakes (name taken, …) do not.
	counts := false
	defer func() {
		if !counts {
			s.registerLimit.Refund(ip)
		}
	}()
	// Server codes (INVITE_CODES, or open registration) and single-use user
	// codes are both accepted. A user code is consumed together with the
	// account and makes inviter and new user friends.
	code := strings.TrimSpace(req.InviteCode)
	userCode, isUserCode := validate.InviteCode(code)
	serverCodeOK := (code == "" && len(s.cfg.InviteCodes) == 0) || (code != "" && len(s.cfg.InviteCodes) > 0 && s.inviteCodeValid(code))
	if serverCodeOK {
		isUserCode = false
	} else if !isUserCode {
		counts = true
		writeError(w, http.StatusForbidden, "Invalid invitation code")
		return
	}
	name, ok := validate.Username(req.Name)
	if !ok {
		writeError(w, http.StatusBadRequest, "Username must be 2–32 characters (letters, digits, space, . _ -)")
		return
	}
	var creds *store.Credentials
	if req.Credentials != nil {
		// Password strength is checked in the browser: the server never sees it.
		kdf, keys, ok := req.Credentials.parse(true)
		if !ok || !validLoginKey(req.Password) {
			writeError(w, http.StatusBadRequest, "Invalid key material")
			return
		}
		creds = &store.Credentials{KDF: kdf, Keys: keys}
	} else if !validate.Password(req.Password) {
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
		user, inviter, err = s.store.RegisterWithInvite(r.Context(), name, hash, userCode, creds)
	} else {
		user, err = s.store.CreateUser(r.Context(), name, hash, creds)
	}
	if errors.Is(err, store.ErrInviteInvalid) {
		counts = true
		writeError(w, http.StatusForbidden, "This invitation code is invalid, expired or already used")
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
	counts = true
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

// loginKeyFor is a name's key in loginUserLimit.
func loginKeyFor(name string) string { return "login:" + strings.ToLower(strings.TrimSpace(name)) }

func (s *Server) handleLogin(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name     string `json:"name"`
		Password string `json:"password"` // login key, or the password for legacy accounts
		// Upgrade: sent with the password of a legacy account (see handlers_kdf.go).
		Upgrade *struct {
			LoginKey string `json:"loginKey"`
			credentialsJSON
		} `json:"upgrade"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	// Before the limits: the name becomes a key in the limiter's memory.
	if req.Name == "" || req.Password == "" || len(req.Password) > 256 || len(req.Name) > 128 {
		writeError(w, http.StatusBadRequest, "Username and password are required")
		return
	}
	// Every attempt takes a token up front, so parallel guesses cannot slip
	// past the limit while the password is being verified.
	ip := s.rateKey(r)
	nameKey := loginKeyFor(req.Name)
	ipOK := s.loginIPLimiter.Allow(ip)
	if !ipOK || !s.loginUserLimit.Allow(nameKey) {
		if ipOK {
			s.loginIPLimiter.Refund(ip)
		}
		w.Header().Set("Retry-After", "900")
		writeError(w, http.StatusTooManyRequests, "Too many login attempts, please try again in 15 minutes.")
		return
	}

	fail := func() { writeError(w, http.StatusUnauthorized, "Invalid credentials") }

	user, err := s.store.UserByName(r.Context(), strings.TrimSpace(req.Name))
	if errors.Is(err, store.ErrNotFound) {
		auth.VerifyDummy(r.Context(), req.Password) // equalise timing
		fail()
		return
	}
	if err != nil {
		s.loginIPLimiter.Refund(ip)
		s.loginUserLimit.Refund(nameKey)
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
	s.loginIPLimiter.Refund(ip)
	s.loginUserLimit.Reset(nameKey)
	upgraded := false
	if user.KDF == nil && req.Upgrade != nil {
		// Legacy account, password just verified: switch to browser-side stretching.
		kdf, keys, ok := req.Upgrade.parse(true)
		if ok && validLoginKey(req.Upgrade.LoginKey) {
			upgraded = s.applyCredentials(r, user.ID, req.Upgrade.LoginKey, kdf, keys) == nil
		} else {
			slog.Warn("ignoring invalid credential upgrade", "user", user.ID)
		}
	}
	if !upgraded && auth.NeedsRehash(user.PasswordHash) {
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
	resp := map[string]any{"user": user.PublicUser, "upgraded": upgraded}
	if user.KDF != nil {
		// The browser opens this with its wrap key and keeps the account keys.
		if backup, err := s.store.KeyBackup(r.Context(), user.ID); err == nil && backup != nil {
			resp["keyBackup"] = base64.StdEncoding.EncodeToString(backup)
		}
	}
	writeJSON(w, http.StatusOK, resp)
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
	receipts, err := s.store.ReadReceipts(r.Context(), u.ID)
	if err != nil {
		slog.Warn("read receipts", "err", err)
	}
	writeJSON(w, http.StatusOK, map[string]any{"user": u, "isAdmin": isAdmin, "readReceipts": receipts})
}

// handleReadReceipts turns read receipts on or off. Off works both ways: the
// user does not see what others have read either.
func (s *Server) handleReadReceipts(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	var req struct {
		On bool `json:"on"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	affected, err := s.store.SetReadReceipts(r.Context(), u.ID, req.On)
	if err != nil {
		s.internalError(w, "set read receipts", err)
		return
	}
	s.hub.GroupsChanged(affected...)
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleUpdateMe(w http.ResponseWriter, r *http.Request, u store.PublicUser, sessionHash []byte) {
	var req struct {
		Name            *string `json:"name"`
		AvatarColor     *string `json:"avatarColor"`
		CurrentPassword *string `json:"currentPassword"`
		NewPassword     *string `json:"newPassword"` // new login key when Credentials is set
		// Credentials for the new password: KDF parameters and the key backup
		// re-encrypted for it (public keys only when the account gets new keys).
		Credentials *credentialsJSON `json:"credentials"`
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
			writeError(w, http.StatusBadRequest, "Invalid color")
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
		full, ok := s.confirmPassword(w, r, u.ID, *req.CurrentPassword, "Current password is incorrect")
		if !ok {
			return
		}
		switch {
		case req.Credentials != nil:
			// A legacy account gets its account keys with this change.
			kdf, keys, ok := req.Credentials.parse(full.KDF == nil)
			if !ok || !validLoginKey(*req.NewPassword) {
				writeError(w, http.StatusBadRequest, "Invalid key material")
				return
			}
			if err := s.applyCredentials(r, u.ID, *req.NewPassword, kdf, keys); err != nil {
				writeError(w, http.StatusServiceUnavailable, "Server busy, please retry")
				return
			}
		case full.KDF != nil:
			// Without a re-encrypted key backup the account keys would be lost.
			writeError(w, http.StatusBadRequest, "Please reload the page and try again")
			return
		default:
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
		}
		passwordChanged = true
	}
	if upd.Name == nil && upd.AvatarColor == nil && !passwordChanged {
		writeError(w, http.StatusBadRequest, "No valid fields to update")
		return
	}

	updated := u
	var err error
	if upd.Name != nil || upd.AvatarColor != nil || upd.PasswordHash != nil {
		updated, err = s.store.UpdateUser(r.Context(), u.ID, upd)
	}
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
	if _, ok := s.confirmPassword(w, r, u.ID, req.Password, "Password is incorrect"); !ok {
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
