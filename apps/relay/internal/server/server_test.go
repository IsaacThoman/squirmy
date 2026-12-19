package server_test

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/IsaacThoman/squirmy/apps/relay/internal/server"
	relay "github.com/IsaacThoman/squirmy/packages/relay-go"
	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
)

func quietLogger() *slog.Logger {
	return slog.New(slog.NewTextHandler(io.Discard, nil))
}

func newTestIdentity(t *testing.T, name string) *relay.Identity {
	t.Helper()
	id, err := relay.LoadOrCreateIdentity(filepath.Join(t.TempDir(), name+".key"))
	if err != nil {
		t.Fatalf("LoadOrCreateIdentity: %v", err)
	}
	return id
}

func startTestRelay(t *testing.T, cfg server.Config) (*server.Server, *httptest.Server) {
	t.Helper()
	if cfg.BaseDomain == "" {
		cfg.BaseDomain = "relay.test"
	}
	if cfg.PublicScheme == "" {
		cfg.PublicScheme = "https"
	}
	if cfg.DataDir == "" {
		cfg.DataDir = t.TempDir()
	}
	if cfg.Logger == nil {
		cfg.Logger = quietLogger()
	}

	srv, err := server.New(cfg)
	if err != nil {
		t.Fatalf("server.New: %v", err)
	}
	ts := httptest.NewServer(srv.Handler())
	t.Cleanup(func() {
		ts.Close()
		_ = srv.Close()
	})
	return srv, ts
}

func waitForConnected(t *testing.T, c *relay.Client, timeout time.Duration) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if st := c.Status(); st.State == relay.StateConnected {
			return
		}
		time.Sleep(15 * time.Millisecond)
	}
	t.Fatalf("client did not connect within %v (status=%+v)", timeout, c.Status())
}

func doHostRequest(t *testing.T, relayURL, host, method, path string, body io.Reader, headers map[string]string) *http.Response {
	t.Helper()
	req, err := http.NewRequest(method, relayURL+path, body)
	if err != nil {
		t.Fatalf("NewRequest: %v", err)
	}
	req.Host = host
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("http.Do(%s %s): %v", method, path, err)
	}
	return resp
}

func TestRegistrationModesAndValidation(t *testing.T) {
	t.Run("token mode", func(t *testing.T) {
		_, ts := startTestRelay(t, server.Config{
			RegistrationMode:    server.RegistrationModeToken,
			RegistrationToken:   "top-secret",
			RegisterRatePerHour: 100,
		})

		id1 := newTestIdentity(t, "id1")
		id2 := newTestIdentity(t, "id2")

		// Missing/wrong token fails with 401.
		_, err := relay.Register(context.Background(), ts.URL, id1, relay.RegisterRequest{
			Slug:  "home-one",
			Token: "wrong",
		})
		var apiErr *relay.APIError
		if !errors.As(err, &apiErr) || apiErr.StatusCode != http.StatusUnauthorized {
			t.Fatalf("expected 401 invalid_token, got %v", err)
		}

		// Valid token succeeds.
		resp, err := relay.Register(context.Background(), ts.URL, id1, relay.RegisterRequest{
			Slug:  "home-one",
			Token: "top-secret",
		})
		if err != nil {
			t.Fatalf("Register valid: %v", err)
		}
		if resp.Slug != "home-one" || resp.PublicURL != "https://home-one.relay.test" || resp.BaseDomain != "relay.test" {
			t.Fatalf("unexpected register response: %+v", resp)
		}

		// Idempotent re-register by same key succeeds.
		resp2, err := relay.Register(context.Background(), ts.URL, id1, relay.RegisterRequest{
			Slug:  "home-one",
			Token: "top-secret",
		})
		if err != nil {
			t.Fatalf("idempotent re-register failed: %v", err)
		}
		if resp2.Slug != "home-one" {
			t.Fatalf("unexpected idempotent slug: %+v", resp2)
		}

		// Duplicate slug by different key returns 409 Conflict.
		_, err = relay.Register(context.Background(), ts.URL, id2, relay.RegisterRequest{
			Slug:  "home-one",
			Token: "top-secret",
		})
		if !errors.As(err, &apiErr) || apiErr.StatusCode != http.StatusConflict || apiErr.Code != "slug_taken" {
			t.Fatalf("expected 409 slug_taken, got %v", err)
		}

		// Reserved & invalid slugs rejected server-side too (raw HTTP request).
		for _, bad := range []string{"admin", "api", "www", "-bad", "UPPER", "ab"} {
			payload, _ := json.Marshal(relay.RegisterRequest{
				Slug:      bad,
				PublicKey: id2.PublicKeyBase64(),
				Token:     "top-secret",
			})
			r := doHostRequest(t, ts.URL, "relay.test", http.MethodPost, "/v1/register", bytes.NewReader(payload), map[string]string{
				"Content-Type": "application/json",
			})
			_ = r.Body.Close()
			if r.StatusCode != http.StatusBadRequest {
				t.Fatalf("slug %q: expected 400, got %d", bad, r.StatusCode)
			}
		}
	})

	t.Run("open mode with auto slug, rate limit, and max tunnels", func(t *testing.T) {
		_, ts := startTestRelay(t, server.Config{
			RegistrationMode:    server.RegistrationModeOpen,
			RegisterRatePerHour: 3,
			MaxTunnels:          2,
		})

		id1 := newTestIdentity(t, "o1")
		id2 := newTestIdentity(t, "o2")
		id3 := newTestIdentity(t, "o3")
		id4 := newTestIdentity(t, "o4")

		resp1, err := relay.Register(context.Background(), ts.URL, id1, relay.RegisterRequest{})
		if err != nil {
			t.Fatalf("auto-slug register 1: %v", err)
		}
		if err := relay.ValidateSlug(resp1.Slug); err != nil {
			t.Fatalf("auto-generated slug invalid %q: %v", resp1.Slug, err)
		}

		if _, err := relay.Register(context.Background(), ts.URL, id2, relay.RegisterRequest{Slug: "second-home"}); err != nil {
			t.Fatalf("register 2: %v", err)
		}

		// 3rd registration hits MaxTunnels (2) -> 503 relay_full.
		_, err = relay.Register(context.Background(), ts.URL, id3, relay.RegisterRequest{Slug: "third-home"})
		var apiErr *relay.APIError
		if !errors.As(err, &apiErr) || apiErr.StatusCode != http.StatusServiceUnavailable || apiErr.Code != "relay_full" {
			t.Fatalf("expected 503 relay_full, got %v", err)
		}

		// 4th registration hits per-IP rate limit (3/hr) -> 429 rate_limited.
		_, err = relay.Register(context.Background(), ts.URL, id4, relay.RegisterRequest{Slug: "fourth-home"})
		if !errors.As(err, &apiErr) || apiErr.StatusCode != http.StatusTooManyRequests || apiErr.Code != "rate_limited" {
			t.Fatalf("expected 429 rate_limited, got %v", err)
		}
	})

	t.Run("allowlist mode", func(t *testing.T) {
		allowed := newTestIdentity(t, "allowed")
		denied := newTestIdentity(t, "denied")

		_, ts := startTestRelay(t, server.Config{
			RegistrationMode:    server.RegistrationModeAllowlist,
			AllowlistKeys:       []string{allowed.PublicKeyBase64()},
			RegisterRatePerHour: 100,
		})

		if _, err := relay.Register(context.Background(), ts.URL, allowed, relay.RegisterRequest{Slug: "allowed-box"}); err != nil {
			t.Fatalf("allowlisted key should succeed: %v", err)
		}

		_, err := relay.Register(context.Background(), ts.URL, denied, relay.RegisterRequest{Slug: "denied-box"})
		var apiErr *relay.APIError
		if !errors.As(err, &apiErr) || apiErr.StatusCode != http.StatusForbidden || apiErr.Code != "key_not_allowed" {
			t.Fatalf("expected 403 key_not_allowed, got %v", err)
		}
	})
}

