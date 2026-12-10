package relay

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func TestIdentityLifecycle(t *testing.T) {
	dir := t.TempDir()
	keyPath := filepath.Join(dir, "nested", "relay.key")

	id1, err := LoadOrCreateIdentity(keyPath)
	if err != nil {
		t.Fatalf("LoadOrCreateIdentity create: %v", err)
	}
	if id1.PublicKeyBase64() == "" {
		t.Fatal("expected non-empty PublicKeyBase64")
	}
	if !strings.HasPrefix(id1.Fingerprint(), "SHA256:") {
		t.Fatalf("unexpected fingerprint: %q", id1.Fingerprint())
	}

	if runtime.GOOS != "windows" {
		info, err := os.Stat(keyPath)
		if err != nil {
			t.Fatalf("stat key file: %v", err)
		}
		if perm := info.Mode().Perm(); perm != 0o600 {
			t.Fatalf("expected 0600 perms, got %o", perm)
		}
	}

	// Reloading returns the exact same key pair.
	id2, err := LoadOrCreateIdentity(keyPath)
	if err != nil {
		t.Fatalf("LoadOrCreateIdentity reload: %v", err)
	}
	if id1.PublicKeyBase64() != id2.PublicKeyBase64() {
		t.Fatal("reloaded identity did not match original")
	}
	if id1.Fingerprint() != id2.Fingerprint() {
		t.Fatal("reloaded fingerprint did not match original")
	}

	// Sign and verify auth challenge.
	sig, err := id1.SignAuth("my-music", "nonce123", 1700000000)
	if err != nil {
		t.Fatalf("SignAuth: %v", err)
	}
	pub, err := ParsePublicKeyBase64(id1.PublicKeyBase64())
	if err != nil {
		t.Fatalf("ParsePublicKeyBase64: %v", err)
	}
	if err := VerifyAuth(pub, "my-music", "nonce123", 1700000000, sig); err != nil {
		t.Fatalf("VerifyAuth valid: %v", err)
	}
	if err := VerifyAuth(pub, "other-slug", "nonce123", 1700000000, sig); err == nil {
		t.Fatal("VerifyAuth should fail on mismatched slug")
	}
	if err := VerifyAuth(pub, "my-music", "wrong-nonce", 1700000000, sig); err == nil {
		t.Fatal("VerifyAuth should fail on mismatched nonce")
	}
	if err := VerifyAuth(pub, "my-music", "nonce123", 1700000001, sig); err == nil {
		t.Fatal("VerifyAuth should fail on mismatched timestamp")
	}

	// Rotating replaces the key pair on disk.
	id3, err := RotateIdentity(keyPath)
	if err != nil {
		t.Fatalf("RotateIdentity: %v", err)
	}
	if id3.PublicKeyBase64() == id1.PublicKeyBase64() {
		t.Fatal("rotated identity should differ from previous identity")
	}
	id4, err := LoadOrCreateIdentity(keyPath)
	if err != nil {
		t.Fatalf("LoadOrCreateIdentity after rotate: %v", err)
	}
	if id4.PublicKeyBase64() != id3.PublicKeyBase64() {
		t.Fatal("rotated key was not persisted")
	}
}

func TestValidateAndGenerateSlug(t *testing.T) {
	valid := []string{
		"abc",
		"my-squirmy-123",
		"0123456789abcdef0123456789abcdef0123456789", // 42 chars
		"a-b",
	}
	for _, s := range valid {
		if err := ValidateSlug(s); err != nil {
			t.Errorf("ValidateSlug(%q) unexpected error: %v", s, err)
		}
	}

	invalid := []string{
		"",
		"ab",
		strings.Repeat("a", 43),
		"-leading",
		"trailing-",
		"UpperCase",
		"has_underscore",
		"has.dot",
		"has space",
	}
	for _, s := range invalid {
		err := ValidateSlug(s)
		if !errors.Is(err, ErrInvalidSlug) {
			t.Errorf("ValidateSlug(%q) = %v, want ErrInvalidSlug", s, err)
		}
	}

	reserved := []string{
		"www", "api", "relay", "admin", "status", "health",
		"docs", "mail", "ftp", "ns1", "ns2", "static", "cdn",
	}
	for _, s := range reserved {
		err := ValidateSlug(s)
		if !errors.Is(err, ErrReservedSlug) {
			t.Errorf("ValidateSlug(%q) = %v, want ErrReservedSlug", s, err)
		}
	}

	seen := make(map[string]struct{})
	for i := 0; i < 100; i++ {
		slug := GenerateSlug()
		if err := ValidateSlug(slug); err != nil {
			t.Fatalf("GenerateSlug() produced invalid slug %q: %v", slug, err)
		}
		seen[slug] = struct{}{}
	}
	if len(seen) < 95 {
		t.Fatalf("GenerateSlug() entropy too low: only %d unique in 100", len(seen))
	}
}

