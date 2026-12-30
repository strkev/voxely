package server

import (
	"errors"
	"net/http"

	"github.com/strkev/voxely/internal/auth"
	"github.com/strkev/voxely/internal/store"
)

// Setting a new password without the old one. Voxely knows no e-mail
// addresses, so an admin makes a one-time link and hands it over. Whoever has
// the link can take over the account, but not read its earlier group chats
// (see store.ResetPassword).

// ResetLink is the page for a link's secret. The secret is in the URL
// fragment, which browsers do not send to servers.
func ResetLink(origin, token string) string { return origin + "/reset#" + token }

const resetLinkGone = "This link is no longer valid. It works once and for 24 hours. Ask for a new one."

// handleAdminPasswordReset makes a link for a user. The admin confirms with
// their own password, as for deleting an account.
func (s *Server) handleAdminPasswordReset(w http.ResponseWriter, r *http.Request, admin store.PublicUser, _ []byte) {
	var req struct {
		Password string `json:"password"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	if _, ok := s.confirmPassword(w, r, admin.ID, req.Password, "Password is incorrect"); !ok {
		return
	}
	target, ok := s.adminTarget(w, r, admin)
	if !ok {
		return
	}
	token, hash := auth.NewSessionToken()
	expires, err := s.store.CreatePasswordReset(r.Context(), target.ID, hash)
	if err != nil {
		s.internalError(w, "create password reset", err)
		return
	}
	auditLog(admin, "create password reset link", target)
	writeJSON(w, http.StatusCreated, map[string]any{"link": ResetLink(s.cfg.PublicOrigin, token), "expiresAt": expires})
}

// handleResetCheck tells whose password a link sets, without using it up.
func (s *Server) handleResetCheck(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Token string `json:"token"`
	}
	if !s.resetAllowed(w, r) || !readJSON(w, r, &req) {
		return
	}
	name, err := s.store.PasswordResetName(r.Context(), auth.HashToken(req.Token))
	switch {
	case errors.Is(err, store.ErrNotFound):
		writeError(w, http.StatusNotFound, resetLinkGone)
	case err != nil:
		s.internalError(w, "check password reset", err)
	default:
		writeJSON(w, http.StatusOK, map[string]string{"name": name})
	}
}

func (s *Server) handleReset(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Token       string          `json:"token"`
		Password    string          `json:"password"` // the derived login key
		Credentials credentialsJSON `json:"credentials"`
	}
	if !s.resetAllowed(w, r) || !readJSON(w, r, &req) {
		return
	}
	kdf, keys, ok := req.Credentials.parse(true)
	if !ok || !validLoginKey(req.Password) {
		writeError(w, http.StatusBadRequest, "Invalid key material")
		return
	}
	// Before the expensive hash; ResetPassword checks again.
	tokenHash := auth.HashToken(req.Token)
	name, err := s.store.PasswordResetName(r.Context(), tokenHash)
	var user store.PublicUser
	if err == nil {
		var hash string
		if hash, err = auth.HashPassword(r.Context(), req.Password); err != nil {
			writeError(w, http.StatusServiceUnavailable, "Server busy, please retry")
			return
		}
		user, err = s.store.ResetPassword(r.Context(), tokenHash, hash, store.Credentials{KDF: kdf, Keys: keys})
	}
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, resetLinkGone)
		return
	}
	if err != nil {
		s.internalError(w, "reset password", err)
		return
	}
	s.hub.CloseUser(user.ID, nil)
	s.loginUserLimit.Reset(loginKeyFor(name)) // forgotten passwords come with failed attempts
	if err := s.startSession(r.Context(), w, r, user.ID); err != nil {
		s.internalError(w, "create session", err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"user": user})
}

func (s *Server) resetAllowed(w http.ResponseWriter, r *http.Request) bool {
	if s.resetLimiter.Allow(s.rateKey(r)) {
		return true
	}
	writeError(w, http.StatusTooManyRequests, "Too many attempts, please wait a minute.")
	return false
}