func TestEndToEndTunnelFeatures(t *testing.T) {
	// Prepare a deterministic 128 KiB audio-like payload for Range tests.
	rangePayload := bytes.Repeat([]byte("0123456789abcdef"), 8192)
	streamRelease := make(chan struct{})
	firstChunkSent := make(chan struct{})

	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/echo":
			body, _ := io.ReadAll(r.Body)
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"method":        r.Method,
				"host":          r.Host,
				"query":         r.URL.RawQuery,
				"xff":           r.Header.Get("X-Forwarded-For"),
				"xForwardedHost": r.Header.Get("X-Forwarded-Host"),
				"xProto":        r.Header.Get("X-Forwarded-Proto"),
				"body":          string(body),
			})

		case "/api/v1/stream/audio":
			http.ServeContent(w, r, "track.flac", time.Unix(1700000000, 0), bytes.NewReader(rangePayload))

		case "/api/v1/live-transcode":
			flusher, ok := w.(http.Flusher)
			if !ok {
				http.Error(w, "no flusher", http.StatusInternalServerError)
				return
			}
			w.Header().Set("Content-Type", "application/octet-stream")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte("CHUNK-ONE\n"))
			flusher.Flush()
			close(firstChunkSent)

			// Wait until the public test client confirms it already received CHUNK-ONE!
			select {
			case <-streamRelease:
			case <-r.Context().Done():
				return
			}
			_, _ = w.Write([]byte("CHUNK-TWO\n"))
			flusher.Flush()

		case "/api/v1/upload":
			h := sha256.New()
			n, err := io.Copy(h, r.Body)
			if err != nil {
				http.Error(w, err.Error(), http.StatusInternalServerError)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"bytes":  n,
				"sha256": hex.EncodeToString(h.Sum(nil)),
			})

		case "/socket.io/":
			wsConn, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
			if err != nil {
				return
			}
			defer wsConn.CloseNow()
			for {
				mt, data, err := wsConn.Read(r.Context())
				if err != nil {
					return
				}
				if err := wsConn.Write(r.Context(), mt, append([]byte("echo:"), data...)); err != nil {
					return
				}
			}

		default:
			http.NotFound(w, r)
		}
	}))
	defer backend.Close()

	_, relayTS := startTestRelay(t, server.Config{
		BaseDomain:          "relay.test",
		PublicScheme:        "https",
		RegistrationMode:    server.RegistrationModeOpen,
		RegisterRatePerHour: 100,
		BehindProxy:         false,
	})

	id := newTestIdentity(t, "e2e")
	reg, err := relay.Register(context.Background(), relayTS.URL, id, relay.RegisterRequest{Slug: "my-music"})
	if err != nil {
		t.Fatalf("Register: %v", err)
	}
	if reg.PublicURL != "https://my-music.relay.test" {
		t.Fatalf("unexpected publicUrl: %s", reg.PublicURL)
	}

	client, err := relay.NewClient(relay.ClientConfig{
		RelayURL:  relayTS.URL,
		Slug:      "my-music",
		Identity:  id,
		TargetURL: backend.URL,
		Logger:    quietLogger(),
	})
	if err != nil {
		t.Fatalf("NewClient: %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	if err := client.Start(ctx); err != nil {
		t.Fatalf("Start: %v", err)
	}
	defer func() {
		stopCtx, stopCancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer stopCancel()
		_ = client.Stop(stopCtx)
	}()
	waitForConnected(t, client, 5*time.Second)

	// 1. Health endpoint reports 1 active tunnel.
	healthResp := doHostRequest(t, relayTS.URL, "relay.test", http.MethodGet, "/v1/health", nil, nil)
	var health map[string]any
	_ = json.NewDecoder(healthResp.Body).Decode(&health)
	_ = healthResp.Body.Close()
	if healthResp.StatusCode != http.StatusOK || health["activeTunnels"] != float64(1) {
		t.Fatalf("unexpected health response: %d %+v", healthResp.StatusCode, health)
	}

	// 2. HTTP GET/POST + Host + X-Forwarded-* + spoofed XFF stripping.
	postResp := doHostRequest(t, relayTS.URL, "my-music.relay.test", http.MethodPost, "/api/v1/echo?foo=bar",
		strings.NewReader("hello-squirmy"),
		map[string]string{
			"X-Forwarded-For": "203.0.113.99, 198.51.100.1",
			"Forwarded":       "for=203.0.113.99",
		},
	)
	var echo map[string]any
	if err := json.NewDecoder(postResp.Body).Decode(&echo); err != nil {
		t.Fatalf("decode echo: %v", err)
	}
	_ = postResp.Body.Close()
	if postResp.StatusCode != http.StatusOK {
		t.Fatalf("echo status %d", postResp.StatusCode)
	}
	if echo["method"] != "POST" || echo["query"] != "foo=bar" || echo["body"] != "hello-squirmy" {
		t.Fatalf("unexpected echo payload: %+v", echo)
	}
	if echo["host"] != "my-music.relay.test" || echo["xForwardedHost"] != "my-music.relay.test" || echo["xProto"] != "https" {
		t.Fatalf("unexpected forwarded host/proto: %+v", echo)
	}
	if echo["xff"] != "127.0.0.1" && echo["xff"] != "::1" {
		t.Fatalf("spoofed X-Forwarded-For was not stripped! got %q", echo["xff"])
	}

	// 3. HTTP Range request -> 206 Partial Content.
	rangeResp := doHostRequest(t, relayTS.URL, "my-music.relay.test", http.MethodGet, "/api/v1/stream/audio", nil, map[string]string{
		"Range": "bytes=100-199",
	})
	rangeBody, _ := io.ReadAll(rangeResp.Body)
	_ = rangeResp.Body.Close()
	if rangeResp.StatusCode != http.StatusPartialContent {
		t.Fatalf("expected 206 Partial Content, got %d", rangeResp.StatusCode)
	}
	if !bytes.Equal(rangeBody, rangePayload[100:200]) {
		t.Fatalf("range bytes mismatch: got %d bytes", len(rangeBody))
	}

	// 4. Unbuffered streaming response: verify CHUNK-ONE arrives BEFORE backend finishes!
	streamResp := doHostRequest(t, relayTS.URL, "my-music.relay.test", http.MethodGet, "/api/v1/live-transcode", nil, nil)
	<-firstChunkSent
	buf := make([]byte, len("CHUNK-ONE\n"))
	readDone := make(chan error, 1)
	go func() {
		_, err := io.ReadFull(streamResp.Body, buf)
		readDone <- err
	}()
	select {
	case err := <-readDone:
		if err != nil {
			t.Fatalf("read first streamed chunk: %v", err)
		}
		if string(buf) != "CHUNK-ONE\n" {
			t.Fatalf("unexpected first chunk: %q", string(buf))
		}
	case <-time.After(3 * time.Second):
		t.Fatal("first streaming chunk did not arrive before backend finished (response was buffered!)")
	}
	// Now allow backend to send second chunk and finish.
	close(streamRelease)
	rest, err := io.ReadAll(streamResp.Body)
	_ = streamResp.Body.Close()
	if err != nil || string(rest) != "CHUNK-TWO\n" {
		t.Fatalf("unexpected second chunk: %q err=%v", string(rest), err)
	}

	// 5. Large streaming upload (6 MiB) verified by SHA-256.
	uploadSize := 6 * 1024 * 1024
	uploadData := make([]byte, uploadSize)
	if _, err := rand.Read(uploadData); err != nil {
		t.Fatalf("rand.Read: %v", err)
	}
	expectedSum := sha256.Sum256(uploadData)
	expectedHex := hex.EncodeToString(expectedSum[:])

	uploadResp := doHostRequest(t, relayTS.URL, "my-music.relay.test", http.MethodPost, "/api/v1/upload",
		bytes.NewReader(uploadData),
		map[string]string{"Content-Type": "application/octet-stream"},
	)
	var upResult struct {
		Bytes  int    `json:"bytes"`
		SHA256 string `json:"sha256"`
	}
	if err := json.NewDecoder(uploadResp.Body).Decode(&upResult); err != nil {
		t.Fatalf("decode upload result: %v", err)
	}
	_ = uploadResp.Body.Close()
	if uploadResp.StatusCode != http.StatusOK || upResult.Bytes != uploadSize || upResult.SHA256 != expectedHex {
		t.Fatalf("upload verification failed: status=%d result=%+v want=%s", uploadResp.StatusCode, upResult, expectedHex)
	}

	// 6. WebSocket bidirectional echo (simulating /socket.io).
	wsURL := "ws" + strings.TrimPrefix(relayTS.URL, "http") + "/socket.io/?EIO=4&transport=websocket"
	wsCtx, wsCancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer wsCancel()
	wsConn, _, err := websocket.Dial(wsCtx, wsURL, &websocket.DialOptions{
		Host: "my-music.relay.test",
	})
	if err != nil {
		t.Fatalf("dial tunneled websocket: %v", err)
	}
	for _, msg := range []string{"ping-1", "session:play", "sync:ack"} {
		if err := wsConn.Write(wsCtx, websocket.MessageText, []byte(msg)); err != nil {
			t.Fatalf("ws write %q: %v", msg, err)
		}
		mt, got, err := wsConn.Read(wsCtx)
		if err != nil {
			t.Fatalf("ws read %q: %v", msg, err)
		}
		if mt != websocket.MessageText || string(got) != "echo:"+msg {
			t.Fatalf("ws echo mismatch: type=%v got=%q", mt, string(got))
		}
	}
	// Binary frame over WebSocket too.
	binPayload := []byte{0x00, 0x01, 0x02, 0xff}
	if err := wsConn.Write(wsCtx, websocket.MessageBinary, binPayload); err != nil {
		t.Fatalf("ws binary write: %v", err)
	}
	mt, gotBin, err := wsConn.Read(wsCtx)
	if err != nil || mt != websocket.MessageBinary || !bytes.Equal(gotBin, append([]byte("echo:"), binPayload...)) {
		t.Fatalf("ws binary echo mismatch: type=%v got=%x err=%v", mt, gotBin, err)
	}
	_ = wsConn.Close(websocket.StatusNormalClosure, "done")

	// Verify client traffic counters recorded the transfer.
	st := client.Status()
	if st.BytesIn < int64(uploadSize) || st.BytesOut == 0 {
		t.Fatalf("expected non-zero byte counters on client, got %+v", st)
	}
}

