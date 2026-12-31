// Command voxely is the complete Voxely server: HTTP API, WebSocket hub,
// LiveKit signalling proxy, embedded frontend and admin CLI in one binary.
//
//	voxely serve            run the server (default)
//	voxely migrate          apply database migrations and exit
//	voxely admin …          internal administration (see `voxely admin`)
//	voxely healthcheck      exit 0 if the local server answers /healthz
//	voxely version
package main

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"golang.org/x/crypto/acme/autocert"

	"github.com/strkev/voxely/internal/admin"
	"github.com/strkev/voxely/internal/config"
	"github.com/strkev/voxely/internal/db"
	"github.com/strkev/voxely/internal/livekit"
	"github.com/strkev/voxely/internal/metrics"
	"github.com/strkev/voxely/internal/push"
	"github.com/strkev/voxely/internal/realtime"
	"github.com/strkev/voxely/internal/server"
	"github.com/strkev/voxely/internal/store"
	"github.com/strkev/voxely/internal/update"
	"github.com/strkev/voxely/web"
)

// version is set at build time: -ldflags "-X main.version=v1.2.3"
var version = "dev"

func main() {
	cmd := "serve"
	args := os.Args[1:]
	if len(args) > 0 {
		cmd, args = args[0], args[1:]
	}

	level := slog.LevelInfo
	if os.Getenv("VOXELY_DEBUG") == "1" {
		level = slog.LevelDebug
	}
	slog.SetDefault(slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: level})))

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	var err error
	switch cmd {
	case "serve":
		err = serve(ctx)
	case "migrate":
		err = migrate(ctx)
	case "admin":
		err = runAdmin(ctx, args)
	case "healthcheck":
		err = healthcheck(args)
	case "version", "--version", "-v":
		fmt.Println(version)
	default:
		fmt.Fprintf(os.Stderr, "unknown command %q (serve, migrate, admin, healthcheck, version)\n", cmd)
		os.Exit(2)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "error:", err)
		os.Exit(1)
	}
}

func openStore(ctx context.Context, dbOnly bool) (*config.Config, *store.Store, func(), error) {
	cfg, err := config.Load(dbOnly)
	if err != nil {
		return nil, nil, nil, fmt.Errorf("configuration:\n%w", err)
	}
	pool, err := db.Open(ctx, cfg.DatabaseURL)
	if err != nil {
		return nil, nil, nil, err
	}
	if err := db.Migrate(ctx, pool); err != nil {
		pool.Close()
		return nil, nil, nil, err
	}
	return cfg, store.New(pool), pool.Close, nil
}

func migrate(ctx context.Context) error {
	_, _, closeFn, err := openStore(ctx, true)
	if err != nil {
		return err
	}
	closeFn()
	fmt.Println("migrations applied")
	return nil
}

func runAdmin(ctx context.Context, args []string) error {
	cfg, st, closeFn, err := openStore(ctx, true)
	if err != nil {
		return err
	}
	defer closeFn()
	return admin.Run(ctx, st, cfg.PublicOrigin, args, os.Stdout)
}

func healthcheck(args []string) error {
	addr := "http://127.0.0.1:8080/healthz"
	if len(args) > 0 {
		addr = args[0]
	}
	client := &http.Client{Timeout: 5 * time.Second}
	resp, err := client.Get(addr)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("unhealthy: %s", resp.Status)
	}
	return nil
}

