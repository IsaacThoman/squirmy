package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/IsaacThoman/squirmy/apps/relay/internal/server"
)

func runServe(args []string) error {
	fs := flag.NewFlagSet("serve", flag.ContinueOnError)

	cfg := server.Config{
		BaseDomain:          envString("RELAY_BASE_DOMAIN", ""),
		PublicScheme:        envString("RELAY_PUBLIC_SCHEME", "https"),
		ListenAddr:          envString("RELAY_LISTEN_ADDR", ""),
		TLSCertFile:         envString("RELAY_TLS_CERT", ""),
		TLSKeyFile:          envString("RELAY_TLS_KEY", ""),
		BehindProxy:         envBool("RELAY_BEHIND_PROXY", false),
		ClientIPHeader:      envString("RELAY_CLIENT_IP_HEADER", ""),
		RegistrationMode:    server.RegistrationMode(envString("RELAY_REGISTRATION_MODE", string(server.RegistrationModeToken))),
		RegistrationToken:   envString("RELAY_REGISTRATION_TOKEN", ""),
		AllowlistKeys:       splitCSV(envString("RELAY_ALLOWLIST_KEYS", "")),
		DataDir:             envString("RELAY_DATA_DIR", "./relay-data"),
		AdminToken:          envString("RELAY_ADMIN_TOKEN", ""),
		MaxStreamsPerTunnel: envInt("RELAY_MAX_STREAMS_PER_TUNNEL", 64),
		MaxBytesPerSecond:   envInt64("RELAY_MAX_BYTES_PER_SECOND", 0),
		RegisterRatePerHour: envInt("RELAY_REGISTER_RATE_PER_HOUR", 10),
		IdleTTLDays:         envInt("RELAY_IDLE_TTL_DAYS", 0),
		MaxTunnels:          envInt("RELAY_MAX_TUNNELS", 0),
	}

	var allowlistCSV string
	var regMode string
	fs.StringVar(&cfg.BaseDomain, "base-domain", cfg.BaseDomain, "Relay base domain (env: RELAY_BASE_DOMAIN)")
	fs.StringVar(&cfg.PublicScheme, "public-scheme", cfg.PublicScheme, "Public URL scheme: https or http (env: RELAY_PUBLIC_SCHEME)")
	fs.StringVar(&cfg.ListenAddr, "listen", cfg.ListenAddr, "Listen address (env: RELAY_LISTEN_ADDR)")
	fs.StringVar(&cfg.TLSCertFile, "tls-cert", cfg.TLSCertFile, "Path to wildcard TLS certificate (env: RELAY_TLS_CERT)")
	fs.StringVar(&cfg.TLSKeyFile, "tls-key", cfg.TLSKeyFile, "Path to wildcard TLS private key (env: RELAY_TLS_KEY)")
	fs.BoolVar(&cfg.BehindProxy, "behind-proxy", cfg.BehindProxy, "Trust proxy client IP headers (env: RELAY_BEHIND_PROXY)")
	fs.StringVar(&cfg.ClientIPHeader, "client-ip-header", cfg.ClientIPHeader, "Trusted client IP header when behind proxy (env: RELAY_CLIENT_IP_HEADER)")
	fs.StringVar(&regMode, "registration-mode", string(cfg.RegistrationMode), "Registration mode: token, open, or allowlist (env: RELAY_REGISTRATION_MODE)")
	fs.StringVar(&cfg.RegistrationToken, "registration-token", cfg.RegistrationToken, "Registration token for token mode (env: RELAY_REGISTRATION_TOKEN)")
	fs.StringVar(&allowlistCSV, "allowlist-keys", envString("RELAY_ALLOWLIST_KEYS", ""), "Comma-separated base64 Ed25519 public keys (env: RELAY_ALLOWLIST_KEYS)")
	fs.StringVar(&cfg.DataDir, "data-dir", cfg.DataDir, "Directory for persistent relay registry (env: RELAY_DATA_DIR)")
	fs.StringVar(&cfg.AdminToken, "admin-token", cfg.AdminToken, "Bearer token enabling /v1/admin/* endpoints (env: RELAY_ADMIN_TOKEN)")
	fs.IntVar(&cfg.MaxStreamsPerTunnel, "max-streams-per-tunnel", cfg.MaxStreamsPerTunnel, "Max concurrent streams per tunnel (env: RELAY_MAX_STREAMS_PER_TUNNEL)")
	fs.Int64Var(&cfg.MaxBytesPerSecond, "max-bytes-per-second", cfg.MaxBytesPerSecond, "Per-tunnel bandwidth cap in bytes/sec, 0=unlimited (env: RELAY_MAX_BYTES_PER_SECOND)")
	fs.IntVar(&cfg.RegisterRatePerHour, "register-rate-per-hour", cfg.RegisterRatePerHour, "Per-IP registration rate limit per hour (env: RELAY_REGISTER_RATE_PER_HOUR)")
	fs.IntVar(&cfg.IdleTTLDays, "idle-ttl-days", cfg.IdleTTLDays, "Reclaim idle slugs after N days in open mode (env: RELAY_IDLE_TTL_DAYS)")
	fs.IntVar(&cfg.MaxTunnels, "max-tunnels", cfg.MaxTunnels, "Global maximum registered tunnels, 0=unlimited (env: RELAY_MAX_TUNNELS)")

	if err := fs.Parse(args); err != nil {
		return err
	}
	cfg.RegistrationMode = server.RegistrationMode(regMode)
	cfg.AllowlistKeys = splitCSV(allowlistCSV)

	logger := slog.New(slog.NewTextHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelInfo}))
	cfg.Logger = logger

	srv, err := server.New(cfg)
	if err != nil {
		return err
	}
	defer func() {
		if err := srv.Close(); err != nil {
			logger.Error("relay store close failed", "error", err)
		}
	}()

	// Re-validate to pick up normalized defaults (e.g. ListenAddr).
	_ = cfg.Validate()

	httpServer := &http.Server{
		Addr:              cfg.ListenAddr,
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 30 * time.Second,
		IdleTimeout:       120 * time.Second,
	}

	errCh := make(chan error, 1)
	go func() {
		logger.Info("squirmy relay listening",
			"addr", cfg.ListenAddr,
			"baseDomain", cfg.BaseDomain,
			"publicScheme", cfg.PublicScheme,
			"registrationMode", cfg.RegistrationMode,
			"tls", cfg.TLSCertFile != "",
			"adminEnabled", cfg.AdminToken != "",
		)
		var serveErr error
		if cfg.TLSCertFile != "" && cfg.TLSKeyFile != "" {
			serveErr = httpServer.ListenAndServeTLS(cfg.TLSCertFile, cfg.TLSKeyFile)
		} else {
			serveErr = httpServer.ListenAndServe()
		}
		if serveErr != nil && !errors.Is(serveErr, http.ErrServerClosed) {
			errCh <- serveErr
			return
		}
		errCh <- nil
	}()

	sigCtx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	select {
	case err := <-errCh:
		return err
	case <-sigCtx.Done():
		logger.Info("shutting down relay server")
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		if err := httpServer.Shutdown(shutdownCtx); err != nil {
			return fmt.Errorf("http server shutdown: %w", err)
		}
		return <-errCh
	}
}