func TestBehindProxyTrustedIPHeader(t *testing.T) {
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(r.Header.Get("X-Forwarded-For")))
	}))
	defer backend.Close()

	_, relayTS := startTestRelay(t, server.Config{
		BaseDomain:          "relay.test",
		RegistrationMode:    server.RegistrationModeOpen,
		BehindProxy:         true,
		ClientIPHeader:      "CF-Connecting-IP",
		RegisterRatePerHour: 100,
	})

	id := newTestIdentity(t, "proxy-hdr")
	if _, err := relay.Register(context.Background(), relayTS.URL, id, relay.RegisterRequest{Slug: "behind-cf"}); err != nil {
		t.Fatalf("Register: %v", err)
	}
	c, err := relay.NewClient(relay.ClientConfig{
		RelayURL:  relayTS.URL,
		Slug:      "behind-cf",
		Identity:  id,
		TargetURL: backend.URL,
		Logger:    quietLogger(),
	})
	if err != nil {
		t.Fatalf("NewClient: %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	_ = c.Start(ctx)
	defer func() { _ = c.Stop(context.Background()) }()
	waitForConnected(t, c, 5*time.Second)

	resp := doHostRequest(t, relayTS.URL, "behind-cf.relay.test", http.MethodGet, "/", nil, map[string]string{
		"CF-Connecting-IP": "198.51.100.42",
		"X-Forwarded-For":  "203.0.113.7",
	})
	got, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if string(got) != "198.51.100.42" {
		t.Fatalf("expected CF-Connecting-IP 198.51.100.42, got %q", string(got))
	}
}

func TestInvalidSignatureRejection(t *testing.T) {
	_, relayTS := startTestRelay(t, server.Config{
		BaseDomain:          "relay.test",
		RegistrationMode:    server.RegistrationModeOpen,
		RegisterRatePerHour: 100,
	})

	owner := newTestIdentity(t, "owner")
	attacker := newTestIdentity(t, "attacker")
	if _, err := relay.Register(context.Background(), relayTS.URL, owner, relay.RegisterRequest{Slug: "secure-box"}); err != nil {
		t.Fatalf("Register: %v", err)
	}

	wsURL := "ws" + strings.TrimPrefix(relayTS.URL, "http") + "/v1/tunnel?slug=secure-box"

	// Case 1: Correct public key, corrupted signature.
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	ws1, _, err := websocket.Dial(ctx, wsURL, nil)
	if err != nil {
		t.Fatalf("dial ws1: %v", err)
	}
	defer ws1.CloseNow()

	var ch relay.TunnelChallenge
	if err := wsjson.Read(ctx, ws1, &ch); err != nil {
		t.Fatalf("read challenge: %v", err)
	}
	badSig, _ := attacker.SignAuth("secure-box", ch.Nonce, ch.Timestamp)
	if err := wsjson.Write(ctx, ws1, relay.TunnelAuthResponse{
		PublicKey: owner.PublicKeyBase64(),
		Signature: badSig,
	}); err != nil {
		t.Fatalf("write bad auth: %v", err)
	}
	var res relay.TunnelAuthResult
	if err := wsjson.Read(ctx, ws1, &res); err != nil {
		t.Fatalf("read auth result: %v", err)
	}
	if res.OK || res.Code != "invalid_signature" {
		t.Fatalf("expected invalid_signature rejection, got %+v", res)
	}

	// Case 2: Wrong key with valid signature by attacker.
	ws2, _, err := websocket.Dial(ctx, wsURL, nil)
	if err != nil {
		t.Fatalf("dial ws2: %v", err)
	}
	defer ws2.CloseNow()

	var ch2 relay.TunnelChallenge
	if err := wsjson.Read(ctx, ws2, &ch2); err != nil {
		t.Fatalf("read challenge 2: %v", err)
	}
	attSig, _ := attacker.SignAuth("secure-box", ch2.Nonce, ch2.Timestamp)
	_ = wsjson.Write(ctx, ws2, relay.TunnelAuthResponse{
		PublicKey: attacker.PublicKeyBase64(),
		Signature: attSig,
	})
	var res2 relay.TunnelAuthResult
	if err := wsjson.Read(ctx, ws2, &res2); err != nil {
		t.Fatalf("read auth result 2: %v", err)
	}
	if res2.OK || res2.Code != "invalid_signature" {
		t.Fatalf("expected wrong-key rejection, got %+v", res2)
	}
}

func TestReconnectReplacesStaleSession(t *testing.T) {
	backend1 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte("from-session-1"))
	}))
	defer backend1.Close()

	backend2 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte("from-session-2"))
	}))
	defer backend2.Close()

	_, relayTS := startTestRelay(t, server.Config{
		BaseDomain:          "relay.test",
		RegistrationMode:    server.RegistrationModeOpen,
		RegisterRatePerHour: 100,
	})

	id := newTestIdentity(t, "reconnect")
	if _, err := relay.Register(context.Background(), relayTS.URL, id, relay.RegisterRequest{Slug: "takeover"}); err != nil {
		t.Fatalf("Register: %v", err)
	}

	c1, _ := relay.NewClient(relay.ClientConfig{
		RelayURL:  relayTS.URL,
		Slug:      "takeover",
		Identity:  id,
		TargetURL: backend1.URL,
		Logger:    quietLogger(),
	})
	ctx1, cancel1 := context.WithCancel(context.Background())
	defer cancel1()
	_ = c1.Start(ctx1)
	waitForConnected(t, c1, 5*time.Second)

	resp1 := doHostRequest(t, relayTS.URL, "takeover.relay.test", http.MethodGet, "/", nil, nil)
	b1, _ := io.ReadAll(resp1.Body)
	_ = resp1.Body.Close()
	if string(b1) != "from-session-1" {
		t.Fatalf("expected from-session-1, got %q", string(b1))
	}

	// Stop c1's auto-reconnect loop after c2 takes over by using a second client.
	c2, _ := relay.NewClient(relay.ClientConfig{
		RelayURL:  relayTS.URL,
		Slug:      "takeover",
		Identity:  id,
		TargetURL: backend2.URL,
		Logger:    quietLogger(),
	})
	ctx2, cancel2 := context.WithCancel(context.Background())
	defer cancel2()
	_ = c2.Start(ctx2)
	defer func() { _ = c2.Stop(context.Background()) }()
	waitForConnected(t, c2, 5*time.Second)

	// Stop c1 now so it doesn't loop back and steal the slot after its stale session was kicked.
	_ = c1.Stop(context.Background())

	resp2 := doHostRequest(t, relayTS.URL, "takeover.relay.test", http.MethodGet, "/", nil, nil)
	b2, _ := io.ReadAll(resp2.Body)
	_ = resp2.Body.Close()
	if string(b2) != "from-session-2" {
		t.Fatalf("expected from-session-2 after takeover, got %q", string(b2))
	}
}

