// Package config loads and validates all runtime configuration from the
// environment. There is deliberately no .env parser: in production systemd
// provides the variables via EnvironmentFile=, in development `make dev`
// exports them from .env.local.
package config

import (
	"errors"
	"fmt"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
)

type Config struct {
	// Env is "production" or "development".
	Env string

	// Domain enables automatic HTTPS (Let's Encrypt via ACME) when set.
	// The server then listens on :443 (TLS) and :80 (ACME + redirect).
	Domain       string
	ACMEEmail    string
	TLSCacheDir  string
	HTTPAddr     string // used when Domain is empty (development / behind a proxy)
	TrustProxy   bool   // honour X-Forwarded-For (only behind a trusted reverse proxy)
	PublicOrigin string // e.g. https://voxely.example.com – used for Origin/CSRF checks

	DatabaseURL string

	LiveKitAPIKey      string
	LiveKitAPISecret   string
	LiveKitInternalURL string // where the LiveKit server listens locally, e.g. http://127.0.0.1:7880
	LiveKitPublicURL   string // what browsers connect to; empty = same origin (proxied via /rtc)

	InviteCodes []string

	// User invite codes (users the admin allowed with `voxely-admin invites allow`).
	InviteTTL     time.Duration // validity of a code
	InviteMaxOpen int           // unused codes a user may hold at once

	SessionTTL time.Duration

	// WebDir serves the frontend from disk instead of the embedded copy
	// (development only, enables live reload of esbuild output).
	WebDir string
}

func (c *Config) IsProduction() bool { return c.Env == "production" }

// AllowedOrigins lists the browser origins accepted for state-changing API
// calls and WebSockets. In production that is exactly PublicOrigin. In
// development the localhost/127.0.0.1 twin is accepted as well, which gives
// a second, independent cookie jar for testing with two users in one browser.
func (c *Config) AllowedOrigins() []string {
	out := []string{c.PublicOrigin}
	if c.IsProduction() {
		return out
	}
	switch {
	case strings.HasPrefix(c.PublicOrigin, "http://localhost:"):
		out = append(out, strings.Replace(c.PublicOrigin, "localhost", "127.0.0.1", 1))
	case strings.HasPrefix(c.PublicOrigin, "http://127.0.0.1:"):
		out = append(out, strings.Replace(c.PublicOrigin, "127.0.0.1", "localhost", 1))
	}
	return out
}

func getenv(key, def string) string {
	if v, ok := os.LookupEnv(key); ok && strings.TrimSpace(v) != "" {
		return strings.TrimSpace(v)
	}
	return def
}

var insecureSecrets = map[string]bool{
	"secret": true, "devkey": true, "devsecret": true, "changeme": true,
	"super-secret-jwt-key-change-me-in-production": true,
}

// Load reads the configuration. If dbOnly is true only the database settings
// are required (used by the admin CLI and migrations).
func Load(dbOnly bool) (*Config, error) {
	c := &Config{
		Env:                getenv("VOXELY_ENV", "production"),
		Domain:             getenv("VOXELY_DOMAIN", ""),
		ACMEEmail:          getenv("VOXELY_ACME_EMAIL", ""),
		TLSCacheDir:        getenv("VOXELY_TLS_CACHE_DIR", "/var/lib/voxely/acme"),
		HTTPAddr:           getenv("VOXELY_HTTP_ADDR", "127.0.0.1:8080"),
		PublicOrigin:       getenv("VOXELY_PUBLIC_ORIGIN", ""),
		DatabaseURL:        getenv("DATABASE_URL", ""),
		LiveKitAPIKey:      getenv("LIVEKIT_API_KEY", ""),
		LiveKitAPISecret:   getenv("LIVEKIT_API_SECRET", ""),
		LiveKitInternalURL: getenv("LIVEKIT_INTERNAL_URL", "http://127.0.0.1:7880"),
		LiveKitPublicURL:   getenv("LIVEKIT_PUBLIC_URL", ""),
		WebDir:             getenv("VOXELY_WEB_DIR", ""),
		SessionTTL:         14 * 24 * time.Hour,
		InviteTTL:          7 * 24 * time.Hour,
		InviteMaxOpen:      5,
	}

	var errs []error
	if c.Env != "production" && c.Env != "development" {
		errs = append(errs, fmt.Errorf("VOXELY_ENV must be 'production' or 'development'"))
	}
	if c.DatabaseURL == "" {
		errs = append(errs, errors.New("DATABASE_URL is required"))
	}
	if dbOnly {
		return c, errors.Join(errs...)
	}

	if v := getenv("VOXELY_TRUST_PROXY", "false"); v != "" {
		b, err := strconv.ParseBool(v)
		if err != nil {
			errs = append(errs, fmt.Errorf("VOXELY_TRUST_PROXY: %w", err))
		}
		c.TrustProxy = b
	}
	if v := getenv("VOXELY_SESSION_TTL", ""); v != "" {
		d, err := time.ParseDuration(v)
		if err != nil || d < time.Hour {
			errs = append(errs, fmt.Errorf("VOXELY_SESSION_TTL must be a duration >= 1h"))
		} else {
			c.SessionTTL = d
		}
	}

	if v := getenv("VOXELY_INVITE_TTL", ""); v != "" {
		d, err := time.ParseDuration(v)
		if err != nil || d < time.Hour || d > 90*24*time.Hour {
			errs = append(errs, fmt.Errorf("VOXELY_INVITE_TTL must be a duration between 1h and 2160h"))
		} else {
			c.InviteTTL = d
		}
	}
	if v := getenv("VOXELY_INVITE_MAX_OPEN", ""); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 || n > 100 {
			errs = append(errs, fmt.Errorf("VOXELY_INVITE_MAX_OPEN must be 1–100"))
		} else {
			c.InviteMaxOpen = n
		}
	}

	if c.LiveKitAPIKey == "" || insecureSecrets[c.LiveKitAPIKey] {
		errs = append(errs, errors.New("LIVEKIT_API_KEY is missing or insecure"))
	}
	if len(c.LiveKitAPISecret) < 32 || insecureSecrets[c.LiveKitAPISecret] {
		errs = append(errs, errors.New("LIVEKIT_API_SECRET must be at least 32 characters and not a default value"))
	}
	if _, err := url.Parse(c.LiveKitInternalURL); err != nil {
		errs = append(errs, fmt.Errorf("LIVEKIT_INTERNAL_URL: %w", err))
	}

	for _, code := range strings.Split(getenv("INVITE_CODES", ""), ",") {
		if code = strings.TrimSpace(code); code != "" {
			c.InviteCodes = append(c.InviteCodes, code)
		}
	}

	if c.PublicOrigin == "" {
		if c.Domain != "" {
			c.PublicOrigin = "https://" + c.Domain
		} else {
			c.PublicOrigin = "http://localhost:8080"
		}
	}
	u, err := url.Parse(c.PublicOrigin)
	if err != nil || u.Scheme == "" || u.Host == "" || u.Path != "" {
		errs = append(errs, errors.New("VOXELY_PUBLIC_ORIGIN must look like https://example.com (no path)"))
	}
	if c.IsProduction() && u != nil && u.Scheme != "https" {
		errs = append(errs, errors.New("VOXELY_PUBLIC_ORIGIN must use https in production"))
	}
	if c.IsProduction() && c.WebDir != "" {
		errs = append(errs, errors.New("VOXELY_WEB_DIR is only allowed in development"))
	}

	return c, errors.Join(errs...)
}
