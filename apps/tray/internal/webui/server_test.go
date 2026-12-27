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
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/IsaacThoman/squirmy/apps/tray/internal/backup"
	"github.com/IsaacThoman/squirmy/apps/tray/internal/config"
	"github.com/IsaacThoman/squirmy/apps/tray/internal/supervisor"
)

func TestRelayRegistrationStatus(t *testing.T) {
	srv, _ := newTestServer(t)
	for _, tc := range []struct{ upstream, want int }{
		{http.StatusUnauthorized, http.StatusBadRequest},
		{http.StatusForbidden, http.StatusBadRequest},
		{http.StatusServiceUnavailable, http.StatusBadGateway},
		{0, http.StatusBadGateway},
	} {
		relay := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(tc.upstream)
		}))
		t.Cleanup(relay.Close)
		if tc.upstream == 0 {
			relay.Close()
		}
		for _, path := range []string{"/api/relay/register", "/api/onboard"} {
			body, err := json.Marshal(map[string]any{
				"relayUrl": relay.URL, "relayEnabled": true, "slug": "test-relay", "token": "wrong",
			})
			if err != nil {
				t.Fatal(err)
			}
			req, err := http.NewRequestWithContext(t.Context(), http.MethodPost, srv.BaseURL()+path, bytes.NewReader(body))
			if err != nil {
				t.Fatal(err)
			}
			req.Header.Set("X-Tray-Token", srv.token)
			resp, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			_ = resp.Body.Close()
			if resp.StatusCode != tc.want {
				t.Errorf("%s upstream status %d returned %d, want %d", path, tc.upstream, resp.StatusCode, tc.want)
			}
		}
		relay.Close()
	}
}

