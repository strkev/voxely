// Package server wires HTTP routes, security middleware, the realtime hub,
// the LiveKit signalling proxy and the embedded frontend together.
package server

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httputil"
	"net/netip"
	"net/url"
	"strings"
	"time"

	"github.com/strkev/voxely/internal/auth"
	"github.com/strkev/voxely/internal/clienterrors"
	"github.com/strkev/voxely/internal/config"
	"github.com/strkev/voxely/internal/metrics"
	"github.com/strkev/voxely/internal/push"
	"github.com/strkev/voxely/internal/ratelimit"
	"github.com/strkev/voxely/internal/realtime"
	"github.com/strkev/voxely/internal/store"
	"github.com/strkev/voxely/internal/update"
)

type Server struct {
	cfg     *config.Config
	store   *store.Store
	hub     *realtime.Hub
	web     http.FileSystem
	push    *push.Service      // nil = Web Push disabled
	metrics *metrics.Collector // nil = no load statistics in the admin panel
	updater *update.Checker    // nil = no update check

	apiLimiter     *ratelimit.Limiter // per IP, all /api requests and /ws
	loginIPLimiter *ratelimit.Limiter // failed logins per IP
	loginUserLimit *ratelimit.Limiter // failed logins per account name
	registerLimit  *ratelimit.Limiter // registrations per IP
	friendLimiter  *ratelimit.Limiter // friend requests per user
	roomLimiter    *ratelimit.Limiter // room creation per user
	tokenLimiter   *ratelimit.Limiter // LiveKit tokens per user
	inviteLimiter  *ratelimit.Limiter // invite code creation per user
	chatLimiter    *ratelimit.Limiter // group chat messages per user
	epochLimiter   *ratelimit.Limiter // new group chat epochs per user
	guestLinkLimit *ratelimit.Limiter // guest links per user
	guestJoinLimit *ratelimit.Limiter // guest link checks and joins per IP
	resetLimiter   *ratelimit.Limiter // password reset links per IP
	clientErrLimit *ratelimit.Limiter // JavaScript error reports per IP

	clientErrors *clienterrors.Store
}

// SetPush enables Web Push (calls, invites, friend requests).
func (s *Server) SetPush(p *push.Service) {
	s.push = p
	s.hub.SetNotifier(p)
}

func New(cfg *config.Config, st *store.Store, hub *realtime.Hub, web http.FileSystem) *Server {
	return &Server{
		cfg:            cfg,
		store:          st,
		hub:            hub,
		web:            web,
		apiLimiter:     ratelimit.New(240, time.Minute, 120),
		loginIPLimiter: ratelimit.New(10, 15*time.Minute, 10),
		loginUserLimit: ratelimit.New(5, 15*time.Minute, 5),
		registerLimit:  ratelimit.New(5, time.Hour, 5),
		friendLimiter:  ratelimit.New(10, time.Minute, 10),
		roomLimiter:    ratelimit.New(20, time.Hour, 20),
		tokenLimiter:   ratelimit.New(30, time.Minute, 30),
		inviteLimiter:  ratelimit.New(20, time.Hour, 20),
		chatLimiter:    ratelimit.New(60, time.Minute, 20),
		epochLimiter:   ratelimit.New(60, time.Hour, 10),
		guestLinkLimit: ratelimit.New(60, time.Hour, 30),
		guestJoinLimit: ratelimit.New(30, time.Minute, 30),
		resetLimiter:   ratelimit.New(20, time.Minute, 20),
		clientErrLimit: ratelimit.New(30, time.Hour, 10),
		clientErrors:   clienterrors.New(),
	}
}

