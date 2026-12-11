package server

import (
	"encoding/hex"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/strkev/voxely/internal/push"
	"github.com/strkev/voxely/internal/store"
	"github.com/strkev/voxely/internal/validate"
)

// ── Devices ──────────────────────────────────────────────────────────────────

// deviceLabel turns a User-Agent into "Safari on iPhone". Nothing else from
// the request (in particular no IP address) is stored with a session.
func deviceLabel(ua string) string {
	browser := "Browser"
	switch {
	case strings.Contains(ua, "Edg/") || strings.Contains(ua, "EdgA/") || strings.Contains(ua, "EdgiOS/"):
		browser = "Edge"
	case strings.Contains(ua, "OPR/"):
		browser = "Opera"
	case strings.Contains(ua, "Firefox/") || strings.Contains(ua, "FxiOS/"):
		browser = "Firefox"
	case strings.Contains(ua, "CriOS/") || strings.Contains(ua, "Chrome/"):
		browser = "Chrome"
	case strings.Contains(ua, "Safari/") || strings.Contains(ua, "AppleWebKit/"):
		browser = "Safari"
	}
	os := ""
	switch {
	case strings.Contains(ua, "iPhone"):
		os = "iPhone"
	case strings.Contains(ua, "iPad"):
		os = "iPad"
	case strings.Contains(ua, "Android"):
		os = "Android"
	case strings.Contains(ua, "Windows"):
		os = "Windows"
	case strings.Contains(ua, "CrOS"):
		os = "ChromeOS"
	case strings.Contains(ua, "Mac OS X") || strings.Contains(ua, "Macintosh"):
		os = "macOS"
	case strings.Contains(ua, "Linux"):
		os = "Linux"
	}
	if os == "" {
		return browser
	}
	return browser + " on " + os
}

func (s *Server) handleDevices(w http.ResponseWriter, r *http.Request, u store.PublicUser, sessionHash []byte) {
	devices, err := s.store.Devices(r.Context(), u.ID)
	if err != nil {
		s.internalError(w, "list devices", err)
		return
	}
	online := s.hub.ConnectedSessions(u.ID)
	type device struct {
		store.Device
		Current bool `json:"current"`
		Online  bool `json:"online"`
	}
	out := make([]device, 0, len(devices))
	for _, d := range devices {
		out = append(out, device{
			Device:  d,
			Current: string(d.Hash) == string(sessionHash),
			Online:  online[hex.EncodeToString(d.Hash)],
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"devices": out})
}

func (s *Server) handleDeleteDevice(w http.ResponseWriter, r *http.Request, u store.PublicUser, sessionHash []byte) {
	id := r.PathValue("id")
	if !validate.UUID(id) {
		writeError(w, http.StatusNotFound, "Device not found")
		return
	}
	hash, err := s.store.DeleteDevice(r.Context(), u.ID, id)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "Device not found")
		return
	}
	if err != nil {
		s.internalError(w, "delete device", err)
		return
	}
	s.hub.CloseSession(hash)
	if string(hash) == string(sessionHash) {
		s.clearSessionCookie(w)
	}
	writeJSON(w, http.StatusOK, map[string]string{"message": "Signed out"})
}

func (s *Server) handleSignOutOthers(w http.ResponseWriter, r *http.Request, u store.PublicUser, sessionHash []byte) {
	n, err := s.store.DeleteUserSessions(r.Context(), u.ID, sessionHash)
	if err != nil {
		s.internalError(w, "sign out others", err)
		return
	}
	s.hub.CloseUser(u.ID, sessionHash)
	writeJSON(w, http.StatusOK, map[string]any{"signedOut": n})
}

// ── Invite codes ─────────────────────────────────────────────────────────────

func (s *Server) inviteLink(code string) string {
	return s.cfg.PublicOrigin + "/register?invite=" + code
}

func (s *Server) handleInvites(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	allowed, err := s.store.CanInvite(r.Context(), u.ID)
	if err != nil {
		s.internalError(w, "can invite", err)
		return
	}
	if !allowed {
		writeJSON(w, http.StatusOK, map[string]any{"allowed": false})
		return
	}
	invites, err := s.store.Invites(r.Context(), u.ID)
	if err != nil {
		s.internalError(w, "list invites", err)
		return
	}
	type invite struct {
		store.Invite
		Link string `json:"link"`
	}
	out := make([]invite, 0, len(invites))
	for _, inv := range invites {
		out = append(out, invite{Invite: inv, Link: s.inviteLink(inv.Code)})
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"allowed":  true,
		"maxOpen":  s.cfg.InviteMaxOpen,
		"ttlHours": int(s.cfg.InviteTTL.Hours()),
		"invites":  out,
	})
}

