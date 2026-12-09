package server

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"time"

	"github.com/strkev/voxely/internal/auth"
	"github.com/strkev/voxely/internal/metrics"
	"github.com/strkev/voxely/internal/store"
	"github.com/strkev/voxely/internal/validate"
)

// The admin panel shows the server load and the accounts and can delete
// accounts, sign them out, export their data and grant the invite right.
// Admin rights themselves are only granted on the server with
// `voxely-admin admins allow <name>`; they are checked against the database
// on every request, so revoking them is immediate.

// SetMetrics enables the admin panel's load statistics.
func (s *Server) SetMetrics(m *metrics.Collector) { s.metrics = m }

func (s *Server) requireAdmin(next authedHandler) http.Handler {
	return s.requireAuth(func(w http.ResponseWriter, r *http.Request, u store.PublicUser, sessionHash []byte) {
		ok, err := s.store.IsAdmin(r.Context(), u.ID)
		if err != nil && !errors.Is(err, store.ErrNotFound) {
			slog.Error("admin check", "err", err)
			writeError(w, http.StatusInternalServerError, "Internal error")
			return
		}
		if !ok {
			writeError(w, http.StatusForbidden, "Forbidden")
			return
		}
		next(w, r, u, sessionHash)
	})
}

func (s *Server) handleAdminOverview(w http.ResponseWriter, r *http.Request, _ store.PublicUser, _ []byte) {
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()

	counts, err := s.store.UserCounts(ctx)
	if err != nil {
		slog.Error("admin overview counts", "err", err)
		writeError(w, http.StatusInternalServerError, "Internal error")
		return
	}
	growth, err := s.store.UserGrowth(ctx, 365)
	if err != nil {
		slog.Error("admin overview growth", "err", err)
		writeError(w, http.StatusInternalServerError, "Internal error")
		return
	}
	daily, err := s.store.DailyStatsSince(ctx, 90)
	if err != nil {
		slog.Error("admin overview daily", "err", err)
		writeError(w, http.StatusInternalServerError, "Internal error")
		return
	}

	resp := map[string]any{
		"users":    counts,
		"growth":   growth,
		"daily":    daily,
		"realtime": s.hub.Snapshot(),
	}
	if s.metrics != nil {
		sys, samples, livekit := s.metrics.Current()
		resp["system"] = sys
		resp["history"] = samples
		resp["livekit"] = livekit
		resp["process"] = s.metrics.Process()
	}
	writeJSON(w, http.StatusOK, resp)
}

type adminUserEntry struct {
	store.AdminUser
	Online bool `json:"online"`
}

func (s *Server) handleAdminUsers(w http.ResponseWriter, r *http.Request, _ store.PublicUser, _ []byte) {
	users, err := s.store.AdminUsers(r.Context())
	if err != nil {
		slog.Error("admin users", "err", err)
		writeError(w, http.StatusInternalServerError, "Internal error")
		return
	}
	online := s.hub.Snapshot().Online
	out := make([]adminUserEntry, len(users))
	for i, u := range users {
		out[i] = adminUserEntry{AdminUser: u, Online: online[u.ID]}
	}
	writeJSON(w, http.StatusOK, map[string]any{"users": out})
}

// ── Admin actions ────────────────────────────────────────────────────────────
//
// Admin rights themselves are only granted and withdrawn on the server
// (`voxely-admin admins …`). In the panel, admins cannot act on themselves
// (that is what the account settings are for) or on other admins, so one
// admin can never lock out or delete another. Every action is logged.

// adminTarget loads the user named in the path and enforces the rules above.
func (s *Server) adminTarget(w http.ResponseWriter, r *http.Request, admin store.PublicUser) (store.User, bool) {
	id := r.PathValue("id")
	if !validate.UUID(id) {
		writeError(w, http.StatusBadRequest, "Invalid user id")
		return store.User{}, false
	}
	if id == admin.ID {
		writeError(w, http.StatusBadRequest, "Use the account settings for your own account")
		return store.User{}, false
	}
	target, err := s.store.UserByID(r.Context(), id)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "User not found")
		return store.User{}, false
	}
	if err != nil {
		s.internalError(w, "admin target", err)
		return store.User{}, false
	}
	isAdmin, err := s.store.IsAdmin(r.Context(), id)
	if err != nil {
		s.internalError(w, "admin target", err)
		return store.User{}, false
	}
	if isAdmin {
		writeError(w, http.StatusForbidden, "Other admins can only be changed on the server (voxely-admin)")
		return store.User{}, false
	}
	return target, true
}