func TestBanDuringAuthenticatedTunnelHandshake(t *testing.T) {
	var pauseNext atomic.Bool
	paused, resume := make(chan struct{}), make(chan struct{})
	unpause := sync.OnceFunc(func() { close(resume) })
	_, ts := startTestRelay(t, server.Config{
		RegistrationMode: server.RegistrationModeOpen,
		AdminToken:       "admin-secret",
		Now: func() time.Time {
			if pauseNext.CompareAndSwap(true, false) {
				close(paused)
				<-resume
			}
			return time.Now()
		},
	})
	defer unpause()

	const slug = "ban-during-handshake"
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	id := newTestIdentity(t, "ban-race")
	if _, err := relay.Register(ctx, ts.URL, id, relay.RegisterRequest{Slug: slug}); err != nil {
		t.Fatal(err)
	}
	wsURL := "ws" + strings.TrimPrefix(ts.URL, "http") + "/v1/tunnel?slug=" + slug
	ws, _, err := websocket.Dial(ctx, wsURL, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer ws.CloseNow()
	var challenge relay.TunnelChallenge
	if err := wsjson.Read(ctx, ws, &challenge); err != nil {
		t.Fatal(err)
	}
	sig, err := id.SignAuth(slug, challenge.Nonce, challenge.Timestamp)
	if err != nil {
		t.Fatal(err)
	}
	// The next clock read is after signature verification and before the
	// handler publishes the session. Keep it there until the ban completes.
	pauseNext.Store(true)
	if err := wsjson.Write(ctx, ws, relay.TunnelAuthResponse{PublicKey: id.PublicKeyBase64(), Signature: sig}); err != nil {
		t.Fatal(err)
	}
	var result relay.TunnelAuthResult
	if err := wsjson.Read(ctx, ws, &result); err != nil || !result.OK {
		t.Fatalf("authentication result = %+v, err = %v", result, err)
	}
	select {
	case <-paused:
	case <-ctx.Done():
		t.Fatal("handshake did not reach publication")
	}

	headers := map[string]string{"Authorization": "Bearer admin-secret"}
	ban := doHostRequest(t, ts.URL, "relay.test", http.MethodPost, "/v1/admin/tunnels/"+slug+"/ban", nil, headers)
	_ = ban.Body.Close()
	if ban.StatusCode != http.StatusOK {
		t.Fatalf("ban returned %d, want 200", ban.StatusCode)
	}
	unpause()
	if _, _, err := ws.Read(ctx); !errors.Is(err, io.EOF) && websocket.CloseStatus(err) == -1 {
		t.Fatalf("tunnel stayed open after ban: %v", err)
	}

	proxy := doHostRequest(t, ts.URL, slug+".relay.test", http.MethodGet, "/", nil, nil)
	_ = proxy.Body.Close()
	if proxy.StatusCode != http.StatusForbidden {
		t.Fatalf("proxy returned %d for a banned slug, want 403", proxy.StatusCode)
	}
}

func TestOfflineResponsesAndAdminBanDelete(t *testing.T) {
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte("online"))
	}))
	defer backend.Close()

	_, relayTS := startTestRelay(t, server.Config{
		BaseDomain:          "relay.test",
		RegistrationMode:    server.RegistrationModeOpen,
		AdminToken:          "admin-secret",
		RegisterRatePerHour: 100,
	})

	id := newTestIdentity(t, "admin-test")
	if _, err := relay.Register(context.Background(), relayTS.URL, id, relay.RegisterRequest{Slug: "offline-box"}); err != nil {
		t.Fatalf("Register: %v", err)
	}

	// Unknown slug -> 404.
	r404 := doHostRequest(t, relayTS.URL, "does-not-exist.relay.test", http.MethodGet, "/", nil, nil)
	_ = r404.Body.Close()
	if r404.StatusCode != http.StatusNotFound {
		t.Fatalf("expected 404 for unknown slug, got %d", r404.StatusCode)
	}

	// Offline browser request -> 503 HTML.
	rHTML := doHostRequest(t, relayTS.URL, "offline-box.relay.test", http.MethodGet, "/", nil, map[string]string{
		"Accept": "text/html",
	})
	htmlBytes, _ := io.ReadAll(rHTML.Body)
	_ = rHTML.Body.Close()
	if rHTML.StatusCode != http.StatusServiceUnavailable || !strings.Contains(rHTML.Header.Get("Content-Type"), "text/html") || !strings.Contains(string(htmlBytes), "Squirmy") {
		t.Fatalf("expected branded 503 HTML, got status=%d ct=%q", rHTML.StatusCode, rHTML.Header.Get("Content-Type"))
	}

	// Offline API / Subsonic / JSON request -> 503 JSON with exact error payload.
	for _, tc := range []struct {
		path   string
		accept string
	}{
		{"/api/v1/setup/status", "*/*"},
		{"/rest/ping", "*/*"},
		{"/", "application/json"},
	} {
		rJSON := doHostRequest(t, relayTS.URL, "offline-box.relay.test", http.MethodGet, tc.path, nil, map[string]string{
			"Accept": tc.accept,
		})
		var errBody struct {
			Error struct {
				Code    string `json:"code"`
				Message string `json:"message"`
			} `json:"error"`
		}
		_ = json.NewDecoder(rJSON.Body).Decode(&errBody)
		_ = rJSON.Body.Close()
		if rJSON.StatusCode != http.StatusServiceUnavailable || errBody.Error.Code != "server_offline" {
			t.Fatalf("path=%s accept=%s: expected 503 server_offline JSON, got %d %+v", tc.path, tc.accept, rJSON.StatusCode, errBody)
		}
	}

	// Connect client now.
	c, _ := relay.NewClient(relay.ClientConfig{
		RelayURL:  relayTS.URL,
		Slug:      "offline-box",
		Identity:  id,
		TargetURL: backend.URL,
		Logger:    quietLogger(),
	})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	_ = c.Start(ctx)
	defer func() { _ = c.Stop(context.Background()) }()
	waitForConnected(t, c, 5*time.Second)

	// Admin unauthorized returns 401.
	unauth := doHostRequest(t, relayTS.URL, "relay.test", http.MethodGet, "/v1/admin/tunnels", nil, map[string]string{
		"Authorization": "Bearer wrong",
	})
	_ = unauth.Body.Close()
	if unauth.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 on bad admin token, got %d", unauth.StatusCode)
	}

	adminHeaders := map[string]string{"Authorization": "Bearer admin-secret"}

	// Admin list & metrics show active tunnel.
	listResp := doHostRequest(t, relayTS.URL, "relay.test", http.MethodGet, "/v1/admin/tunnels", nil, adminHeaders)
	var listData struct {
		Tunnels []struct {
			Slug      string `json:"slug"`
			Connected bool   `json:"connected"`
		} `json:"tunnels"`
	}
	_ = json.NewDecoder(listResp.Body).Decode(&listData)
	_ = listResp.Body.Close()
	if listResp.StatusCode != http.StatusOK || len(listData.Tunnels) != 1 || !listData.Tunnels[0].Connected {
		t.Fatalf("unexpected admin list: %d %+v", listResp.StatusCode, listData)
	}

	metricsResp := doHostRequest(t, relayTS.URL, "relay.test", http.MethodGet, "/v1/admin/metrics", nil, adminHeaders)
	var metrics map[string]any
	_ = json.NewDecoder(metricsResp.Body).Decode(&metrics)
	_ = metricsResp.Body.Close()
	if metricsResp.StatusCode != http.StatusOK || metrics["activeTunnels"] != float64(1) || metrics["registeredSlugs"] != float64(1) {
		t.Fatalf("unexpected metrics: %d %+v", metricsResp.StatusCode, metrics)
	}

	// Admin BAN immediately drops the active tunnel and returns 403 Forbidden.
	banResp := doHostRequest(t, relayTS.URL, "relay.test", http.MethodPost, "/v1/admin/tunnels/offline-box/ban",
		strings.NewReader(`{"reason":"abuse"}`), adminHeaders)
	_ = banResp.Body.Close()
	if banResp.StatusCode != http.StatusOK {
		t.Fatalf("ban returned %d", banResp.StatusCode)
	}

	afterBan := doHostRequest(t, relayTS.URL, "offline-box.relay.test", http.MethodGet, "/api/v1/setup/status", nil, nil)
	_ = afterBan.Body.Close()
	if afterBan.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 immediately after ban, got %d", afterBan.StatusCode)
	}

	// Admin UNBAN allows client to reconnect immediately.
	unbanResp := doHostRequest(t, relayTS.URL, "relay.test", http.MethodDelete, "/v1/admin/tunnels/offline-box/ban", nil, adminHeaders)
	_ = unbanResp.Body.Close()
	if unbanResp.StatusCode != http.StatusOK {
		t.Fatalf("unban returned %d", unbanResp.StatusCode)
	}
	c.ReconnectNow()
	waitForConnected(t, c, 5*time.Second)

	onlineResp := doHostRequest(t, relayTS.URL, "offline-box.relay.test", http.MethodGet, "/", nil, nil)
	body, _ := io.ReadAll(onlineResp.Body)
	_ = onlineResp.Body.Close()
	if onlineResp.StatusCode != http.StatusOK || string(body) != "online" {
		t.Fatalf("expected online after unban, got %d %q", onlineResp.StatusCode, string(body))
	}

	// Admin DELETE revokes slug and disconnects tunnel.
	delResp := doHostRequest(t, relayTS.URL, "relay.test", http.MethodDelete, "/v1/admin/tunnels/offline-box", nil, adminHeaders)
	_ = delResp.Body.Close()
	if delResp.StatusCode != http.StatusOK {
		t.Fatalf("delete returned %d", delResp.StatusCode)
	}

	afterDel := doHostRequest(t, relayTS.URL, "offline-box.relay.test", http.MethodGet, "/", nil, nil)
	_ = afterDel.Body.Close()
	if afterDel.StatusCode != http.StatusNotFound {
		t.Fatalf("expected 404 after delete, got %d", afterDel.StatusCode)
	}
}