func TestSavedBackupOperationsRefuseSymlinks(t *testing.T) {
	srv, sup := newTestServer(t)
	dir := sup.Paths().BackupsDir
	target := filepath.Join(t.TempDir(), "outside.tar.gz")
	if err := os.WriteFile(target, []byte("outside data"), 0o600); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(dir, "link.tar.gz")
	if err := os.Symlink(target, link); err != nil {
		if runtime.GOOS == "windows" {
			t.Skipf("cannot create symlink: %v", err)
		}
		t.Fatal(err)
	}
	const saved = "saved.tar.gz"
	if err := os.WriteFile(filepath.Join(dir, saved), []byte("saved data"), 0o600); err != nil {
		t.Fatal(err)
	}
	call := func(method, path string, want int) []byte {
		t.Helper()
		req, err := http.NewRequestWithContext(t.Context(), method, srv.BaseURL()+path, nil)
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("X-Tray-Token", srv.token)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		body, err := io.ReadAll(resp.Body)
		if err != nil || resp.StatusCode != want {
			t.Fatalf("%s %s returned %d (%s), want %d: %v", method, path, resp.StatusCode, body, want, err)
		}
		return body
	}

	body := call(http.MethodGet, "/api/backups", http.StatusOK)
	var list struct{ Items []backup.Entry }
	if err := json.Unmarshal(body, &list); err != nil || len(list.Items) != 1 || list.Items[0].Name != saved {
		t.Fatalf("listed backups = %s, want only %s: %v", body, saved, err)
	}
	call(http.MethodGet, "/api/backups/link.tar.gz", http.StatusNotFound)
	call(http.MethodDelete, "/api/backups/link.tar.gz", http.StatusNotFound)
	if _, err := os.Readlink(link); err != nil {
		t.Fatalf("symlink was changed: %v", err)
	}
	if content, err := os.ReadFile(target); err != nil || string(content) != "outside data" {
		t.Fatalf("outside file was changed: %q, %v", content, err)
	}

	if got := call(http.MethodGet, "/api/backups/"+saved, http.StatusOK); string(got) != "saved data" {
		t.Errorf("downloaded %q, want saved data", got)
	}
	call(http.MethodDelete, "/api/backups/"+saved, http.StatusNoContent)
	call(http.MethodGet, "/api/backups/"+saved, http.StatusNotFound)
}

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

	// 8. Auth redirect preserves safe ?next= path and strips unsafe external redirects.
	resp, err = noRedirect.Get(srv.AuthURL("/admin/host"))
	if err != nil {
		t.Fatalf("GET auth url with next: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusSeeOther || resp.Header.Get("Location") != "/?next=%2Fadmin%2Fhost" {
		t.Fatalf("expected 303 redirect to /?next=%%2Fadmin%%2Fhost, got %d loc=%q", resp.StatusCode, resp.Header.Get("Location"))
	}

	resp, err = noRedirect.Get(srv.BaseURL() + "/?token=" + srv.Token() + "&next=//evil.example.com")
	if err != nil {
		t.Fatalf("GET auth url with unsafe next: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusSeeOther || resp.Header.Get("Location") != "/" {
		t.Fatalf("expected unsafe next stripped to /, got %d loc=%q", resp.StatusCode, resp.Header.Get("Location"))
	}

	// 9. Server-to-server requests using X-Tray-Token succeed without Origin or with app Origin.
	for _, origin := range []string{"", "http://localhost:4747"} {
		req, _ = http.NewRequest(http.MethodPost, srv.BaseURL()+"/api/dialog/folder", strings.NewReader(`{}`))
		req.Header.Set("X-Tray-Token", srv.Token())
		if origin != "" {
			req.Header.Set("Origin", origin)
		}
		resp, err = http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("X-Tray-Token POST (origin=%q): %v", origin, err)
		}
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("X-Tray-Token POST (origin=%q) = %d, want 200", origin, resp.StatusCode)
		}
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

func TestPatchConfigPartialUpdateAndAsyncRestart(t *testing.T) {
	srv, sup := newTestServer(t)

	// Seed config with music folders and BindLAN=true.
	seed := sup.Config()
	seed.BindLAN = true
	seed.ServerPort = 4747
	seed.MusicFolders = []config.MusicFolder{{Path: "/Volumes/Music", Managed: false}}
	if err := sup.UpdateConfig(context.Background(), seed, false); err != nil {
		t.Fatalf("seed config: %v", err)
	}

	// PATCH only serverPort and logLevel; omitted fields must remain intact.
	req, err := http.NewRequest(http.MethodPatch, srv.BaseURL()+"/api/config", strings.NewReader(`{"serverPort":4848,"logLevel":"debug"}`))
	if err != nil {
		t.Fatalf("new PATCH req: %v", err)
	}
	req.Header.Set("X-Tray-Token", srv.Token())
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("PATCH /api/config: %v", err)
	}
	var updated config.Config
	_ = json.NewDecoder(resp.Body).Decode(&updated)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("PATCH /api/config = %d, want 200", resp.StatusCode)
	}
	if updated.ServerPort != 4848 || updated.LogLevel != "debug" {
		t.Fatalf("PATCH did not apply fields: %+v", updated)
	}
	if !updated.BindLAN || len(updated.MusicFolders) != 1 || updated.MusicFolders[0].Path != "/Volumes/Music" {
		t.Fatalf("PATCH wiped omitted fields: %+v", updated)
	}

	// POST /api/server/restart must return 200 {"ok":true} immediately and run asynchronously.
	start := time.Now()
	req, _ = http.NewRequest(http.MethodPost, srv.BaseURL()+"/api/server/restart", nil)
	req.Header.Set("X-Tray-Token", srv.Token())
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("POST /api/server/restart: %v", err)
	}
	elapsed := time.Since(start)
	var restartRes struct {
		OK bool `json:"ok"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&restartRes)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK || !restartRes.OK {
		t.Fatalf("POST /api/server/restart = %d ok=%v, want 200 ok=true", resp.StatusCode, restartRes.OK)
	}
	if elapsed > 100*time.Millisecond {
		t.Fatalf("POST /api/server/restart blocked for %s, expected immediate async return", elapsed)
	}

	// Wait briefly to confirm the async restart actually triggered (logs "restarting Squirmy server").
	deadline := time.Now().Add(2 * time.Second)
	sawRestartLog := false
	for time.Now().Before(deadline) {
		for _, entry := range sup.Logs().List("tray", 50) {
			if strings.Contains(entry.Message, "restarting Squirmy server") {
				sawRestartLog = true
				break
			}
		}
		if sawRestartLog {
			break
		}
		time.Sleep(25 * time.Millisecond)
	}
	if !sawRestartLog {
		t.Fatal("expected async restart to run after 150ms delay")
	}

	// A restore while another is running is refused with 409.
	if err := sup.BeginRestore(); err != nil {
		t.Fatal(err)
	}
	req, _ = http.NewRequest(http.MethodPost, srv.BaseURL()+"/api/restore", strings.NewReader("not-a-gzip"))
	req.Header.Set("X-Tray-Token", srv.Token())
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("POST concurrent /api/restore: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusConflict {
		t.Fatalf("concurrent /api/restore = %d, want 409", resp.StatusCode)
	}
	sup.EndRestore()

	// POST /api/restore rejects invalid archive synchronously with 400, and frees the
	// restore slot so the valid archive below is accepted.
	req, _ = http.NewRequest(http.MethodPost, srv.BaseURL()+"/api/restore", strings.NewReader("not-a-gzip"))
	req.Header.Set("X-Tray-Token", srv.Token())
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("POST invalid /api/restore: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("invalid /api/restore = %d, want 400", resp.StatusCode)
	}

	// POST /api/restore accepts valid archive, returns 200 {"ok":true} immediately after staging.
	var archive bytes.Buffer
	if _, err := backup.WriteArchive(context.Background(), &archive, backup.Options{
		AppVersion: "test-1.2.3",
		DumpDB: func(_ context.Context, out string) error {
			return os.WriteFile(out, []byte("PGDMP"), 0o600)
		},
	}); err != nil {
		t.Fatalf("WriteArchive: %v", err)
	}
	req, _ = http.NewRequest(http.MethodPost, srv.BaseURL()+"/api/restore", bytes.NewReader(archive.Bytes()))
	req.Header.Set("X-Tray-Token", srv.Token())
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("POST valid /api/restore: %v", err)
	}
	var restoreRes struct {
		OK       bool            `json:"ok"`
		Metadata backup.Metadata `json:"metadata"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&restoreRes)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK || !restoreRes.OK || restoreRes.Metadata.FormatVersion != backup.FormatVersion {
		t.Fatalf("valid /api/restore = %d res=%+v, want 200 ok=true", resp.StatusCode, restoreRes)
	}

	// Wait for the async restore goroutine to finish before TempDir cleanup.
	restoreDeadline := time.Now().Add(2 * time.Second)
	sawRestoreDone := false
	for time.Now().Before(restoreDeadline) {
		for _, entry := range sup.Logs().List("tray", 50) {
			if strings.Contains(entry.Message, "backup restore completed") || strings.Contains(entry.Message, "backup restore failed") {
				sawRestoreDone = true
				break
			}
		}
		if sawRestoreDone {
			break
		}
		time.Sleep(25 * time.Millisecond)
	}
	if !sawRestoreDone {
		t.Fatal("expected async backup restore to run after 150ms delay")
	}
}

