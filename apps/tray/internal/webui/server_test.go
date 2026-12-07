package webui

import (
	"archive/tar"
	"bufio"
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/cookiejar"
	"strings"
	"testing"
	"time"

	"github.com/IsaacThoman/squirmy/apps/tray/internal/config"
	"github.com/IsaacThoman/squirmy/apps/tray/internal/supervisor"
)

func newTestServer(t *testing.T) (*Server, *supervisor.Supervisor) {
	t.Helper()
	paths, err := config.ResolvePaths(t.TempDir(), "")
	if err != nil {
		t.Fatalf("ResolvePaths: %v", err)
	}
	cfg := config.DefaultConfig()
	cfg.DatabaseURL = "postgres://squirmy:supersecretpassword@127.0.0.1:5432/squirmy"

	sup, err := supervisor.New(supervisor.Options{
		Paths:         paths,
		AppVersion:    "test-1.2.3",
		InitialConfig: cfg,
		SkipAutoStart: true,
		SkipSleepSync: true,
	})
	if err != nil {
		t.Fatalf("supervisor.New: %v", err)
	}
	t.Cleanup(func() { sup.Close(context.Background()) })

	srv, err := New(sup, "127.0.0.1:0")
	if err != nil {
		t.Fatalf("webui.New: %v", err)
	}
	srv.PickFolder = func(_ context.Context, _ string) (string, error) {
		return "/Volumes/Music", nil
	}
	srv.OpenURL = func(_ string) error { return nil }
	srv.OpenFolder = func(_ string) error { return nil }

	go func() { _ = srv.Serve() }()
	t.Cleanup(func() { _ = srv.Close(context.Background()) })
	return srv, sup
}

func TestRefusesNonLoopbackBind(t *testing.T) {
	paths, _ := config.ResolvePaths(t.TempDir(), "")
	sup, err := supervisor.New(supervisor.Options{
		Paths:         paths,
		InitialConfig: config.DefaultConfig(),
		SkipAutoStart: true,
		SkipSleepSync: true,
	})
	if err != nil {
		t.Fatalf("supervisor.New: %v", err)
	}
	defer sup.Close(context.Background())

	if _, err := New(sup, "0.0.0.0:4748"); err == nil {
		t.Fatal("expected error when binding control server to 0.0.0.0")
	}
}