func TestMaxConcurrentStreamsEnforcement(t *testing.T) {
	release := make(chan struct{})
	var entered atomic.Int32
	twoEntered := make(chan struct{})

	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/slow" {
			if entered.Add(1) == 2 {
				close(twoEntered)
			}
			select {
			case <-release:
			case <-r.Context().Done():
				return
			}
			_, _ = w.Write([]byte("done"))
			return
		}
		_, _ = w.Write([]byte("fast"))
	}))
	defer backend.Close()

	_, relayTS := startTestRelay(t, server.Config{
		BaseDomain:          "relay.test",
		RegistrationMode:    server.RegistrationModeOpen,
		MaxStreamsPerTunnel: 2,
		RegisterRatePerHour: 100,
	})

	id := newTestIdentity(t, "streams")
	if _, err := relay.Register(context.Background(), relayTS.URL, id, relay.RegisterRequest{Slug: "limited"}); err != nil {
		t.Fatalf("Register: %v", err)
	}
	c, _ := relay.NewClient(relay.ClientConfig{
		RelayURL:  relayTS.URL,
		Slug:      "limited",
		Identity:  id,
		TargetURL: backend.URL,
		Logger:    quietLogger(),
	})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	_ = c.Start(ctx)
	defer func() { _ = c.Stop(context.Background()) }()
	waitForConnected(t, c, 5*time.Second)

	var wg sync.WaitGroup
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			resp := doHostRequest(t, relayTS.URL, "limited.relay.test", http.MethodGet, "/slow", nil, nil)
			_, _ = io.ReadAll(resp.Body)
			_ = resp.Body.Close()
			if resp.StatusCode != http.StatusOK {
				t.Errorf("slow request failed: %d", resp.StatusCode)
			}
		}()
	}

	select {
	case <-twoEntered:
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for 2 concurrent slow requests to enter backend")
	}

	// 3rd concurrent stream should be rejected immediately with 503 too_many_streams.
	third := doHostRequest(t, relayTS.URL, "limited.relay.test", http.MethodGet, "/api/v1/ping", nil, nil)
	var errBody struct {
		Error struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	_ = json.NewDecoder(third.Body).Decode(&errBody)
	_ = third.Body.Close()
	if third.StatusCode != http.StatusServiceUnavailable || errBody.Error.Code != "too_many_streams" {
		t.Fatalf("expected 503 too_many_streams on 3rd stream, got %d %+v", third.StatusCode, errBody)
	}

	// Release the 2 slow requests; afterwards new requests succeed.
	close(release)
	wg.Wait()

	// Small wait for stream close cleanup on relay.
	time.Sleep(50 * time.Millisecond)

	okResp := doHostRequest(t, relayTS.URL, "limited.relay.test", http.MethodGet, "/fast", nil, nil)
	okBody, _ := io.ReadAll(okResp.Body)
	_ = okResp.Body.Close()
	if okResp.StatusCode != http.StatusOK || string(okBody) != "fast" {
		t.Fatalf("expected 200 fast after streams released, got %d %q", okResp.StatusCode, string(okBody))
	}
}