// Handler returns the complete HTTP handler.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()

	// Health check (used by systemd/deploy scripts). Does not leak details.
	mux.HandleFunc("GET /healthz", s.handleHealth)

	// Auth
	mux.HandleFunc("POST /api/auth/register", s.handleRegister)
	mux.HandleFunc("POST /api/auth/login", s.handleLogin)
	mux.HandleFunc("POST /api/auth/prelogin", s.handlePrelogin)
	mux.HandleFunc("POST /api/auth/reset/check", s.handleResetCheck)
	mux.HandleFunc("POST /api/auth/reset", s.handleReset)
	mux.Handle("POST /api/auth/key-backup", s.requireAuth(s.handleKeyBackup))
	mux.Handle("POST /api/auth/logout", s.requireAuth(s.handleLogout))
	mux.Handle("GET /api/auth/me", s.orGuest(s.handleMe, s.handleGuestMe))
	mux.Handle("PATCH /api/auth/me", s.requireAuth(s.handleUpdateMe))
	mux.Handle("PUT /api/auth/read-receipts", s.requireAuth(s.handleReadReceipts))
	mux.Handle("DELETE /api/auth/me", s.requireAuth(s.handleDeleteMe))
	mux.Handle("GET /api/auth/devices", s.requireAuth(s.handleDevices))
	mux.Handle("DELETE /api/auth/devices/{id}", s.requireAuth(s.handleDeleteDevice))
	mux.Handle("POST /api/auth/devices/sign-out-others", s.requireAuth(s.handleSignOutOthers))

	// Invite codes (only for users the admin allowed)
	mux.Handle("GET /api/invites", s.requireAuth(s.handleInvites))
	mux.Handle("POST /api/invites", s.requireAuth(s.handleCreateInvite))
	mux.Handle("DELETE /api/invites/{code}", s.requireAuth(s.handleRevokeInvite))
	mux.Handle("POST /api/invites/{code}/hide", s.requireAuth(s.handleHideInvite))

	// Web Push
	mux.Handle("GET /api/push", s.requireAuth(s.handlePushStatus))
	mux.Handle("POST /api/push/subscription", s.requireAuth(s.handlePushSubscribe))
	mux.Handle("DELETE /api/push/subscription", s.requireAuth(s.handlePushUnsubscribe))

	// Friends
	mux.Handle("GET /api/friends", s.requireAuth(s.handleFriends))
	mux.Handle("DELETE /api/friends/{friendId}", s.requireAuth(s.handleRemoveFriend))
	mux.Handle("POST /api/friends/request", s.requireAuth(s.handleSendRequest))
	mux.Handle("GET /api/calls", s.requireAuth(s.handleCalls))
	mux.Handle("POST /api/calls/answer", s.requireAuth(s.handleCallAnswer))
	mux.Handle("POST /api/calls/seen", s.requireAuth(s.handleCallsSeen))
	mux.Handle("DELETE /api/calls", s.requireAuth(s.handleClearCalls))
	mux.Handle("GET /api/friends/requests", s.requireAuth(s.handleRequests))
	mux.Handle("POST /api/friends/requests/{id}/accept", s.requireAuth(s.handleAcceptRequest))
	mux.Handle("DELETE /api/friends/requests/{id}", s.requireAuth(s.handleDeclineRequest))

	// Rooms & LiveKit
	mux.Handle("POST /api/rooms", s.requireAuth(s.handleCreateRoom))
	mux.Handle("GET /api/rooms/{id}", s.orGuest(s.handleGetRoom, s.handleGetRoom))
	mux.Handle("POST /api/livekit/token", s.orGuest(s.handleLiveKitToken, s.handleLiveKitToken))
	mux.HandleFunc("POST "+WebhookPath, s.handleLiveKitWebhook)

	// Guests: people without an account, let into one call by a link
	mux.Handle("POST /api/rooms/{id}/guest-links", s.requireAuth(s.handleCreateGuestLink))
	mux.Handle("DELETE /api/rooms/{id}/guests/{guestId}", s.requireAuth(s.handleRemoveGuest))
	mux.HandleFunc("POST /api/guest/check", s.handleGuestCheck)
	mux.HandleFunc("POST /api/guest/join", s.handleGuestJoin)
	mux.HandleFunc("POST /api/guest/leave", s.handleGuestLeave)

	// Groups (named rooms with fixed members)
	mux.Handle("GET /api/groups", s.requireAuth(s.handleGroups))
	mux.Handle("POST /api/groups", s.requireAuth(s.handleCreateGroup))
	mux.Handle("PATCH /api/groups/{id}", s.requireAuth(s.handleUpdateGroup))
	mux.Handle("DELETE /api/groups/{id}", s.requireAuth(s.handleDeleteGroup))
	mux.Handle("POST /api/groups/{id}/members", s.requireAuth(s.handleAddGroupMember))
	mux.Handle("DELETE /api/groups/{id}/members/{userId}", s.requireAuth(s.handleRemoveGroupMember))
	mux.Handle("PUT /api/groups/{id}/members/{userId}/role", s.requireAuth(s.handleSetGroupRole))
	mux.Handle("PUT /api/groups/{id}/notify", s.requireAuth(s.handleSetGroupNotify))
	mux.Handle("PUT /api/groups/layout", s.requireAuth(s.handleGroupLayout))
	mux.Handle("POST /api/friends/{friendId}/chat", s.requireAuth(s.handleOpenDirectChat))
	// {id}: a group, or a 1:1 chat for everything under /chat and /notify.
	mux.Handle("PUT /api/groups/{id}/chat/zero-knowledge", s.requireAuth(s.handleSetZeroKnowledge))
	mux.Handle("PUT /api/groups/{id}/chat/expiry", s.requireAuth(s.handleSetChatExpiry))
	mux.Handle("GET /api/groups/{id}/chat/storage", s.requireAuth(s.handleChatStorage))
	mux.Handle("POST /api/groups/{id}/chat/purge", s.requireAuth(s.handlePurgeChat))
	mux.Handle("GET /api/groups/{id}/chat/held", s.requireAuth(s.handleHeldMessages))
	mux.Handle("PUT /api/groups/{id}/chat/stored", s.requireAuth(s.handleMarkStored))
	mux.Handle("PUT /api/groups/{id}/chat/read", s.requireAuth(s.handleChatRead))
	mux.Handle("GET /api/groups/{id}/chat/keys", s.requireAuth(s.handleChatKeys))
	mux.Handle("POST /api/groups/{id}/chat/epochs", s.requireAuth(s.handleCreateChatEpoch))
	mux.Handle("GET /api/groups/{id}/chat/messages", s.requireAuth(s.handleChatMessages))
	mux.Handle("POST /api/groups/{id}/chat/messages", s.requireAuth(s.handlePostChatMessage))
	mux.Handle("PATCH /api/groups/{id}/chat/messages/{msgId}", s.requireAuth(s.handleEditChatMessage))
	mux.Handle("DELETE /api/groups/{id}/chat/messages/{msgId}", s.requireAuth(s.handleDeleteChatMessage))
	mux.Handle("GET /api/groups/{id}/chat/pins", s.requireAuth(s.handleChatPins))
	mux.Handle("GET /api/groups/{id}/chat/responses", s.requireAuth(s.handleChatResponses))
	mux.Handle("PUT /api/groups/{id}/chat/messages/{msgId}/response", s.requireAuth(s.handleRespondToCard))
	mux.Handle("DELETE /api/groups/{id}/chat/messages/{msgId}/response", s.requireAuth(s.handleRespondToCard))
	mux.Handle("PUT /api/groups/{id}/chat/messages/{msgId}/reaction", s.requireAuth(s.handleReact))
	mux.Handle("DELETE /api/groups/{id}/chat/messages/{msgId}/reaction", s.requireAuth(s.handleReact))
	mux.Handle("GET /api/groups/{id}/chat/reminders", s.requireAuth(s.handleChatReminders))
	mux.Handle("PUT /api/groups/{id}/chat/messages/{msgId}/reminder", s.requireAuth(s.handleChatReminder))
	mux.Handle("DELETE /api/groups/{id}/chat/messages/{msgId}/reminder", s.requireAuth(s.handleChatReminder))
	mux.Handle("PUT /api/groups/{id}/chat/messages/{msgId}/pin", s.requireAuth(s.handlePinChatMessage))
	mux.Handle("DELETE /api/groups/{id}/chat/messages/{msgId}/pin", s.requireAuth(s.handlePinChatMessage))

	// Admin panel (admin rights are granted on the server's command line)
	mux.Handle("GET /api/admin/overview", s.requireAdmin(s.handleAdminOverview))
	mux.Handle("GET /api/admin/users", s.requireAdmin(s.handleAdminUsers))
	mux.Handle("DELETE /api/admin/users/{id}", s.requireAdmin(s.handleAdminDeleteUser))
	mux.Handle("POST /api/admin/users/{id}/logout", s.requireAdmin(s.handleAdminLogoutUser))
	mux.Handle("POST /api/admin/users/{id}/password-reset", s.requireAdmin(s.handleAdminPasswordReset))
	mux.Handle("PUT /api/admin/users/{id}/can-invite", s.requireAdmin(s.handleAdminSetCanInvite))
	mux.Handle("GET /api/admin/users/{id}/export", s.requireAdmin(s.handleAdminExportUser))
	mux.Handle("GET /api/admin/update", s.requireAdmin(s.handleAdminUpdateInfo))
	mux.Handle("POST /api/admin/update/check", s.requireAdmin(s.handleAdminUpdateCheck))
	mux.Handle("POST /api/admin/update", s.requireAdmin(s.handleAdminStartUpdate))
	mux.Handle("GET /api/admin/client-errors", s.requireAdmin(s.handleAdminClientErrors))
	mux.Handle("DELETE /api/admin/client-errors", s.requireAdmin(s.handleAdminClearClientErrors))

	// JavaScript error reports (anonymous, see handlers_client_errors.go)
	mux.HandleFunc("POST /api/client-errors", s.handleClientError)

	// Realtime
	mux.Handle("GET /ws", s.orGuest(s.handleWS, s.handleGuestWS))

	// LiveKit signalling (WebSocket) is reverse-proxied so that the browser
	// only ever talks to one origin with one TLS certificate.
	if target, err := url.Parse(s.cfg.LiveKitInternalURL); err == nil {
		proxy := &httputil.ReverseProxy{Rewrite: func(r *httputil.ProxyRequest) {
			r.SetURL(target)
			r.Out.Host = r.In.Host
			// Rewrite drops forwarding headers sent by the client, so LiveKit
			// sees the address we determined and not one the client made up.
			r.SetXForwarded()
			r.Out.Header.Set("X-Forwarded-For", s.clientIP(r.In))
			// LiveKit authenticates with its own token: the session cookie is
			// none of its business.
			r.Out.Header.Del("Cookie")
		}}
		proxy.ErrorHandler = func(w http.ResponseWriter, r *http.Request, err error) {
			slog.Warn("livekit proxy", "err", err)
			http.Error(w, "media server unavailable", http.StatusBadGateway)
		}
		mux.Handle("/rtc", proxy)
		mux.Handle("/rtc/", proxy)
	}

	// Unknown API routes must not fall through to the SPA.
	mux.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
		writeError(w, http.StatusNotFound, "Not found")
	})

	// Frontend (static files + SPA routes)
	mux.Handle("/", s.staticHandler())

	var h http.Handler = mux
	h = s.csrfProtect(h)
	h = s.apiRateLimit(h)
	h = securityHeaders(s.cfg)(h)
	h = recoverer(h)
	h = requestLogger(h)
	return h
}

