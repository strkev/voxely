package server

import (
	"net/http"

	"github.com/strkev/voxely/internal/store"
)

// handleCalls lists the user's recent calls, newest first.
func (s *Server) handleCalls(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	calls, err := s.store.Calls(r.Context(), u.ID)
	if err != nil {
		s.internalError(w, "list calls", err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"calls": calls})
}

// handleCallsSeen marks missed calls as looked at, on all of the user's devices.
func (s *Server) handleCallsSeen(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	var req struct {
		UpTo int64 `json:"upTo"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	if err := s.store.MarkCallsSeen(r.Context(), u.ID, req.UpTo); err != nil {
		s.internalError(w, "mark calls seen", err)
		return
	}
	s.hub.CallsChanged(u.ID)
	writeJSON(w, http.StatusOK, map[string]any{"success": true})
}

// handleClearCalls empties the user's own list.
func (s *Server) handleClearCalls(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	if err := s.store.ClearCalls(r.Context(), u.ID); err != nil {
		s.internalError(w, "clear calls", err)
		return
	}
	s.hub.CallsChanged(u.ID)
	writeJSON(w, http.StatusOK, map[string]any{"success": true})
}