func TestIdleSlugExpiry(t *testing.T) {
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte("ok"))
	}))
	defer backend.Close()

	var clockMu sync.Mutex
	now := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	getNow := func() time.Time {
		clockMu.Lock()
		defer clockMu.Unlock()
		return now
	}
	advance := func(d time.Duration) {
		clockMu.Lock()
		now = now.Add(d)
		clockMu.Unlock()
	}

	srv, relayTS := startTestRelay(t, server.Config{
		BaseDomain:          "relay.test",
		RegistrationMode:    server.RegistrationModeOpen,
		IdleTTLDays:         7,
		RegisterRatePerHour: 100,
		Now:                 getNow,
	})

	idStale := newTestIdentity(t, "stale")
	idActive := newTestIdentity(t, "active")
	idFresh := newTestIdentity(t, "fresh")

	if _, err := relay.Register(context.Background(), relayTS.URL, idStale, relay.RegisterRequest{Slug: "stale-slug"}); err != nil {
		t.Fatalf("register stale: %v", err)
	}
	if _, err := relay.Register(context.Background(), relayTS.URL, idActive, relay.RegisterRequest{Slug: "active-slug"}); err != nil {
		t.Fatalf("register active: %v", err)
	}

	// Connect active-slug so it stays live while clock advances.
	c, _ := relay.NewClient(relay.ClientConfig{
		RelayURL:  relayTS.URL,
		Slug:      "active-slug",
		Identity:  idActive,
		TargetURL: backend.URL,
		Logger:    quietLogger(),
	})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	_ = c.Start(ctx)
	defer func() { _ = c.Stop(context.Background()) }()
	waitForConnected(t, c, 5*time.Second)

	// Advance 5 days, register fresh-slug, advance 3 more days (total 8 days since stale-slug).
	advance(5 * 24 * time.Hour)
	if _, err := relay.Register(context.Background(), relayTS.URL, idFresh, relay.RegisterRequest{Slug: "fresh-slug"}); err != nil {
		t.Fatalf("register fresh: %v", err)
	}
	advance(3 * 24 * time.Hour)

	reaped, err := srv.ReapIdleNow()
	if err != nil {
		t.Fatalf("ReapIdleNow: %v", err)
	}
	if len(reaped) != 1 || reaped[0] != "stale-slug" {
		t.Fatalf("expected only stale-slug to be reaped, got %v", reaped)
	}

	// stale-slug is now 404, fresh-slug is still 503 (offline), active-slug is 200 (online).
	rStale := doHostRequest(t, relayTS.URL, "stale-slug.relay.test", http.MethodGet, "/", nil, nil)
	_ = rStale.Body.Close()
	if rStale.StatusCode != http.StatusNotFound {
		t.Fatalf("expected 404 for reaped slug, got %d", rStale.StatusCode)
	}

	rFresh := doHostRequest(t, relayTS.URL, "fresh-slug.relay.test", http.MethodGet, "/", nil, nil)
	_ = rFresh.Body.Close()
	if rFresh.StatusCode != http.StatusServiceUnavailable {
		t.Fatalf("expected 503 for fresh offline slug, got %d", rFresh.StatusCode)
	}

	rActive := doHostRequest(t, relayTS.URL, "active-slug.relay.test", http.MethodGet, "/", nil, nil)
	_ = rActive.Body.Close()
	if rActive.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 for active slug, got %d", rActive.StatusCode)
	}
}