func serve(ctx context.Context) error {
	cfg, st, closeFn, err := openStore(ctx, false)
	if err != nil {
		return err
	}
	defer closeFn()

	var webFS http.FileSystem
	if cfg.WebDir != "" {
		webFS = http.Dir(cfg.WebDir)
		slog.Warn("serving frontend from disk (development)", "dir", cfg.WebDir)
	} else {
		webFS, err = server.SubFS(web.Dist, "dist")
		if err != nil {
			return err
		}
	}

	var originHosts []string
	for _, o := range cfg.AllowedOrigins() {
		if u, err := url.Parse(o); err == nil {
			originHosts = append(originHosts, u.Host)
		}
	}
	hub := realtime.NewHub(st, originHosts)
	// With LiveKit webhooks enabled, media sessions without room membership
	// are ended (see internal/realtime/media.go).
	hub.SetMediaControl(livekit.RoomService{BaseURL: cfg.LiveKitInternalURL, APIKey: cfg.LiveKitAPIKey, APISecret: cfg.LiveKitAPISecret})
	go hub.RunJanitor(ctx)
	go hub.RunReminders(ctx)
	go hub.RunExpiry(ctx)

	srv := server.New(cfg, st, hub, webFS)
	// Web Push: the VAPID key is created on first start and kept in the database.
	subject := cfg.PublicOrigin
	if !strings.HasPrefix(subject, "https://") {
		subject = "mailto:voxely@localhost"
	}
	if p, err := push.New(ctx, st, subject); err != nil {
		slog.Error("web push disabled", "err", err)
	} else {
		srv.SetPush(p)
	}
	collector := metrics.New(hub, st, version, cfg.LiveKitInternalURL)
	go collector.Run(ctx)
	srv.SetMetrics(collector)
	// Update check against GitHub; the root helper installs (see internal/update).
	updateDir := os.Getenv("VOXELY_UPDATE_DIR")
	if updateDir == "" {
		updateDir = "/var/lib/voxely/update"
	}
	repo := os.Getenv("VOXELY_UPDATE_REPO")
	if repo == "" {
		repo = "strkev/voxely"
	}
	updater := update.New(repo, version, updateDir)
	go updater.Run(ctx)
	srv.SetUpdater(updater)
	handler := srv.Handler()

	base := func(addr string, h http.Handler) *http.Server {
		return &http.Server{
			Addr:              addr,
			Handler:           h,
			ReadHeaderTimeout: 10 * time.Second,
			ReadTimeout:       30 * time.Second,
			IdleTimeout:       120 * time.Second,
			MaxHeaderBytes:    32 << 10,
			BaseContext:       func(net.Listener) context.Context { return ctx },
		}
	}

	var servers []*http.Server
	errCh := make(chan error, 3)

	if cfg.Domain != "" {
		// Automatic HTTPS via Let's Encrypt (TLS-ALPN-01 on :443, HTTP-01 on :80).
		m := &autocert.Manager{
			Prompt:     autocert.AcceptTOS,
			HostPolicy: autocert.HostWhitelist(cfg.Domain),
			Cache:      autocert.DirCache(cfg.TLSCacheDir),
			Email:      cfg.ACMEEmail,
		}
		httpsSrv := base(":443", handler)
		httpsSrv.TLSConfig = m.TLSConfig()
		httpsSrv.TLSConfig.MinVersion = tls.VersionTLS12
		redirect := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, "https://"+cfg.Domain+r.URL.RequestURI(), http.StatusMovedPermanently)
		})
		httpSrv := base(":80", m.HTTPHandler(redirect))
		// Local, plain-HTTP listener for `voxely healthcheck` on the server itself.
		localSrv := base("127.0.0.1:8080", srv.HealthHandler())
		servers = append(servers, httpsSrv, httpSrv, localSrv)
		go func() { errCh <- httpsSrv.ListenAndServeTLS("", "") }()
		go func() { errCh <- httpSrv.ListenAndServe() }()
		go func() { errCh <- localSrv.ListenAndServe() }()
		slog.Info("voxely listening", "version", version, "domain", cfg.Domain, "https", ":443")
	} else {
		s := base(cfg.HTTPAddr, handler)
		servers = append(servers, s)
		go func() { errCh <- s.ListenAndServe() }()
		slog.Info("voxely listening", "version", version, "addr", "http://"+cfg.HTTPAddr,
			"origin", cfg.PublicOrigin, "env", cfg.Env)
		if cfg.IsProduction() && !strings.HasPrefix(cfg.HTTPAddr, "127.0.0.1") {
			slog.Warn("plain HTTP listener in production – make sure a TLS proxy is in front")
		}
	}

	select {
	case <-ctx.Done():
	case err := <-errCh:
		if !errors.Is(err, http.ErrServerClosed) {
			return err
		}
	}
	slog.Info("shutting down")
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	for _, s := range servers {
		_ = s.Shutdown(shutdownCtx)
	}
	return nil
}
