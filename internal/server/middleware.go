package server

import (
	"bufio"
	"errors"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"runtime/debug"
	"slices"
	"strings"
	"time"

	"github.com/strkev/voxely/internal/config"
)

// securityHeaders sets a strict Content-Security-Policy and hardening headers.
// The frontend ships no inline scripts and loads nothing from third parties,
// which is what makes browser-side end-to-end encryption trustworthy.
func securityHeaders(cfg *config.Config) func(http.Handler) http.Handler {
	connect := []string{"'self'"}
	if cfg.LiveKitPublicURL != "" {
		if u, err := url.Parse(cfg.LiveKitPublicURL); err == nil && u.Host != "" {
			connect = append(connect, u.Scheme+"://"+u.Host)
		}
	}
	if !cfg.IsProduction() {
		// esbuild live-reload event stream in development.
		connect = append(connect, "http://localhost:8081")
	}
	csp := strings.Join([]string{
		"default-src 'self'",
		"script-src 'self' 'wasm-unsafe-eval'",
		"style-src 'self'",
		"img-src 'self' data: blob:",
		"media-src 'self' blob:",
		"font-src 'self'",
		"connect-src " + strings.Join(connect, " "),
		"worker-src 'self' blob:",
		"manifest-src 'self'",
		"object-src 'none'",
		"base-uri 'none'",
		"form-action 'self'",
		"frame-ancestors 'none'",
	}, "; ")
	if cfg.IsProduction() {
		csp += "; upgrade-insecure-requests"
	}

	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			h := w.Header()
			h.Set("Content-Security-Policy", csp)
			h.Set("X-Content-Type-Options", "nosniff")
			h.Set("X-Frame-Options", "DENY")
			h.Set("Referrer-Policy", "no-referrer")
			h.Set("Cross-Origin-Opener-Policy", "same-origin")
			h.Set("Cross-Origin-Resource-Policy", "same-origin")
			h.Set("Permissions-Policy",
				"camera=(self), microphone=(self), display-capture=(self), fullscreen=(self), "+
					"speaker-selection=(self), geolocation=(), payment=(), usb=(), interest-cohort=()")
			if cfg.IsProduction() {
				h.Set("Strict-Transport-Security", "max-age=63072000; includeSubDomains")
			}
			next.ServeHTTP(w, r)
		})
	}
}

// csrfProtect rejects state-changing API requests that do not originate from
// our own origin. Together with SameSite=Strict cookies this blocks CSRF.
func (s *Server) csrfProtect(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodGet, http.MethodHead, http.MethodOptions:
			next.ServeHTTP(w, r)
			return
		}
		// LiveKit webhooks are server-to-server and carry a signature instead.
		if strings.HasPrefix(r.URL.Path, "/api/") && r.URL.Path != WebhookPath {
			origin := r.Header.Get("Origin")
			ok := false
			switch {
			case origin != "":
				ok = slices.Contains(s.cfg.AllowedOrigins(), origin)
			default:
				ok = r.Header.Get("Sec-Fetch-Site") == "same-origin"
			}
			if !ok {
				writeError(w, http.StatusForbidden, "Cross-origin request blocked")
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

func (s *Server) apiRateLimit(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		limited := strings.HasPrefix(r.URL.Path, "/api/") || r.URL.Path == "/ws"
		if limited && !s.isLocalWebhook(r) && !s.apiLimiter.Allow(s.rateKey(r)) {
			w.Header().Set("Retry-After", "60")
			writeError(w, http.StatusTooManyRequests, "Too many requests, please try again later.")
			return
		}
		next.ServeHTTP(w, r)
	})
}

func recoverer(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if rec := recover(); rec != nil {
				if rec == http.ErrAbortHandler {
					panic(rec)
				}
				slog.Error("panic", "err", rec, "stack", string(debug.Stack()))
				writeError(w, http.StatusInternalServerError, "Internal server error")
			}
		}()
		next.ServeHTTP(w, r)
	})
}

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (r *statusRecorder) WriteHeader(code int) {
	if r.status == 0 {
		r.status = code
	}
	r.ResponseWriter.WriteHeader(code)
}

func (r *statusRecorder) Write(b []byte) (int, error) {
	if r.status == 0 {
		r.status = http.StatusOK
	}
	return r.ResponseWriter.Write(b)
}

// Hijack is required for WebSocket upgrades (realtime hub and LiveKit proxy).
func (r *statusRecorder) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	hj, ok := r.ResponseWriter.(http.Hijacker)
	if !ok {
		return nil, nil, errors.New("hijack not supported")
	}
	if r.status == 0 {
		r.status = http.StatusSwitchingProtocols
	}
	return hj.Hijack()
}

func (r *statusRecorder) Flush() {
	if f, ok := r.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

func (r *statusRecorder) Unwrap() http.ResponseWriter { return r.ResponseWriter }

// requestLogger logs API calls without query strings (LiveKit puts the access
// token into the query) and without any personal data.
func requestLogger(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		rec := &statusRecorder{ResponseWriter: w}
		next.ServeHTTP(rec, r)
		if !strings.HasPrefix(r.URL.Path, "/api/") && rec.status < 400 {
			return
		}
		slog.Info("http", "method", r.Method, "path", r.URL.Path, "status", rec.status,
			"dur_ms", time.Since(start).Milliseconds())
	})
}

// isLocalWebhook reports a webhook delivery from the LiveKit server on this
// host; those are not counted against the per-IP API limit (a busy room
// produces bursts of events). Anything else still is.
func (s *Server) isLocalWebhook(r *http.Request) bool {
	if r.URL.Path != WebhookPath {
		return false
	}
	ip := net.ParseIP(s.clientIP(r))
	return ip != nil && ip.IsLoopback()
}
