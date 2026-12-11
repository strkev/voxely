package server

import (
	"net/http"

	"github.com/strkev/voxely/internal/clienterrors"
	"github.com/strkev/voxely/internal/store"
)

// Browsers report JavaScript errors here (anonymously, also before login);
// admins see them in the admin panel. See internal/clienterrors.

func (s *Server) handleClientError(w http.ResponseWriter, r *http.Request) {
	if !s.clientErrLimit.Allow(s.clientIP(r)) {
		// Silently drop: a looping error must not turn into an error itself.
		w.WriteHeader(http.StatusNoContent)
		return
	}
	var rep clienterrors.Report
	if !readJSONLimit(w, r, &rep, 8<<10) {
		return
	}
	if !s.clientErrors.Add(rep) {
		writeError(w, http.StatusBadRequest, "Message required")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleAdminClientErrors(w http.ResponseWriter, _ *http.Request, _ store.PublicUser, _ []byte) {
	writeJSON(w, http.StatusOK, map[string]any{"errors": s.clientErrors.List(), "max": clienterrors.MaxEntries})
}

func (s *Server) handleAdminClearClientErrors(w http.ResponseWriter, _ *http.Request, _ store.PublicUser, _ []byte) {
	s.clientErrors.Clear()
	w.WriteHeader(http.StatusNoContent)
}
