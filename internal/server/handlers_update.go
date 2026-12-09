package server

import (
	"errors"
	"log/slog"
	"net/http"

	"github.com/strkev/voxely/internal/auth"
	"github.com/strkev/voxely/internal/store"
	"github.com/strkev/voxely/internal/update"
)

// SetUpdater enables the update check (and start) in the admin panel.
func (s *Server) SetUpdater(u *update.Checker) { s.updater = u }

func (s *Server) handleAdminUpdateInfo(w http.ResponseWriter, r *http.Request, _ store.PublicUser, _ []byte) {
	if s.updater == nil {
		writeJSON(w, http.StatusOK, update.Info{})
		return
	}
	writeJSON(w, http.StatusOK, s.updater.Info())
}

func (s *Server) handleAdminUpdateCheck(w http.ResponseWriter, r *http.Request, _ store.PublicUser, _ []byte) {
	if s.updater == nil {
		writeError(w, http.StatusNotFound, "Update check is disabled")
		return
	}
	if err := s.updater.Check(r.Context(), false); errors.Is(err, update.ErrTooSoon) {
		writeError(w, http.StatusTooManyRequests, "Checked a moment ago, try again in 30 seconds")
		return
	}
	// A failed check is reported in Info().Error.
	writeJSON(w, http.StatusOK, s.updater.Info())
}

// handleAdminStartUpdate asks the root helper to install the latest release.
// The admin confirms with their password; the helper decides what to install.
func (s *Server) handleAdminStartUpdate(w http.ResponseWriter, r *http.Request, admin store.PublicUser, _ []byte) {
	var req struct {
		Version  string `json:"version"`
		Password string `json:"password"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	if s.updater == nil {
		writeError(w, http.StatusNotFound, "Update check is disabled")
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
	if err := s.updater.Request(req.Version, admin.Name); err != nil {
		writeError(w, http.StatusConflict, err.Error())
		return
	}
	slog.Info("admin action", "admin", admin.Name, "action", "start update", "version", req.Version)
	writeJSON(w, http.StatusAccepted, s.updater.Info())
}