func envString(key, fallback string) string {
	if v, ok := os.LookupEnv(key); ok {
		return strings.TrimSpace(v)
	}
	return fallback
}

func envBool(key string, fallback bool) bool {
	v, ok := os.LookupEnv(key)
	if !ok || strings.TrimSpace(v) == "" {
		return fallback
	}
	parsed, err := strconv.ParseBool(strings.TrimSpace(v))
	if err != nil {
		return fallback
	}
	return parsed
}

func envInt(key string, fallback int) int {
	v, ok := os.LookupEnv(key)
	if !ok || strings.TrimSpace(v) == "" {
		return fallback
	}
	parsed, err := strconv.Atoi(strings.TrimSpace(v))
	if err != nil {
		return fallback
	}
	return parsed
}

func envInt64(key string, fallback int64) int64 {
	v, ok := os.LookupEnv(key)
	if !ok || strings.TrimSpace(v) == "" {
		return fallback
	}
	parsed, err := strconv.ParseInt(strings.TrimSpace(v), 10, 64)
	if err != nil {
		return fallback
	}
	return parsed
}

func splitCSV(v string) []string {
	if strings.TrimSpace(v) == "" {
		return nil
	}
	parts := strings.Split(v, ",")
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		if trimmed := strings.TrimSpace(p); trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}