func TestRegisterClient(t *testing.T) {
	dir := t.TempDir()
	id, err := LoadOrCreateIdentity(filepath.Join(dir, "key"))
	if err != nil {
		t.Fatalf("LoadOrCreateIdentity: %v", err)
	}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/v1/register" {
			http.NotFound(w, r)
			return
		}
		var req RegisterRequest
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			http.Error(w, "bad json", http.StatusBadRequest)
			return
		}
		if req.Token != "secret-token" {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"error":{"code":"invalid_token","message":"Invalid token"}}`))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(RegisterResponse{
			Slug:       req.Slug,
			PublicURL:  "https://" + req.Slug + ".relay.example.com",
			BaseDomain: "relay.example.com",
		})
	}))
	defer srv.Close()

	// Success case (auto-populates PublicKey from id).
	resp, err := Register(context.Background(), srv.URL, id, RegisterRequest{
		Slug:  "home-music",
		Token: "secret-token",
	})
	if err != nil {
		t.Fatalf("Register success: %v", err)
	}
	if resp.Slug != "home-music" || resp.PublicURL != "https://home-music.relay.example.com" || resp.BaseDomain != "relay.example.com" {
		t.Fatalf("unexpected RegisterResponse: %+v", resp)
	}

	// API error decoding case.
	_, err = Register(context.Background(), srv.URL, id, RegisterRequest{
		Slug:  "home-music",
		Token: "wrong",
	})
	var apiErr *APIError
	if !errors.As(err, &apiErr) {
		t.Fatalf("expected *APIError, got %T: %v", err, err)
	}
	if apiErr.StatusCode != http.StatusUnauthorized || apiErr.Code != "invalid_token" {
		t.Fatalf("unexpected APIError: %+v", apiErr)
	}
}

func TestClientValidationAndStopWhenIdle(t *testing.T) {
	dir := t.TempDir()
	id, err := LoadOrCreateIdentity(filepath.Join(dir, "key"))
	if err != nil {
		t.Fatalf("LoadOrCreateIdentity: %v", err)
	}

	if _, err := NewClient(ClientConfig{
		RelayURL:  "http://127.0.0.1:8080",
		Slug:      "admin", // reserved
		Identity:  id,
		TargetURL: "http://127.0.0.1:4747",
	}); !errors.Is(err, ErrReservedSlug) {
		t.Fatalf("expected ErrReservedSlug, got %v", err)
	}

	c, err := NewClient(ClientConfig{
		RelayURL:  "http://127.0.0.1:1", // unreachable
		Slug:      "my-home",
		Identity:  id,
		TargetURL: "http://127.0.0.1:4747",
	})
	if err != nil {
		t.Fatalf("NewClient: %v", err)
	}
	if st := c.Status(); st.State != StateDisconnected {
		t.Fatalf("expected initial disconnected state, got %s", st.State)
	}

	// Stopping before starting is a safe no-op.
	if err := c.Stop(context.Background()); err != nil {
		t.Fatalf("Stop idle: %v", err)
	}

	// Starting against unreachable server and stopping cleanly.
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	if err := c.Start(ctx); err != nil {
		t.Fatalf("Start: %v", err)
	}

	stopCtx, stopCancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer stopCancel()
	if err := c.Stop(stopCtx); err != nil {
		t.Fatalf("Stop: %v", err)
	}
	if st := c.Status(); st.State != StateDisconnected {
		t.Fatalf("expected disconnected after stop, got %s", st.State)
	}
}