func TestLogsRedactedAndRelayNeedsURL(t *testing.T) {
	srv, sup := newTestServer(t)
	do := func(method, path string, body io.Reader) *http.Response {
		req, _ := http.NewRequest(method, srv.BaseURL()+path, body)
		req.Header.Set("X-Tray-Token", srv.Token())
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("%s %s: %v", method, path, err)
		}
		return resp
	}

	sup.Logs().Append("server", "connecting to postgres://squirmy:hunter2@127.0.0.1:5432/squirmy")
	resp := do(http.MethodGet, "/api/logs?source=server", nil)
	raw, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK || strings.Contains(string(raw), "hunter2") || !strings.Contains(string(raw), "[REDACTED]") {
		t.Fatalf("GET /api/logs = %d %s, want the password redacted", resp.StatusCode, raw)
	}

	resp = do(http.MethodPost, "/api/relay/register", strings.NewReader(`{"slug":"my-tunes"}`))
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("register without a relay URL = %d, want 400", resp.StatusCode)
	}
	if sup.Config().Relay.URL != "" || sup.Config().Relay.Enabled {
		t.Fatalf("relay config changed without a relay URL: %+v", sup.Config().Relay)
	}
}

func TestStatusEndpointRefreshQuery(t *testing.T) {
	srv, sup := newTestServer(t)

	if err := os.WriteFile(filepath.Join(sup.Paths().BackupsDir, "sample.tar.gz"), make([]byte, 256), 0o600); err != nil {
		t.Fatal(err)
	}

	getStatus := func(path string) supervisor.Snapshot {
		t.Helper()
		req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, srv.BaseURL()+path, nil)
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("X-Tray-Token", srv.Token())
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("GET %s = %d, want 200", path, resp.StatusCode)
		}
		var snap supervisor.Snapshot
		if err := json.NewDecoder(resp.Body).Decode(&snap); err != nil {
			t.Fatalf("decode %s: %v", path, err)
		}
		return snap
	}

	// Trigger background disk refresh via ?refresh=1 and wait for cached /api/status to reflect it.
	_ = getStatus("/api/status?refresh=1")
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if snap := getStatus("/api/status"); snap.DiskUsage.BackupsBytes == 256 {
			return
		}
		time.Sleep(15 * time.Millisecond)
	}
	t.Fatalf("/api/status did not reflect refreshed backup size; got %+v", getStatus("/api/status").DiskUsage)
}