func TestBandwidthThrottling(t *testing.T) {
	payload := bytes.Repeat([]byte("a"), 256*1024) // 256 KiB
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write(payload)
	}))
	defer backend.Close()

	// Cap at 512 KiB/s -> burst 128 KiB, remaining 128 KiB should take ~250ms.
	_, relayTS := startTestRelay(t, server.Config{
		BaseDomain:          "relay.test",
		RegistrationMode:    server.RegistrationModeOpen,
		MaxBytesPerSecond:   512 * 1024,
		RegisterRatePerHour: 100,
	})

	id := newTestIdentity(t, "bw")
	if _, err := relay.Register(context.Background(), relayTS.URL, id, relay.RegisterRequest{Slug: "throttled"}); err != nil {
		t.Fatalf("Register: %v", err)
	}
	c, _ := relay.NewClient(relay.ClientConfig{
		RelayURL:  relayTS.URL,
		Slug:      "throttled",
		Identity:  id,
		TargetURL: backend.URL,
		Logger:    quietLogger(),
	})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	_ = c.Start(ctx)
	defer func() { _ = c.Stop(context.Background()) }()
	waitForConnected(t, c, 5*time.Second)

	start := time.Now()
	resp := doHostRequest(t, relayTS.URL, "throttled.relay.test", http.MethodGet, "/", nil, nil)
	got, err := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	elapsed := time.Since(start)

	if err != nil || resp.StatusCode != http.StatusOK || len(got) != len(payload) {
		t.Fatalf("throttled download failed: status=%d len=%d err=%v", resp.StatusCode, len(got), err)
	}
	if elapsed < 150*time.Millisecond {
		t.Fatalf("expected throttled transfer to take >=150ms, took %v", elapsed)
	}
}

