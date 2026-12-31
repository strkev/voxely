package server

import (
	"errors"
	"log/slog"
	"net/http"
	"time"

	"github.com/strkev/voxely/internal/auth"
	"github.com/strkev/voxely/internal/realtime"
	"github.com/strkev/voxely/internal/store"
	"github.com/strkev/voxely/internal/validate"
)

// Guests join a call without an account (see internal/realtime/guests.go).
// They have their own cookie, which only opens the routes registered with
// orGuest; everything else still needs an account.

// guestTokenTTL keeps a guest's media token short-lived. It only has to last
// until the connection is up: LiveKit renews it for connected participants.
const guestTokenTTL = 10 * time.Minute

func (s *Server) guestCookieName() string {
	if s.cfg.IsProduction() {
		return "__Host-voxely_guest"
	}
	return "voxely_guest"
}

// setGuestCookie stores the guest session; an empty token deletes it. Without
// an expiry the browser drops it when it is closed.
func (s *Server) setGuestCookie(w http.ResponseWriter, token string) {
	c := &http.Cookie{
		Name: s.guestCookieName(), Value: token, Path: "/",
		HttpOnly: true, Secure: s.cfg.IsProduction(), SameSite: http.SameSiteStrictMode,
	}
	if token == "" {
		c.MaxAge = -1
	}
	http.SetCookie(w, c)
}

func (s *Server) guestFrom(r *http.Request) (u store.PublicUser, roomID string, ok bool) {
	c, err := r.Cookie(s.guestCookieName())
	if err != nil || c.Value == "" || len(c.Value) > 100 {
		return u, "", false
	}
	return s.hub.GuestBySession(c.Value)
}

// orGuest serves accounts with member and guests with guest. An account
// session always wins.
func (s *Server) orGuest(member, guest authedHandler) http.Handler {
	account := s.requireAuth(member)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if _, err := r.Cookie(s.cookieName()); err != nil {
			if u, _, ok := s.guestFrom(r); ok {
				guest(w, r, u, nil)
				return
			}
		}
		account.ServeHTTP(w, r)
	})
}

func (s *Server) handleGuestMe(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	_, roomID, _ := s.guestFrom(r)
	writeJSON(w, http.StatusOK, map[string]any{"user": u, "isAdmin": false, "guestRoomId": roomID})
}

func (s *Server) handleGuestWS(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	s.hub.ServeGuest(w, r, u)
}

// handleCreateGuestLink creates a one-time link into the call the user is in.
// The secret is in the URL fragment, which browsers do not send to servers.
func (s *Server) handleCreateGuestLink(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	if !s.guestLinkLimit.Allow(u.ID) {
		writeError(w, http.StatusTooManyRequests, "Too many guest links, please wait.")
		return
	}
	token, err := s.hub.CreateGuestLink(u, r.PathValue("id"))
	switch {
	case errors.Is(err, realtime.ErrNotInRoom):
		writeError(w, http.StatusForbidden, "Join the call first")
		return
	case errors.Is(err, realtime.ErrGuestLimit):
		writeError(w, http.StatusConflict, "This call has the maximum number of guests and open links")
		return
	case err != nil:
		s.internalError(w, "create guest link", err)
		return
	}
	if err := s.store.CountGuestInvited(r.Context()); err != nil {
		slog.Error("count guest invited", "err", err)
	}
	writeJSON(w, http.StatusCreated, map[string]string{"link": s.cfg.PublicOrigin + "/guest#" + token})
}

func (s *Server) handleRemoveGuest(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	err := s.hub.RemoveGuest(u.ID, r.PathValue("id"), r.PathValue("guestId"))
	switch {
	case errors.Is(err, realtime.ErrNotInRoom):
		writeError(w, http.StatusForbidden, "Join the call first")
	case errors.Is(err, store.ErrNotFound):
		writeError(w, http.StatusNotFound, "This guest is not in the call any more")
	case err != nil:
		s.internalError(w, "remove guest", err)
	default:
		writeJSON(w, http.StatusOK, map[string]bool{"success": true})
	}
}

const guestLinkGone = "This link is no longer valid. It works once and only during the call. Ask for a new one."

// handleGuestCheck tells whether a link still works, without using it up.
func (s *Server) handleGuestCheck(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Token string `json:"token"`
	}
	if !s.guestJoinAllowed(w, r) || !readJSON(w, r, &req) {
		return
	}
	inviter, ok := s.hub.GuestLinkInviter(req.Token)
	if !ok {
		writeError(w, http.StatusNotFound, guestLinkGone)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"inviter": inviter})
}

func (s *Server) handleGuestJoin(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Token string `json:"token"`
		Name  string `json:"name"`
	}
	if !s.guestJoinAllowed(w, r) || !readJSON(w, r, &req) {
		return
	}
	name, ok := validate.Username(req.Name)
	if !ok {
		writeError(w, http.StatusBadRequest, "Name must be 2–32 characters: letters, digits, spaces and . _ -")
		return
	}
	if c, err := r.Cookie(s.cookieName()); err == nil {
		if _, err := s.store.SessionByHash(r.Context(), auth.HashToken(c.Value)); err == nil {
			writeError(w, http.StatusConflict, "You are signed in. Guest links are for people without an account.")
			return
		}
		s.clearSessionCookie(w) // expired: it would hide the guest session
	}
	u, roomID, session, err := s.hub.RedeemGuestLink(req.Token, name)
	if err != nil {
		writeError(w, http.StatusNotFound, guestLinkGone)
		return
	}
	if old, _, ok := s.guestFrom(r); ok {
		s.hub.EndGuest(old.ID, "left") // one visit per browser
	}
	if err := s.store.CountGuestJoined(r.Context()); err != nil {
		slog.Error("count guest joined", "err", err)
	}
	s.setGuestCookie(w, session)
	writeJSON(w, http.StatusOK, map[string]any{"user": u, "guestRoomId": roomID})
}

func (s *Server) handleGuestLeave(w http.ResponseWriter, r *http.Request) {
	if u, _, ok := s.guestFrom(r); ok {
		s.hub.EndGuest(u.ID, "left")
	}
	s.setGuestCookie(w, "")
	writeJSON(w, http.StatusOK, map[string]bool{"success": true})
}

func (s *Server) guestJoinAllowed(w http.ResponseWriter, r *http.Request) bool {
	if s.guestJoinLimit.Allow(s.rateKey(r)) {
		return true
	}
	writeError(w, http.StatusTooManyRequests, "Too many attempts, please wait a minute.")
	return false
}
