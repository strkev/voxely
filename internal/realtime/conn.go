package realtime

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"log/slog"
	"sync"
	"time"

	"github.com/coder/websocket"
)

const (
	sendBuffer    = 128
	writeTimeout  = 10 * time.Second
	pingInterval  = 25 * time.Second
	maxMessageLen = 16 << 10    // 16 KiB – the largest legitimate message is a wrapped key
	recheckEvery  = time.Minute // logout/deletion via `voxely-admin` takes effect within a minute
)

// Conn is one authenticated WebSocket connection (one browser tab) of a user
// or a guest.
type Conn struct {
	id          string
	userID      string
	guest       bool // no account, see guests.go
	sessionHash string
	hub         *Hub
	ws          *websocket.Conn
	send        chan []byte
	closeOnce   sync.Once
	done        chan struct{}

	// The following fields are guarded by hub.mu.
	name      string
	roomID    string
	publicKey string
	joinedAt  time.Time
	keyWait   *time.Timer // runs while the room key is due, see keywait.go
}

// StatusSessionEnded tells the client that its session is gone (logout,
// revocation, expiry) and that it must not reconnect.
const StatusSessionEnded websocket.StatusCode = 4401

func newConnID() string {
	var b [12]byte
	_, _ = rand.Read(b[:])
	return base64.RawURLEncoding.EncodeToString(b[:])
}

type outbound struct {
	T string `json:"t"`
	D any    `json:"d,omitempty"`
}

type inbound struct {
	T string          `json:"t"`
	D json.RawMessage `json:"d"`
}

func encode(event string, data any) []byte {
	b, err := json.Marshal(outbound{T: event, D: data})
	if err != nil {
		slog.Error("marshal event", "event", event, "err", err)
		return nil
	}
	return b
}

// enqueue never blocks: a client that cannot keep up is disconnected.
func (c *Conn) enqueue(msg []byte) {
	if msg == nil {
		return
	}
	select {
	case <-c.done:
	case c.send <- msg:
	default:
		slog.Warn("ws send buffer full, closing", "conn", c.id)
		go c.close(websocket.StatusPolicyViolation, "too slow")
	}
}

func (c *Conn) emit(event string, data any) { c.enqueue(encode(event, data)) }

func (c *Conn) close(code websocket.StatusCode, reason string) {
	c.closeOnce.Do(func() {
		close(c.done)
		_ = c.ws.Close(code, reason)
	})
}

func (c *Conn) writeLoop(ctx context.Context) {
	ping := time.NewTicker(pingInterval)
	defer ping.Stop()
	recheck := time.NewTicker(recheckEvery)
	defer recheck.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-c.done:
			return
		case msg := <-c.send:
			wctx, cancel := context.WithTimeout(ctx, writeTimeout)
			err := c.ws.Write(wctx, websocket.MessageText, msg)
			cancel()
			if err != nil {
				c.close(websocket.StatusGoingAway, "write failed")
				return
			}
		case <-ping.C:
			pctx, cancel := context.WithTimeout(ctx, writeTimeout)
			err := c.ws.Ping(pctx)
			cancel()
			if err != nil {
				c.close(websocket.StatusGoingAway, "ping timeout")
				return
			}
		case <-recheck.C:
			// Long-lived connections must not outlive their session.
			if !c.hub.sessionValid(ctx, c) {
				// The close code tells the client not to reconnect.
				c.close(StatusSessionEnded, "session expired")
				return
			}
		}
	}
}

func (c *Conn) readLoop(ctx context.Context) {
	c.ws.SetReadLimit(maxMessageLen)
	for {
		typ, data, err := c.ws.Read(ctx)
		if err != nil {
			var ce websocket.CloseError
			if !errors.As(err, &ce) && ctx.Err() == nil {
				slog.Debug("ws read", "conn", c.id, "err", err)
			}
			return
		}
		if typ != websocket.MessageText {
			continue
		}
		if !c.hub.events.Allow(c.id) {
			c.emit("error", map[string]string{"message": "Too many events – slow down."})
			continue
		}
		var msg inbound
		if err := json.Unmarshal(data, &msg); err != nil || msg.T == "" {
			continue
		}
		c.hub.dispatch(ctx, c, msg)
	}
}
