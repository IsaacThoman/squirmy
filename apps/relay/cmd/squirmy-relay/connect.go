package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	relay "github.com/IsaacThoman/squirmy/packages/relay-go"
)

type persistedSlug struct {
	Slug      string `json:"slug"`
	RelayURL  string `json:"relayUrl"`
	PublicURL string `json:"publicUrl"`
	PublicKey string `json:"publicKey"`
}

func runConnect(args []string) error {
	fs := flag.NewFlagSet("connect", flag.ContinueOnError)

	relayURL := envString("RELAY_URL", "")
	targetURL := envString("RELAY_TARGET", "http://127.0.0.1:4747")
	stateDir := envString("RELAY_STATE_DIR", "./relay-state")
	preferredSlug := envString("RELAY_SLUG", "")
	token := envString("RELAY_TOKEN", "")

	fs.StringVar(&relayURL, "relay", relayURL, "Relay server URL, e.g. https://relay.example.com (env: RELAY_URL)")
	fs.StringVar(&targetURL, "target", targetURL, "Local Squirmy server URL (env: RELAY_TARGET)")
	fs.StringVar(&stateDir, "state", stateDir, "Directory for relay.key and slug.json (env: RELAY_STATE_DIR)")
	fs.StringVar(&preferredSlug, "slug", preferredSlug, "Preferred subdomain slug (env: RELAY_SLUG)")
	fs.StringVar(&token, "token", token, "Registration token if required by relay (env: RELAY_TOKEN)")

	if err := fs.Parse(args); err != nil {
		return err
	}

	relayURL = strings.TrimRight(strings.TrimSpace(relayURL), "/")
	if relayURL == "" {
		return errors.New("--relay or RELAY_URL is required")
	}

	logger := slog.New(slog.NewTextHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelInfo}))

	if err := os.MkdirAll(stateDir, 0o700); err != nil {
		return fmt.Errorf("create state directory: %w", err)
	}

	keyPath := filepath.Join(stateDir, "relay.key")
	id, err := relay.LoadOrCreateIdentity(keyPath)
	if err != nil {
		return fmt.Errorf("load relay identity: %w", err)
	}
	logger.Info("loaded relay identity", "fingerprint", id.Fingerprint(), "publicKey", id.PublicKeyBase64())

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	slugPath := filepath.Join(stateDir, "slug.json")
	saved, err := loadPersistedSlug(slugPath)
	if err != nil {
		return fmt.Errorf("read %s: %w", slugPath, err)
	}

	needRegister := saved == nil ||
		strings.TrimRight(saved.RelayURL, "/") != relayURL ||
		saved.PublicKey != id.PublicKeyBase64() ||
		(preferredSlug != "" && saved.Slug != preferredSlug)

	var activeSlug string
	if needRegister {
		regResp, err := registerWithRetry(ctx, logger, relayURL, id, relay.RegisterRequest{
			Slug:      preferredSlug,
			PublicKey: id.PublicKeyBase64(),
			Token:     token,
		})
		if err != nil {
			return err
		}
		activeSlug = regResp.Slug
		if err := savePersistedSlug(slugPath, persistedSlug{
			Slug:      regResp.Slug,
			RelayURL:  relayURL,
			PublicURL: regResp.PublicURL,
			PublicKey: id.PublicKeyBase64(),
		}); err != nil {
			return fmt.Errorf("persist slug state: %w", err)
		}
		logger.Info("registered relay address", "slug", regResp.Slug, "publicUrl", regResp.PublicURL)
	} else {
		activeSlug = saved.Slug
		logger.Info("using persisted relay address", "slug", saved.Slug, "publicUrl", saved.PublicURL)
	}

	client, err := relay.NewClient(relay.ClientConfig{
		RelayURL:  relayURL,
		Slug:      activeSlug,
		Identity:  id,
		TargetURL: targetURL,
		Logger:    logger,
		OnStatus: func(st relay.Status) {
			switch st.State {
			case relay.StateConnected:
				logger.Info("tunnel online", "publicUrl", st.PublicURL, "target", targetURL)
			case relay.StateError:
				logger.Warn("tunnel error", "error", st.LastError)
			case relay.StateDisconnected:
				logger.Info("tunnel disconnected")
			}
		},
	})
	if err != nil {
		return err
	}

	if err := client.Start(ctx); err != nil {
		return err
	}

	<-ctx.Done()
	logger.Info("shutting down relay client")
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	return client.Stop(shutdownCtx)
}

func registerWithRetry(ctx context.Context, logger *slog.Logger, relayURL string, id *relay.Identity, req relay.RegisterRequest) (*relay.RegisterResponse, error) {
	delay := time.Second
	for {
		resp, err := relay.Register(ctx, relayURL, id, req)
		if err == nil {
			return resp, nil
		}
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}

		// Do not retry permanent 4xx errors (except 429 rate limit).
		var apiErr *relay.APIError
		if errors.As(err, &apiErr) && apiErr.StatusCode >= 400 && apiErr.StatusCode < 500 && apiErr.StatusCode != 429 {
			return nil, err
		}

		logger.Warn("relay registration failed, retrying", "error", err, "retryIn", delay)
		timer := time.NewTimer(delay)
		select {
		case <-ctx.Done():
			timer.Stop()
			return nil, ctx.Err()
		case <-timer.C:
			delay *= 2
			if delay > 30*time.Second {
				delay = 30 * time.Second
			}
		}
	}
}

func loadPersistedSlug(path string) (*persistedSlug, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, nil
		}
		return nil, err
	}
	var out persistedSlug
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, err
	}
	if out.Slug == "" {
		return nil, nil
	}
	return &out, nil
}

func savePersistedSlug(path string, st persistedSlug) error {
	raw, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return err
	}
	dir := filepath.Dir(path)
	tmp, err := os.CreateTemp(dir, ".slug-*")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpPath)
		}
	}()

	if err := tmp.Chmod(0o600); err != nil {
		_ = tmp.Close()
		return err
	}
	if _, err := tmp.Write(raw); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpPath, path); err != nil {
		return err
	}
	cleanup = false
	return nil
}