func auditLog(admin store.PublicUser, action string, target store.User) {
	slog.Info("admin action", "admin", admin.Name, "action", action, "user", target.Name, "userId", target.ID)
}

// handleAdminDeleteUser deletes an account. The admin confirms with their
// own password, so a forgotten open session cannot be used to wipe accounts.
func (s *Server) handleAdminDeleteUser(w http.ResponseWriter, r *http.Request, admin store.PublicUser, _ []byte) {
	var req struct {
		Password string `json:"password"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	if s.loginUserLimit.Blocked("pw:" + admin.ID) {
		writeError(w, http.StatusTooManyRequests, "Too many attempts, please try again later.")
		return
	}
	self, err := s.store.UserByID(r.Context(), admin.ID)
	if err != nil {
		s.internalError(w, "load admin", err)
		return
	}
	if ok, _ := auth.VerifyPassword(r.Context(), req.Password, self.PasswordHash); !ok || len(req.Password) > 256 {
		s.loginUserLimit.Penalize("pw:" + admin.ID)
		writeError(w, http.StatusUnauthorized, "Password is incorrect")
		return
	}
	target, ok := s.adminTarget(w, r, admin)
	if !ok {
		return
	}
	friends, _ := s.store.FriendIDs(r.Context(), target.ID)
	if err := s.store.DeleteUser(r.Context(), target.ID); err != nil {
		s.internalError(w, "admin delete user", err)
		return
	}
	s.hub.CloseUser(target.ID, nil)
	for _, fid := range friends {
		s.hub.EmitToUser(fid, "friend:removed", map[string]string{"userId": target.ID})
	}
	s.hub.InvalidateFriends(r.Context(), append(friends, target.ID)...)
	auditLog(admin, "delete", target)
	writeJSON(w, http.StatusOK, map[string]string{"message": "Account deleted"})
}

func (s *Server) handleAdminLogoutUser(w http.ResponseWriter, r *http.Request, admin store.PublicUser, _ []byte) {
	target, ok := s.adminTarget(w, r, admin)
	if !ok {
		return
	}
	n, err := s.store.DeleteUserSessions(r.Context(), target.ID, nil)
	if err != nil {
		s.internalError(w, "admin logout user", err)
		return
	}
	s.hub.CloseUser(target.ID, nil)
	auditLog(admin, "sign out everywhere", target)
	writeJSON(w, http.StatusOK, map[string]any{"sessions": n})
}

func (s *Server) handleAdminSetCanInvite(w http.ResponseWriter, r *http.Request, admin store.PublicUser, _ []byte) {
	var req struct {
		Allowed bool `json:"allowed"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	target, ok := s.adminTarget(w, r, admin)
	if !ok {
		return
	}
	if err := s.store.SetCanInvite(r.Context(), target.ID, req.Allowed); err != nil {
		s.internalError(w, "admin set can invite", err)
		return
	}
	action := "allow invites"
	if !req.Allowed {
		action = "deny invites"
	}
	auditLog(admin, action, target)
	writeJSON(w, http.StatusOK, map[string]bool{"canInvite": req.Allowed})
}

// handleAdminExportUser returns the DSGVO Art. 15 export (same as the CLI).
func (s *Server) handleAdminExportUser(w http.ResponseWriter, r *http.Request, admin store.PublicUser, _ []byte) {
	id := r.PathValue("id")
	if !validate.UUID(id) {
		writeError(w, http.StatusBadRequest, "Invalid user id")
		return
	}
	target, err := s.store.UserByID(r.Context(), id)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "User not found")
		return
	}
	if err != nil {
		s.internalError(w, "admin export", err)
		return
	}
	ex, err := s.store.ExportUser(r.Context(), target.ID)
	if err != nil {
		s.internalError(w, "admin export", err)
		return
	}
	auditLog(admin, "export", target)
	w.Header().Set("Content-Disposition", `attachment; filename="voxely-export.json"`)
	writeJSON(w, http.StatusOK, ex)
}
