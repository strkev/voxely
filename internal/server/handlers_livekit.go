package server

import (
	"errors"
	"log/slog"
	"net/http"
	"time"

	"github.com/strkev/voxely/internal/livekit"
	"github.com/strkev/voxely/internal/validate"
)

// WebhookPath receives LiveKit webhooks. LiveKit posts to the loopback
// listener (http://127.0.0.1:8080/api/livekit/webhook, see livekit.yaml);
// every request is authenticated by its signature, not by where it comes from.
const WebhookPath = "/api/livekit/webhook"

func (s *Server) roomService() livekit.RoomService {
	return livekit.RoomService{BaseURL: s.cfg.LiveKitInternalURL, APIKey: s.cfg.LiveKitAPIKey, APISecret: s.cfg.LiveKitAPISecret}
}

// handleLiveKitWebhook keeps the hub's view of who is connected to LiveKit
// up to date (see realtime/media.go).
func (s *Server) handleLiveKitWebhook(w http.ResponseWriter, r *http.Request) {
	ev, err := livekit.ReceiveWebhook(r, s.cfg.LiveKitAPIKey, s.cfg.LiveKitAPISecret, time.Now())
	if err != nil {
		if errors.Is(err, livekit.ErrWebhookAuth) {
			slog.Warn("livekit webhook rejected", "err", err, "ip", s.clientIP(r))
			writeError(w, http.StatusUnauthorized, "Invalid signature")
			return
		}
		writeError(w, http.StatusBadRequest, "Invalid webhook")
		return
	}
	room := ev.RoomName()
	switch ev.Event {
	case livekit.EventParticipantJoined:
		if validate.RoomID(room) {
			s.hub.MediaJoined(room, ev.ParticipantIdentity(), ev.ParticipantSid())
		}
	case livekit.EventParticipantLeft:
		s.hub.MediaLeft(room, ev.ParticipantIdentity(), ev.ParticipantSid())
	case livekit.EventRoomFinished:
		s.hub.MediaRoomFinished(room)
	}
	w.WriteHeader(http.StatusNoContent)
}