// ── JSON helpers ─────────────────────────────────────────────────────────────

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

const maxBody = 16 << 10

// readJSON decodes a small JSON body strictly (unknown fields rejected).
func readJSON(w http.ResponseWriter, r *http.Request, dst any) bool {
	return readJSONLimit(w, r, dst, maxBody)
}

// readJSONLimit is readJSON with a different size limit (bytes).
func readJSONLimit(w http.ResponseWriter, r *http.Request, dst any, limit int64) bool {
	if ct := r.Header.Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		writeError(w, http.StatusUnsupportedMediaType, "Expected application/json")
		return false
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, limit))
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		writeError(w, http.StatusBadRequest, "Invalid request body")
		return false
	}
	if err := dec.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		writeError(w, http.StatusBadRequest, "Invalid request body")
		return false
	}
	return true
}

// clientIP returns the remote IP. X-Forwarded-For is only honoured when
// VOXELY_TRUST_PROXY is set (i.e. a trusted reverse proxy is in front).
func (s *Server) clientIP(r *http.Request) string {
	if s.cfg.TrustProxy {
		if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
			parts := strings.Split(xff, ",")
			return strings.TrimSpace(parts[len(parts)-1])
		}
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

// rateKey is the client address as the rate limits count it. A single IPv6
// user usually controls a whole /64, so addresses in it share one budget;
// otherwise every request could come from a fresh address.
func (s *Server) rateKey(r *http.Request) string {
	ip := s.clientIP(r)
	addr, err := netip.ParseAddr(ip)
	if err != nil {
		return ip
	}
	addr = addr.Unmap()
	if addr.Is4() {
		return addr.String()
	}
	p, err := addr.Prefix(64)
	if err != nil {
		return ip
	}
	return p.String()
}

// HealthHandler serves only /healthz and the LiveKit webhook (for the
// loopback listener in production, which must not expose the application
// over plain HTTP).
func (s *Server) HealthHandler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", s.handleHealth)
	mux.HandleFunc("POST "+WebhookPath, s.handleLiveKitWebhook)
	return recoverer(mux)
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
	defer cancel()
	if err := s.store.Ping(ctx); err != nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"status": "error"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

// ── Authentication ───────────────────────────────────────────────────────────

func (s *Server) cookieName() string {
	if s.cfg.IsProduction() {
		// __Host- prefix: Secure, Path=/, no Domain – cannot be set by subdomains.
		return "__Host-voxely_session"
	}
	return "voxely_session"
}

func (s *Server) setSessionCookie(w http.ResponseWriter, token string, expires time.Time) {
	http.SetCookie(w, &http.Cookie{
		Name:     s.cookieName(),
		Value:    token,
		Path:     "/",
		Expires:  expires,
		MaxAge:   int(time.Until(expires).Seconds()),
		HttpOnly: true,
		Secure:   s.cfg.IsProduction(),
		SameSite: http.SameSiteStrictMode,
	})
}

func (s *Server) clearSessionCookie(w http.ResponseWriter) {
	http.SetCookie(w, &http.Cookie{
		Name: s.cookieName(), Value: "", Path: "/", MaxAge: -1,
		HttpOnly: true, Secure: s.cfg.IsProduction(), SameSite: http.SameSiteStrictMode,
	})
}

// startSession creates a new session and sets the cookie.
func (s *Server) startSession(ctx context.Context, w http.ResponseWriter, r *http.Request, userID string) error {
	token, hash := auth.NewSessionToken()
	expires := time.Now().Add(s.cfg.SessionTTL)
	if err := s.store.CreateSession(ctx, hash, userID, expires, deviceLabel(r.UserAgent())); err != nil {
		return err
	}
	s.setSessionCookie(w, token, expires)
	return nil
}

type authedHandler func(w http.ResponseWriter, r *http.Request, u store.PublicUser, sessionHash []byte)

func (s *Server) requireAuth(next authedHandler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, err := r.Cookie(s.cookieName())
		if err != nil || c.Value == "" || len(c.Value) > 100 {
			writeError(w, http.StatusUnauthorized, "Unauthorized")
			return
		}
		hash := auth.HashToken(c.Value)
		sess, err := s.store.SessionByHash(r.Context(), hash)
		if err != nil {
			if !errors.Is(err, store.ErrNotFound) {
				slog.Error("session lookup", "err", err)
			}
			s.clearSessionCookie(w)
			writeError(w, http.StatusUnauthorized, "Unauthorized")
			return
		}
		// Sliding expiration, written at most once per hour per session.
		if time.Since(sess.LastSeenAt) > time.Hour {
			expires := time.Now().Add(s.cfg.SessionTTL)
			if err := s.store.TouchSession(r.Context(), hash, expires); err == nil {
				s.setSessionCookie(w, c.Value, expires)
			}
		}
		next(w, r, sess.User, hash)
	})
}

func (s *Server) handleWS(w http.ResponseWriter, r *http.Request, u store.PublicUser, sessionHash []byte) {
	s.hub.Serve(w, r, u, sessionHash)
}