func TestUpstreamKeepAliveReuseAndWebSocketUpgrade(t *testing.T) {
	var connMu sync.Mutex
	httpRemoteAddrs := make(map[string]int)

	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/ws" {
			wsConn, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
			if err != nil {
				return
			}
			defer wsConn.CloseNow()
			for {
				mt, data, err := wsConn.Read(r.Context())
				if err != nil {
					return
				}
				if err := wsConn.Write(r.Context(), mt, append([]byte("pong:"), data...)); err != nil {
					return
				}
			}
		}
		connMu.Lock()
		httpRemoteAddrs[r.RemoteAddr]++
		connMu.Unlock()
		_, _ = w.Write([]byte("ok:" + r.URL.Path))
	}))
	defer backend.Close()

	_, relayTS := startTestRelay(t, server.Config{
		BaseDomain:          "relay.test",
		RegistrationMode:    server.RegistrationModeOpen,
		RegisterRatePerHour: 100,
	})

	id := newTestIdentity(t, "keepalive")
	if _, err := relay.Register(context.Background(), relayTS.URL, id, relay.RegisterRequest{Slug: "keepalive-box"}); err != nil {
		t.Fatalf("Register: %v", err)
	}
	c, err := relay.NewClient(relay.ClientConfig{
		RelayURL:  relayTS.URL,
		Slug:      "keepalive-box",
		Identity:  id,
		TargetURL: backend.URL,
		Logger:    quietLogger(),
	})
	if err != nil {
		t.Fatalf("NewClient: %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	if err := c.Start(ctx); err != nil {
		t.Fatalf("Start: %v", err)
	}
	waitForConnected(t, c, 5*time.Second)

	// Send 10 sequential HTTP requests and verify keep-alive reuses the upstream TCP connection.
	for i := 0; i < 10; i++ {
		resp := doHostRequest(t, relayTS.URL, "keepalive-box.relay.test", http.MethodGet, "/ping", nil, nil)
		body, err := io.ReadAll(resp.Body)
		_ = resp.Body.Close()
		if err != nil || resp.StatusCode != http.StatusOK || string(body) != "ok:/ping" {
			t.Fatalf("request %d failed: status=%d body=%q err=%v", i, resp.StatusCode, string(body), err)
		}
	}

	connMu.Lock()
	uniqueConns := len(httpRemoteAddrs)
	connMu.Unlock()
	if uniqueConns != 1 {
		t.Fatalf("expected 1 reused upstream TCP connection across 10 sequential requests, got %d", uniqueConns)
	}

	// WebSocket upgrade works cleanly while keep-alive connections are pooled.
	wsURL := "ws" + strings.TrimPrefix(relayTS.URL, "http") + "/ws"
	wsCtx, wsCancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer wsCancel()
	wsConn, _, err := websocket.Dial(wsCtx, wsURL, &websocket.DialOptions{Host: "keepalive-box.relay.test"})
	if err != nil {
		t.Fatalf("dial websocket: %v", err)
	}
	if err := wsConn.Write(wsCtx, websocket.MessageText, []byte("hello")); err != nil {
		t.Fatalf("ws write: %v", err)
	}
	_, msg, err := wsConn.Read(wsCtx)
	if err != nil || string(msg) != "pong:hello" {
		t.Fatalf("ws read = %q err=%v, want pong:hello", string(msg), err)
	}
	_ = wsConn.Close(websocket.StatusNormalClosure, "bye")

	// Subsequent HTTP request still succeeds after WebSocket close.
	resp := doHostRequest(t, relayTS.URL, "keepalive-box.relay.test", http.MethodGet, "/after-ws", nil, nil)
	body, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK || string(body) != "ok:/after-ws" {
		t.Fatalf("post-ws request failed: status=%d body=%q", resp.StatusCode, string(body))
	}

	// Stopping client tears down tunnel & idle connections cleanly.
	stopCtx, stopCancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer stopCancel()
	if err := c.Stop(stopCtx); err != nil {
		t.Fatalf("client Stop: %v", err)
	}
}

func TestReapIdleNowConcurrentRaceSafety(t *testing.T) {
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte("alive"))
	}))
	defer backend.Close()

	var clockMu sync.Mutex
	now := time.Date(2026, 3, 1, 0, 0, 0, 0, time.UTC)
	getNow := func() time.Time {
		clockMu.Lock()
		defer clockMu.Unlock()
		return now
	}

	srv, relayTS := startTestRelay(t, server.Config{
		BaseDomain:          "relay.test",
		RegistrationMode:    server.RegistrationModeOpen,
		IdleTTLDays:         1,
		RegisterRatePerHour: 1000,
		Now:                 getNow,
	})

	idActive := newTestIdentity(t, "race-active")
	if _, err := relay.Register(context.Background(), relayTS.URL, idActive, relay.RegisterRequest{Slug: "race-active"}); err != nil {
		t.Fatalf("register active: %v", err)
	}
	for i := 0; i < 8; i++ {
		idStale := newTestIdentity(t, "race-stale-"+string(rune('a'+i)))
		slug := "stale-" + string(rune('a'+i)) + "-box"
		if _, err := relay.Register(context.Background(), relayTS.URL, idStale, relay.RegisterRequest{Slug: slug}); err != nil {
			t.Fatalf("register %s: %v", slug, err)
		}
	}

	c, err := relay.NewClient(relay.ClientConfig{
		RelayURL:  relayTS.URL,
		Slug:      "race-active",
		Identity:  idActive,
		TargetURL: backend.URL,
		Logger:    quietLogger(),
	})
	if err != nil {
		t.Fatalf("NewClient: %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	if err := c.Start(ctx); err != nil {
		t.Fatalf("Start: %v", err)
	}
	defer func() { _ = c.Stop(context.Background()) }()
	waitForConnected(t, c, 5*time.Second)

	// Advance clock past IdleTTLDays so stale slugs become eligible for reaping.
	clockMu.Lock()
	now = now.Add(48 * time.Hour)
	clockMu.Unlock()

	var wg sync.WaitGroup
	// Concurrent ReapIdleNow sweeps.
	for i := 0; i < 4; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := 0; j < 5; j++ {
				if _, err := srv.ReapIdleNow(); err != nil {
					t.Errorf("ReapIdleNow: %v", err)
				}
			}
		}()
	}
	// Concurrent proxied requests on the active tunnel.
	for i := 0; i < 4; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := 0; j < 10; j++ {
				resp := doHostRequest(t, relayTS.URL, "race-active.relay.test", http.MethodGet, "/", nil, nil)
				body, _ := io.ReadAll(resp.Body)
				_ = resp.Body.Close()
				if resp.StatusCode != http.StatusOK || string(body) != "alive" {
					t.Errorf("active proxy during reap failed: status=%d body=%q", resp.StatusCode, string(body))
				}
			}
		}()
	}
	// Concurrent registrations during reaping.
	wg.Add(1)
	go func() {
		defer wg.Done()
		for j := 0; j < 5; j++ {
			idNew := newTestIdentity(t, "race-new-"+string(rune('a'+j)))
			slug := "fresh-" + string(rune('a'+j)) + "-box"
			if _, err := relay.Register(context.Background(), relayTS.URL, idNew, relay.RegisterRequest{Slug: slug}); err != nil {
				t.Errorf("concurrent Register %s: %v", slug, err)
			}
		}
	}()
	wg.Wait()

	// Stale slugs must be expired (404), active slug still serves 200.
	rStale := doHostRequest(t, relayTS.URL, "stale-a-box.relay.test", http.MethodGet, "/", nil, nil)
	_ = rStale.Body.Close()
	if rStale.StatusCode != http.StatusNotFound {
		t.Fatalf("expected 404 for reaped stale-a-box, got %d", rStale.StatusCode)
	}
	rActive := doHostRequest(t, relayTS.URL, "race-active.relay.test", http.MethodGet, "/", nil, nil)
	_ = rActive.Body.Close()
	if rActive.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 for active slug after concurrent reaps, got %d", rActive.StatusCode)
	}
}