func (s *Server) handleCreateInvite(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	if !s.inviteLimiter.Allow(u.ID) {
		writeError(w, http.StatusTooManyRequests, "Too many invite codes created, please wait.")
		return
	}
	var inv store.Invite
	var err error
	for range 3 { // a collision of 59-bit codes is practically impossible; retry anyway
		inv, err = s.store.CreateInvite(r.Context(), u.ID, validate.NewInviteCode(), s.cfg.InviteTTL, s.cfg.InviteMaxOpen)
		if !errors.Is(err, store.ErrConflict) {
			break
		}
	}
	switch {
	case errors.Is(err, store.ErrNoPermission) || errors.Is(err, store.ErrNotFound):
		writeError(w, http.StatusForbidden, "You are not allowed to invite users")
		return
	case errors.Is(err, store.ErrLimit):
		writeError(w, http.StatusConflict, "You already have the maximum number of open invite codes")
		return
	case err != nil:
		s.internalError(w, "create invite", err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"invite": inv, "link": s.inviteLink(inv.Code)})
}

func (s *Server) handleRevokeInvite(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	code, ok := validate.InviteCode(r.PathValue("code"))
	if !ok {
		writeError(w, http.StatusNotFound, "Invite code not found")
		return
	}
	err := s.store.RevokeInvite(r.Context(), code, u.ID)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "Invite code not found or already used")
		return
	}
	if err != nil {
		s.internalError(w, "revoke invite", err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"message": "Invite code revoked"})
}

func (s *Server) handleHideInvite(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	code, ok := validate.InviteCode(r.PathValue("code"))
	if !ok {
		writeError(w, http.StatusNotFound, "Invite code not found")
		return
	}
	err := s.store.HideInvite(r.Context(), code, u.ID)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "Invite code not found or still open")
		return
	}
	if err != nil {
		s.internalError(w, "hide invite", err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// ── Web Push ─────────────────────────────────────────────────────────────────

func (s *Server) handlePushStatus(w http.ResponseWriter, r *http.Request, u store.PublicUser, sessionHash []byte) {
	if s.push == nil {
		writeJSON(w, http.StatusOK, map[string]any{"enabled": false})
		return
	}
	subscribed, err := s.store.HasPushSubscription(r.Context(), sessionHash)
	if err != nil {
		s.internalError(w, "push status", err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"enabled": true, "publicKey": s.push.PublicKey(), "subscribed": subscribed,
	})
}

func (s *Server) handlePushSubscribe(w http.ResponseWriter, r *http.Request, u store.PublicUser, sessionHash []byte) {
	if s.push == nil {
		writeError(w, http.StatusNotFound, "Push notifications are not available")
		return
	}
	var req struct {
		Endpoint       string  `json:"endpoint"`
		ExpirationTime *uint64 `json:"expirationTime"`
		Keys           struct {
			P256dh string `json:"p256dh"`
			Auth   string `json:"auth"`
		} `json:"keys"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	if !push.ValidEndpoint(req.Endpoint) {
		writeError(w, http.StatusBadRequest, "Unsupported push service")
		return
	}
	p256dh, err1 := push.DecodeKey(req.Keys.P256dh)
	auth, err2 := push.DecodeKey(req.Keys.Auth)
	if err1 != nil || err2 != nil || len(p256dh) != 65 || p256dh[0] != 4 || len(auth) != 16 {
		writeError(w, http.StatusBadRequest, "Invalid subscription keys")
		return
	}
	sub := store.PushSubscription{Endpoint: req.Endpoint, P256dh: p256dh, Auth: auth}
	if err := s.store.SavePushSubscription(r.Context(), sessionHash, u.ID, sub); err != nil {
		s.internalError(w, "save push subscription", err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]bool{"subscribed": true})
}

func (s *Server) handlePushUnsubscribe(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	var req struct {
		Endpoint string `json:"endpoint"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	if err := s.store.DeletePushSubscription(r.Context(), u.ID, req.Endpoint); err != nil {
		s.internalError(w, "delete push subscription", err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"subscribed": false})
}

// pushTTL for notifications about the account itself.
const pushTTL = 24 * time.Hour