func TestAuthCookieAndCSRFProtection(t *testing.T) {
	srv, _ := newTestServer(t)

	// 1. Unauthenticated API call returns 401.
	resp, err := http.Get(srv.BaseURL() + "/api/status")
	if err != nil {
		t.Fatalf("GET /api/status: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("unauth /api/status = %d, want 401", resp.StatusCode)
	}

	// 2. Bad token query returns 401.
	noRedirect := &http.Client{
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	resp, err = noRedirect.Get(srv.BaseURL() + "/?token=wrong")
	if err != nil {
		t.Fatalf("GET bad token: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("bad token = %d, want 401", resp.StatusCode)
	}

	// 3. Valid token sets HttpOnly SameSite=Strict cookie and redirects 303 to /.
	resp, err = noRedirect.Get(srv.AuthURL(""))
	if err != nil {
		t.Fatalf("GET auth url: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusSeeOther || resp.Header.Get("Location") != "/" {
		t.Fatalf("expected 303 redirect to /, got %d loc=%q", resp.StatusCode, resp.Header.Get("Location"))
	}
	var authCookie *http.Cookie
	for _, c := range resp.Cookies() {
		if c.Name == cookieName {
			authCookie = c
		}
	}
	if authCookie == nil || !authCookie.HttpOnly || authCookie.SameSite != http.SameSiteStrictMode {
		t.Fatalf("expected HttpOnly SameSite=Strict cookie, got %+v", authCookie)
	}

	// 4. DNS-rebinding Host header rejected with 403.
	req, _ := http.NewRequest(http.MethodGet, srv.BaseURL()+"/api/status", nil)
	req.Host = "evil.example.com"
	req.Header.Set("X-Tray-Token", srv.Token())
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("bad host request: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("bad Host = %d, want 403", resp.StatusCode)
	}

	// 5. Cross-origin POST rejected with 403 even with valid cookie.
	req, _ = http.NewRequest(http.MethodPost, srv.BaseURL()+"/api/dialog/folder", strings.NewReader(`{}`))
	req.AddCookie(authCookie)
	req.Header.Set("Origin", "http://evil.example.com")
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("cross-origin POST: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("cross-origin Origin = %d, want 403", resp.StatusCode)
	}

	// 6. Cross-site Sec-Fetch-Site rejected with 403.
	req, _ = http.NewRequest(http.MethodPost, srv.BaseURL()+"/api/dialog/folder", strings.NewReader(`{}`))
	req.AddCookie(authCookie)
	req.Header.Set("Sec-Fetch-Site", "cross-site")
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("cross-site POST: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("cross-site Sec-Fetch-Site = %d, want 403", resp.StatusCode)
	}

	// 7. Same-origin POST with cookie succeeds.
	jar, _ := cookiejar.New(nil)
	client := &http.Client{Jar: jar}
	resp, err = client.Get(srv.AuthURL(""))
	if err != nil {
		t.Fatalf("auth redirect flow: %v", err)
	}
	_ = resp.Body.Close()

	req, _ = http.NewRequest(http.MethodPost, srv.BaseURL()+"/api/dialog/folder", strings.NewReader(`{}`))
	req.Header.Set("Origin", srv.BaseURL())
	req.Header.Set("Sec-Fetch-Site", "same-origin")
	resp, err = client.Do(req)
	if err != nil {
		t.Fatalf("same-origin folder picker: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("same-origin folder picker = %d, want 200", resp.StatusCode)
	}
	var pickerRes struct {
		Path string `json:"path"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&pickerRes)
	if pickerRes.Path != "/Volumes/Music" {
		t.Fatalf("picker path = %q, want /Volumes/Music", pickerRes.Path)
	}
}

func TestAPIRoutesQRDiagnosticsAndSSE(t *testing.T) {
	srv, sup := newTestServer(t)

	doReq := func(method, path string, body io.Reader) *http.Response {
		req, err := http.NewRequest(method, srv.BaseURL()+path, body)
		if err != nil {
			t.Fatalf("new req: %v", err)
		}
		req.Header.Set("X-Tray-Token", srv.Token())
		req.Header.Set("Origin", srv.BaseURL())
		req.Header.Set("Sec-Fetch-Site", "same-origin")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("%s %s failed: %v", method, path, err)
		}
		return resp
	}

	// GET /api/status
	resp := doReq(http.MethodGet, "/api/status", nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("/api/status = %d", resp.StatusCode)
	}
	var snap supervisor.Snapshot
	_ = json.NewDecoder(resp.Body).Decode(&snap)
	_ = resp.Body.Close()
	if snap.AppVersion != "test-1.2.3" {
		t.Fatalf("AppVersion = %q, want test-1.2.3", snap.AppVersion)
	}

	// PUT /api/config
	cfg := sup.Config()
	cfg.ServerPort = 4755
	cfg.Onboarded = true
	rawCfg, _ := json.Marshal(cfg)
	resp = doReq(http.MethodPut, "/api/config", bytes.NewReader(rawCfg))
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("PUT /api/config = %d", resp.StatusCode)
	}
	_ = resp.Body.Close()
	if sup.Config().ServerPort != 4755 {
		t.Fatalf("ServerPort not updated: %d", sup.Config().ServerPort)
	}

	// GET /api/qr SVG and PNG
	resp = doReq(http.MethodGet, "/api/qr?url=http://192.168.1.5:4755", nil)
	svgBytes, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK || !strings.Contains(string(svgBytes), "<svg") {
		t.Fatalf("QR SVG failed: status=%d", resp.StatusCode)
	}

	resp = doReq(http.MethodGet, "/api/qr?url=http://192.168.1.5:4755&format=png", nil)
	pngBytes, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK || len(pngBytes) < 16 || string(pngBytes[1:4]) != "PNG" {
		t.Fatalf("QR PNG failed: status=%d len=%d", resp.StatusCode, len(pngBytes))
	}

	// GET /api/lan & /api/backups & /api/logs
	for _, p := range []string{"/api/lan", "/api/backups", "/api/logs?source=all"} {
		r := doReq(http.MethodGet, p, nil)
		_ = r.Body.Close()
		if r.StatusCode != http.StatusOK {
			t.Fatalf("GET %s = %d, want 200", p, r.StatusCode)
		}
	}

	// GET /api/diagnostics must redact database password & sensitive log lines
	sup.Logs().Append("tray", "connected with Bearer secret-jwt-value")
	resp = doReq(http.MethodGet, "/api/diagnostics", nil)
	diagTarGz, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("GET /api/diagnostics = %d", resp.StatusCode)
	}
	gz, err := gzip.NewReader(bytes.NewReader(diagTarGz))
	if err != nil {
		t.Fatalf("diagnostics gzip: %v", err)
	}
	tr := tar.NewReader(gz)
	var combined strings.Builder
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatalf("diagnostics tar: %v", err)
		}
		b, _ := io.ReadAll(tr)
		combined.WriteString(hdr.Name + ":")
		combined.Write(b)
	}
	if strings.Contains(combined.String(), "supersecretpassword") || strings.Contains(combined.String(), "secret-jwt-value") {
		t.Fatalf("diagnostics leaked secrets: %s", combined.String())
	}

	// GET /api/events SSE stream
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, srv.BaseURL()+"/api/events", nil)
	req.Header.Set("X-Tray-Token", srv.Token())
	sseResp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("GET /api/events: %v", err)
	}
	defer sseResp.Body.Close()
	if sseResp.StatusCode != http.StatusOK {
		t.Fatalf("/api/events = %d", sseResp.StatusCode)
	}

	// Trigger a live log event after connecting and verify both status and log events arrive.
	go func() {
		time.Sleep(50 * time.Millisecond)
		sup.Logs().Append("tray", "sse-live-marker")
	}()

	scanner := bufio.NewScanner(sseResp.Body)
	sawStatus := false
	sawLog := false
	for scanner.Scan() {
		line := scanner.Text()
		if line == "event: status" {
			sawStatus = true
		}
		if strings.Contains(line, "sse-live-marker") {
			sawLog = true
		}
		if sawStatus && sawLog {
			break
		}
	}
	if !sawStatus || !sawLog {
		t.Fatalf("SSE stream missing events: sawStatus=%v sawLog=%v", sawStatus, sawLog)
	}
}
