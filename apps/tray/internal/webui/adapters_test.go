package webui

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/IsaacThoman/squirmy/apps/tray/internal/adapters"
	"github.com/IsaacThoman/squirmy/apps/tray/internal/adapters/adaptertest"
	"github.com/IsaacThoman/squirmy/apps/tray/internal/config"
	"github.com/IsaacThoman/squirmy/apps/tray/internal/supervisor"
)

// TestHelperFakeAdapter is the adapter process when this binary is run by the tray.
func TestHelperFakeAdapter(_ *testing.T) { adaptertest.RunIfHelper() }

const testManifest = `{"id":"fake","name":"Fake","summary":"A test adapter.","entry":"dist/main.js","settings":[{"key":"folder","label":"Folder","type":"folder","required":true}]}`

// newAdapterTestServer is a control server whose supervisor finds two adapters, fake
// and other, and runs the stand-in process for them. mode picks how it behaves.
func newAdapterTestServer(t *testing.T) (*Server, *supervisor.Supervisor, *atomic.Value) {
	t.Helper()
	adaptersDir := t.TempDir()
	for id, manifest := range map[string]string{"fake": testManifest, "other": `{"id":"other","entry":"dist/main.js"}`} {
		dist := filepath.Join(adaptersDir, id, "dist")
		if err := os.MkdirAll(dist, 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dist, "main.js"), []byte("// entry\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(adaptersDir, id, adapters.ManifestFile), []byte(manifest), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("SQUIRMY_ADAPTERS_DIR", adaptersDir)

	paths, err := config.ResolvePaths(t.TempDir(), "")
	if err != nil {
		t.Fatal(err)
	}
	var mode atomic.Value
	mode.Store(adaptertest.ModeOK)
	pidDir := t.TempDir()
	sup, err := supervisor.New(supervisor.Options{
		Paths:         paths,
		AppVersion:    "test-1.2.3",
		InitialConfig: config.DefaultConfig(),
		SkipAutoStart: true,
		SkipSleepSync: true,
		AdapterCommand: func(string, adapters.Manifest) *exec.Cmd {
			return adaptertest.Command(mode.Load().(string), pidDir)
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { sup.Close(context.Background()) })

	srv, err := New(sup, "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	go func() { _ = srv.Serve() }()
	t.Cleanup(func() { _ = srv.Close(context.Background()) })
	return srv, sup, &mode
}

func TestAdapterRoutes(t *testing.T) {
	srv, sup, mode := newAdapterTestServer(t)

	call := func(method, path, body string, want int) []byte {
		t.Helper()
		req, err := http.NewRequestWithContext(t.Context(), method, srv.BaseURL()+path, strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("X-Tray-Token", srv.Token())
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		data, _ := io.ReadAll(resp.Body)
		if resp.StatusCode != want {
			t.Fatalf("%s %s = %d (%s), want %d", method, path, resp.StatusCode, data, want)
		}
		return data
	}
	errorCode := func(data []byte) string {
		t.Helper()
		var body struct {
			Error struct{ Code, Message string }
		}
		if err := json.Unmarshal(data, &body); err != nil || body.Error.Code == "" || body.Error.Message == "" {
			t.Fatalf("not the tray's error body: %s", data)
		}
		return body.Error.Code
	}
	type listing struct {
		Catalog   []json.RawMessage
		Instances []adapters.Instance
	}
	list := func() listing {
		t.Helper()
		var out listing
		if err := json.Unmarshal(call(http.MethodGet, "/api/adapters", "", http.StatusOK), &out); err != nil {
			t.Fatal(err)
		}
		return out
	}

	// The catalog is each adapter.json as written, and nothing runs yet.
	first := list()
	if len(first.Catalog) != 2 || string(first.Catalog[0]) != testManifest || len(first.Instances) != 0 {
		t.Fatalf("initial listing = %s / %+v", first.Catalog, first.Instances)
	}
	if raw := call(http.MethodGet, "/api/adapters", "", http.StatusOK); !bytes.Contains(raw, []byte(`"instances":[]`)) {
		t.Errorf("an empty instance list must be [], got %s", raw)
	}

	const id = "0193a5c2-7b1e-7c3a-9d2f-5e8a4b6c1d20"
	var inst adapters.Instance
	body := call(http.MethodPut, "/api/adapters/instances/"+id, `{"adapterId":"fake"}`, http.StatusOK)
	if err := json.Unmarshal(body, &inst); err != nil {
		t.Fatal(err)
	}
	if inst.InstanceID != id || inst.AdapterID != "fake" || inst.State != adapters.StateRunning ||
		!strings.HasPrefix(inst.BaseURL, "http://127.0.0.1:") || len(inst.Secret) != 64 || inst.Error != "" {
		t.Fatalf("PUT answered %s", body)
	}
	for _, field := range []string{`"instanceId"`, `"adapterId"`, `"state"`, `"baseUrl"`, `"secret"`, `"error":""`} {
		if !bytes.Contains(body, []byte(field)) {
			t.Errorf("PUT answer lacks %s: %s", field, body)
		}
	}

	// Idempotent, and the listing agrees.
	var again adapters.Instance
	_ = json.Unmarshal(call(http.MethodPut, "/api/adapters/instances/"+id, `{"adapterId":"fake"}`, http.StatusOK), &again)
	if again != inst {
		t.Errorf("second PUT = %+v, want %+v", again, inst)
	}
	if got := list().Instances; len(got) != 1 || got[0] != inst {
		t.Errorf("listed instances = %+v, want %+v", got, inst)
	}

	if code := errorCode(call(http.MethodPut, "/api/adapters/instances/"+id, `{"adapterId":"other"}`, http.StatusConflict)); code != "adapter_mismatch" {
		t.Errorf("mismatch code = %q", code)
	}
	if code := errorCode(call(http.MethodPut, "/api/adapters/instances/new", `{"adapterId":"nope"}`, http.StatusNotFound)); code != "adapter_not_found" {
		t.Errorf("unknown adapter code = %q", code)
	}
	if code := errorCode(call(http.MethodPut, "/api/adapters/instances/bad%20id", `{"adapterId":"fake"}`, http.StatusBadRequest)); code != "invalid_instance_id" {
		t.Errorf("bad id code = %q", code)
	}
	if code := errorCode(call(http.MethodPut, "/api/adapters/instances/new", `not json`, http.StatusBadRequest)); code != "invalid_json" {
		t.Errorf("bad body code = %q", code)
	}
	if code := errorCode(call(http.MethodPost, "/api/adapters/instances/absent/restart", "", http.StatusNotFound)); code != "instance_not_found" {
		t.Errorf("restart of unknown instance code = %q", code)
	}
	call(http.MethodGet, "/api/adapters/instances/"+id, "", http.StatusMethodNotAllowed)
	call(http.MethodPost, "/api/adapters", "", http.StatusMethodNotAllowed)
	call(http.MethodGet, "/api/adapters/instances/"+id+"/restart", "", http.StatusMethodNotAllowed)

	// Restart keeps the secret and address.
	var restarted adapters.Instance
	_ = json.Unmarshal(call(http.MethodPost, "/api/adapters/instances/"+id+"/restart", "", http.StatusOK), &restarted)
	if restarted != inst {
		t.Errorf("after restart = %+v, want %+v", restarted, inst)
	}

	// A start that fails answers 502 with the adapter's own reason.
	mode.Store(adaptertest.ModeExit)
	failed := call(http.MethodPut, "/api/adapters/instances/failing", `{"adapterId":"other"}`, http.StatusBadGateway)
	if code := errorCode(failed); code != "adapter_start_failed" || !bytes.Contains(failed, []byte(adaptertest.ExitReason)) {
		t.Errorf("failed start answered %s", failed)
	}
	mode.Store(adaptertest.ModeOK)

	// The secret is in the answers above and nowhere an admin can download.
	diag := call(http.MethodGet, "/api/diagnostics", "", http.StatusOK)
	gz, err := gzip.NewReader(bytes.NewReader(diag))
	if err != nil {
		t.Fatal(err)
	}
	tr := tar.NewReader(gz)
	var bundle bytes.Buffer
	for {
		if _, err := tr.Next(); err != nil {
			break
		}
		_, _ = io.Copy(&bundle, tr)
	}
	if !strings.Contains(bundle.String(), id) || !strings.Contains(bundle.String(), "fake adapter starting with [REDACTED]") {
		t.Errorf("diagnostics should list the instance and its output:\n%s", bundle.String())
	}
	logs := call(http.MethodGet, "/api/logs?source=adapter:fake", "", http.StatusOK)
	if !bytes.Contains(logs, []byte("fake adapter starting with")) {
		t.Errorf("adapter output is not under source adapter:fake: %s", logs)
	}
	if strings.Contains(bundle.String(), inst.Secret) || bytes.Contains(logs, []byte(inst.Secret)) {
		t.Error("the adapter secret leaked into diagnostics or logs")
	}
	logFile, _ := os.ReadFile(filepath.Join(sup.Paths().LogsDir, "squirmy-tray.log"))
	if len(logFile) == 0 || bytes.Contains(logFile, []byte(inst.Secret)) {
		t.Error("the adapter secret leaked into the log file, or the log file is empty")
	}

	// Delete is idempotent and forgets the instance.
	for range 2 {
		if got := string(bytes.TrimSpace(call(http.MethodDelete, "/api/adapters/instances/"+id, "", http.StatusOK))); got != `{"ok":true}` {
			t.Errorf("DELETE answered %s", got)
		}
	}
	call(http.MethodDelete, "/api/adapters/instances/failing", "", http.StatusOK)
	if got := list().Instances; len(got) != 0 {
		t.Errorf("instances after delete = %+v", got)
	}
	stored, _ := os.ReadFile(sup.Paths().AdaptersFile)
	if bytes.Contains(stored, []byte(inst.Secret)) {
		t.Error("the deleted instance's secret is still on disk")
	}

	// None of this touched the server, which was never started.
	if state := sup.Snapshot().State; state != supervisor.StateStopped {
		t.Errorf("supervisor state = %q, want stopped", state)
	}
}

func TestAdapterRoutesNeedAuthAndRefuseCrossOrigin(t *testing.T) {
	srv, sup, _ := newAdapterTestServer(t)
	routes := []struct{ method, path, body string }{
		{http.MethodGet, "/api/adapters", ""},
		{http.MethodPut, "/api/adapters/instances/one", `{"adapterId":"fake"}`},
		{http.MethodPost, "/api/adapters/instances/one/restart", ""},
		{http.MethodDelete, "/api/adapters/instances/one", ""},
	}
	do := func(method, path, body string, header http.Header) int {
		t.Helper()
		req, err := http.NewRequestWithContext(t.Context(), method, srv.BaseURL()+path, strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		for k, v := range header {
			req.Header[k] = v
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		_ = resp.Body.Close()
		return resp.StatusCode
	}
	cookie := "squirmy_tray_token=" + srv.Token()
	for _, r := range routes {
		if got := do(r.method, r.path, r.body, nil); got != http.StatusUnauthorized {
			t.Errorf("%s %s without a token = %d, want 401", r.method, r.path, got)
		}
		if got := do(r.method, r.path, r.body, http.Header{"X-Tray-Token": {"wrong"}}); got != http.StatusUnauthorized {
			t.Errorf("%s %s with a wrong token = %d, want 401", r.method, r.path, got)
		}
		if r.method == http.MethodGet {
			continue
		}
		// A page on another origin riding the browser's cookie.
		for _, h := range []http.Header{
			{"Cookie": {cookie}, "Sec-Fetch-Site": {"cross-site"}},
			{"Cookie": {cookie}, "Origin": {"http://evil.example"}},
		} {
			if got := do(r.method, r.path, r.body, h); got != http.StatusForbidden {
				t.Errorf("%s %s cross-origin = %d, want 403", r.method, r.path, got)
			}
		}
	}
	if got := sup.Adapters().List(); len(got) != 0 {
		t.Errorf("refused requests created instances: %+v", got)
	}
}
