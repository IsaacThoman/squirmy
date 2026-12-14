package adapters

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	goruntime "runtime"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/IsaacThoman/squirmy/apps/tray/internal/adapters/adaptertest"
	"github.com/IsaacThoman/squirmy/apps/tray/internal/proc"
)

// TestHelperFakeAdapter is the adapter process when this binary is run by the manager.
func TestHelperFakeAdapter(_ *testing.T) { adaptertest.RunIfHelper() }

func writeManifest(t *testing.T, dir, folder, content string) {
	t.Helper()
	adapterDir := filepath.Join(dir, folder)
	if err := os.MkdirAll(filepath.Join(adapterDir, "dist"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(adapterDir, "dist", "main.js"), []byte("// entry\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if content != "" {
		if err := os.WriteFile(filepath.Join(adapterDir, ManifestFile), []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
	}
}

const fakeManifest = `{
  "id": "fake",
  "name": "Fake",
  "summary": "A test adapter.",
  "entry": "dist/main.js",
  "settings": [ { "key": "folder",  "label": "Folder", "type": "folder", "required": true } ]
}`

func TestDiscoverSkipsBadManifests(t *testing.T) {
	dir := t.TempDir()
	writeManifest(t, dir, "fake", fakeManifest)
	writeManifest(t, dir, "no-manifest", "")
	writeManifest(t, dir, "broken-json", `{"id": "broken"`)
	writeManifest(t, dir, "bad-id", `{"id":"Bad_Id","entry":"dist/main.js"}`)
	writeManifest(t, dir, "no-entry", `{"id":"no-entry"}`)
	writeManifest(t, dir, "missing-entry", `{"id":"missing-entry","entry":"dist/absent.js"}`)
	writeManifest(t, dir, "escaping", `{"id":"escaping","entry":"../fake/dist/main.js"}`)
	writeManifest(t, dir, "absolute", `{"id":"absolute","entry":"`+filepath.ToSlash(filepath.Join(dir, "fake", "dist", "main.js"))+`"}`)
	writeManifest(t, dir, "zz-duplicate", `{"id":"fake","entry":"dist/main.js"}`)
	// An entry that is a link to a file outside the adapter folder.
	writeManifest(t, dir, "linked-out", `{"id":"linked-out","entry":"dist/link.js"}`)
	bad := []string{"broken-json", "bad-id", "no-entry", "missing-entry", "escaping", "absolute", "zz-duplicate", "linked-out"}
	if err := os.Symlink(filepath.Join(dir, "fake", "dist", "main.js"), filepath.Join(dir, "linked-out", "dist", "link.js")); err != nil && goruntime.GOOS != "windows" {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "a-file"), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}

	found, problems := Discover(dir)
	if len(found) != 1 || found[0].ID != "fake" {
		t.Fatalf("found = %+v, want only fake", found)
	}
	if found[0].Dir != filepath.Join(dir, "fake") || found[0].EntryPath != filepath.Join(dir, "fake", "dist", "main.js") {
		t.Errorf("paths = %q, %q", found[0].Dir, found[0].EntryPath)
	}
	for _, folder := range bad {
		if !strings.Contains(strings.Join(problems, "\n"), filepath.Join(dir, folder, ManifestFile)) {
			t.Errorf("no problem reported for %s: %q", folder, problems)
		}
	}
	if strings.Contains(strings.Join(problems, "\n"), "no-manifest") {
		t.Errorf("a folder without a manifest is not a problem: %q", problems)
	}

	// The manifest is served as written: every field, settings untouched.
	var got, want map[string]any
	if err := json.Unmarshal(found[0].Raw, &got); err != nil {
		t.Fatal(err)
	}
	_ = json.Unmarshal([]byte(fakeManifest), &want)
	if a, b := mustJSON(t, got), mustJSON(t, want); a != b {
		t.Errorf("raw manifest = %s, want %s", a, b)
	}

	if found, problems := Discover(filepath.Join(dir, "absent")); found != nil || problems != nil {
		t.Errorf("missing folder gave %v, %v", found, problems)
	}
	if found, problems := Discover(""); found != nil || problems != nil {
		t.Errorf("empty folder name gave %v, %v", found, problems)
	}
}

func mustJSON(t *testing.T, v any) string {
	t.Helper()
	data, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

// harness is a manager wired to the fake adapter.
type harness struct {
	t         *testing.T
	stateFile string
	dir       string
	pidDir    string

	mu   sync.Mutex
	mode string
	logs []string
}

func newHarness(t *testing.T) *harness {
	t.Helper()
	h := &harness{t: t, stateFile: filepath.Join(t.TempDir(), "adapters.json"), dir: t.TempDir(), pidDir: t.TempDir(), mode: adaptertest.ModeOK}
	writeManifest(t, h.dir, "fake", fakeManifest)
	writeManifest(t, h.dir, "other", `{"id":"other","entry":"dist/main.js"}`)
	return h
}

func (h *harness) setMode(mode string) {
	h.mu.Lock()
	h.mode = mode
	h.mu.Unlock()
}

func (h *harness) logText() string {
	h.mu.Lock()
	defer h.mu.Unlock()
	return strings.Join(h.logs, "\n")
}

// manager builds a manager with short timings and starts it. It is closed, and
// every process it started checked to be gone, when the test ends.
func (h *harness) manager(change func(*Options)) *Manager {
	h.t.Helper()
	opts := Options{
		StateFile:    h.stateFile,
		ReadyTimeout: 10 * time.Second,
		StopTimeout:  5 * time.Second,
		KillTimeout:  time.Second,
		Backoff:      func(int) time.Duration { return 20 * time.Millisecond },
		Log: func(source, line string) {
			h.mu.Lock()
			h.logs = append(h.logs, "["+source+"] "+line)
			h.mu.Unlock()
		},
		Command: func(_ string, m Manifest) *exec.Cmd {
			h.mu.Lock()
			defer h.mu.Unlock()
			if _, err := os.Stat(m.EntryPath); err != nil {
				h.t.Errorf("entry %s: %v", m.EntryPath, err)
			}
			return adaptertest.Command(h.mode, h.pidDir)
		},
	}
	if change != nil {
		change(&opts)
	}
	m := New(opts)
	m.StartAll("node", h.dir)
	h.t.Cleanup(func() {
		m.Close()
		h.assertNothingRunning()
	})
	return m
}

func (h *harness) assertNothingRunning() {
	h.t.Helper()
	for _, pid := range adaptertest.PIDs(h.pidDir) {
		deadline := time.Now().Add(3 * time.Second)
		for proc.Alive(pid) && time.Now().Before(deadline) {
			time.Sleep(20 * time.Millisecond)
		}
		if proc.Alive(pid) {
			h.t.Errorf("adapter process %d is still running", pid)
		}
	}
}

func capabilitiesStatus(t *testing.T, baseURL, secret string) int {
	t.Helper()
	req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, baseURL+"/capabilities", nil)
	if err != nil {
		t.Fatal(err)
	}
	if secret != "" {
		req.Header.Set("Authorization", "Bearer "+secret)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("GET %s/capabilities: %v", baseURL, err)
	}
	_ = resp.Body.Close()
	return resp.StatusCode
}

func waitFor(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(15 * time.Second)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func instanceOf(t *testing.T, m *Manager, id string) Instance {
	t.Helper()
	for _, inst := range m.List() {
		if inst.InstanceID == id {
			return inst
		}
	}
	t.Fatalf("instance %s not listed", id)
	return Instance{}
}

func portOf(t *testing.T, baseURL string) int {
	t.Helper()
	_, port, err := net.SplitHostPort(strings.TrimPrefix(baseURL, "http://"))
	if err != nil {
		t.Fatalf("base URL %q: %v", baseURL, err)
	}
	n, _ := strconv.Atoi(port)
	return n
}

func TestEnsureStartsAndIsIdempotent(t *testing.T) {
	h := newHarness(t)
	m := h.manager(nil)

	if catalog := m.Catalog(); len(catalog) != 2 {
		t.Fatalf("catalog has %d entries, want 2", len(catalog))
	}

	inst, err := m.Ensure(t.Context(), "inst-1", "fake")
	if err != nil {
		t.Fatalf("Ensure: %v\n%s", err, h.logText())
	}
	if inst.InstanceID != "inst-1" || inst.AdapterID != "fake" || inst.State != StateRunning || inst.Error != "" {
		t.Fatalf("instance = %+v", inst)
	}
	if len(inst.Secret) != 64 || !strings.HasPrefix(inst.BaseURL, "http://127.0.0.1:") {
		t.Fatalf("secret or base URL wrong: %+v", inst)
	}
	if got := capabilitiesStatus(t, inst.BaseURL, inst.Secret); got != http.StatusOK {
		t.Errorf("capabilities with the secret = %d", got)
	}
	if got := capabilitiesStatus(t, inst.BaseURL, ""); got != http.StatusUnauthorized {
		t.Errorf("capabilities without the secret = %d", got)
	}

	again, err := m.Ensure(t.Context(), "inst-1", "fake")
	if err != nil || again != inst {
		t.Fatalf("second Ensure = %+v, %v; want %+v", again, err, inst)
	}
	if pids := adaptertest.PIDs(h.pidDir); len(pids) != 1 {
		t.Errorf("%d processes were started, want 1", len(pids))
	}

	// The file holds the secret, so only the owner may read it.
	st, err := os.Stat(h.stateFile)
	if err != nil {
		t.Fatal(err)
	}
	if goruntime.GOOS != "windows" && st.Mode().Perm() != 0o600 {
		t.Errorf("state file mode = %v, want 0600", st.Mode().Perm())
	}
	// The fake prints its secret. It must not reach the log.
	waitFor(t, "adapter output", func() bool { return strings.Contains(h.logText(), "[adapter:fake] fake adapter starting with") })
	if strings.Contains(h.logText(), inst.Secret) {
		t.Errorf("the secret reached the log:\n%s", h.logText())
	}

	if _, err := m.Ensure(t.Context(), "inst-1", "other"); !errors.Is(err, ErrAdapterMismatch) {
		t.Errorf("other adapter on the same instance: %v, want ErrAdapterMismatch", err)
	}
	if _, err := m.Ensure(t.Context(), "inst-2", "nope"); !errors.Is(err, ErrAdapterNotFound) {
		t.Errorf("unknown adapter: %v, want ErrAdapterNotFound", err)
	}
	if _, err := m.Ensure(t.Context(), "bad id!", "fake"); !errors.Is(err, ErrInvalidInstanceID) {
		t.Errorf("bad instance id: %v, want ErrInvalidInstanceID", err)
	}
	if _, err := m.Restart(t.Context(), "absent"); !errors.Is(err, ErrInstanceNotFound) {
		t.Errorf("restart of an unknown instance: %v, want ErrInstanceNotFound", err)
	}
	if len(m.List()) != 1 {
		t.Errorf("failed calls left instances behind: %+v", m.List())
	}
}

func TestStartFailureReportsReason(t *testing.T) {
	h := newHarness(t)
	h.setMode(adaptertest.ModeExit)
	m := h.manager(func(o *Options) { o.Backoff = func(int) time.Duration { return time.Hour } })

	_, err := m.Ensure(t.Context(), "inst-1", "fake")
	var startErr *StartError
	if !errors.As(err, &startErr) || !strings.Contains(startErr.Reason, adaptertest.ExitReason) {
		t.Fatalf("Ensure error = %v, want a StartError carrying %q", err, adaptertest.ExitReason)
	}
	// It keeps retrying on its own until deleted.
	if inst := instanceOf(t, m, "inst-1"); inst.State != StateStarting || inst.BaseURL != "" || !strings.Contains(inst.Error, adaptertest.ExitReason) {
		t.Errorf("instance after a failed start = %+v", inst)
	}
	if err := m.Delete("inst-1"); err != nil {
		t.Fatal(err)
	}
	if len(m.List()) != 0 {
		t.Errorf("instances after delete: %+v", m.List())
	}
}

func TestStartTimesOutWhenAdapterNeverListens(t *testing.T) {
	h := newHarness(t)
	h.setMode(adaptertest.ModeSilent)
	m := h.manager(func(o *Options) { o.ReadyTimeout = 400 * time.Millisecond })

	_, err := m.Ensure(t.Context(), "inst-1", "fake")
	var startErr *StartError
	if !errors.As(err, &startErr) {
		t.Fatalf("Ensure error = %v, want a StartError", err)
	}
}

func TestCrashRestartsWithBackoffThenError(t *testing.T) {
	h := newHarness(t)
	m := h.manager(func(o *Options) { o.MaxRestarts = 2 })

	inst, err := m.Ensure(t.Context(), "inst-1", "fake")
	if err != nil {
		t.Fatal(err)
	}
	firstPID := adaptertest.PIDs(h.pidDir)

	// One crash: it comes back by itself, with the same secret and port.
	h.setMode(adaptertest.ModeCrash)
	if _, err := m.Restart(t.Context(), "inst-1"); err != nil {
		t.Fatal(err)
	}
	h.setMode(adaptertest.ModeOK)
	waitFor(t, "the restart after a crash", func() bool {
		return len(adaptertest.PIDs(h.pidDir)) >= 3 && instanceOf(t, m, "inst-1").State == StateRunning
	})
	back := instanceOf(t, m, "inst-1")
	if back.Secret != inst.Secret || back.BaseURL != inst.BaseURL || back.Error != "" {
		t.Errorf("after the crash = %+v, want the same secret and address as %+v", back, inst)
	}
	if got := capabilitiesStatus(t, back.BaseURL, back.Secret); got != http.StatusOK {
		t.Errorf("capabilities after the crash = %d", got)
	}
	if len(firstPID) != 1 || proc.Alive(firstPID[0]) {
		t.Errorf("the first process should be gone")
	}

	// Crashing every time: after MaxRestarts it is left in error with the reason.
	h.setMode(adaptertest.ModeCrash)
	if _, err := m.Restart(t.Context(), "inst-1"); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "the error state", func() bool { return instanceOf(t, m, "inst-1").State == StateError })
	failed := instanceOf(t, m, "inst-1")
	if failed.BaseURL != "" || !strings.Contains(failed.Error, "exited unexpectedly") || !strings.Contains(failed.Error, "fake adapter: crashing") {
		t.Errorf("instance in error = %+v", failed)
	}
	started := len(adaptertest.PIDs(h.pidDir))
	time.Sleep(200 * time.Millisecond)
	if now := len(adaptertest.PIDs(h.pidDir)); now != started {
		t.Errorf("it kept restarting after giving up (%d -> %d processes)", started, now)
	}
	// Starting the services again does not count as restarting it by hand.
	m.StartAll("node", h.dir)
	time.Sleep(100 * time.Millisecond)
	if instanceOf(t, m, "inst-1").State != StateError {
		t.Errorf("StartAll revived an instance that was left in error")
	}

	// Restarting by hand brings it back.
	h.setMode(adaptertest.ModeOK)
	revived, err := m.Restart(t.Context(), "inst-1")
	if err != nil || revived.State != StateRunning || revived.Error != "" {
		t.Fatalf("Restart after error = %+v, %v", revived, err)
	}
}

func TestSecretAndPortSurviveManagerRestart(t *testing.T) {
	h := newHarness(t)
	first := h.manager(nil)
	a, err := first.Ensure(t.Context(), "inst-a", "fake")
	if err != nil {
		t.Fatal(err)
	}
	b, err := first.Ensure(t.Context(), "inst-b", "other")
	if err != nil {
		t.Fatal(err)
	}
	first.Close()
	h.assertNothingRunning()
	for _, inst := range first.List() {
		if inst.State != StateStopped || inst.BaseURL != "" {
			t.Errorf("after Close: %+v", inst)
		}
	}
	if _, err := first.Ensure(t.Context(), "inst-a", "fake"); !errors.Is(err, ErrClosed) {
		t.Errorf("Ensure on a closed manager: %v, want ErrClosed", err)
	}

	// Take inst-b's port so it has to move.
	ln, err := net.Listen("tcp4", strings.TrimPrefix(b.BaseURL, "http://"))
	if err != nil {
		t.Fatalf("could not take the port back: %v", err)
	}
	defer ln.Close()

	second := h.manager(nil)
	waitFor(t, "both instances to start again", func() bool {
		return instanceOf(t, second, "inst-a").State == StateRunning && instanceOf(t, second, "inst-b").State == StateRunning
	})
	a2, b2 := instanceOf(t, second, "inst-a"), instanceOf(t, second, "inst-b")
	if a2 != a {
		t.Errorf("inst-a = %+v, want it unchanged from %+v", a2, a)
	}
	if b2.Secret != b.Secret || b2.BaseURL == b.BaseURL {
		t.Errorf("inst-b = %+v, want the same secret on a new port (was %+v)", b2, b)
	}
	if got := capabilitiesStatus(t, b2.BaseURL, b2.Secret); got != http.StatusOK {
		t.Errorf("capabilities on the new port = %d", got)
	}

	// The new port is the preferred one from now on.
	var saved storedFile
	data, err := os.ReadFile(h.stateFile)
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(data, &saved); err != nil {
		t.Fatal(err)
	}
	if len(saved.Instances) != 2 || saved.Instances[1].InstanceID != "inst-b" || saved.Instances[1].Port != portOf(t, b2.BaseURL) {
		t.Errorf("saved instances = %+v", saved.Instances)
	}

	// Deleting forgets the secret and port: the id gets new ones.
	if err := second.Delete("inst-a"); err != nil {
		t.Fatal(err)
	}
	if err := second.Delete("inst-a"); err != nil {
		t.Fatalf("second delete: %v", err)
	}
	data, _ = os.ReadFile(h.stateFile)
	if strings.Contains(string(data), a.Secret) || strings.Contains(string(data), "inst-a") {
		t.Errorf("deleted instance is still in the file: %s", data)
	}
	fresh, err := second.Ensure(t.Context(), "inst-a", "fake")
	if err != nil {
		t.Fatal(err)
	}
	if fresh.Secret == a.Secret {
		t.Errorf("a recreated instance got the old secret")
	}
}

func TestCleanShutdownAndKillFallback(t *testing.T) {
	h := newHarness(t)
	m := h.manager(func(o *Options) {
		o.StopTimeout = 300 * time.Millisecond
		o.KillTimeout = 300 * time.Millisecond
	})

	if _, err := m.Ensure(t.Context(), "polite", "fake"); err != nil {
		t.Fatal(err)
	}
	h.setMode(adaptertest.ModeStubborn)
	if _, err := m.Ensure(t.Context(), "stubborn", "other"); err != nil {
		t.Fatal(err)
	}

	m.StopAll()
	h.assertNothingRunning()
	logs := h.logText()
	if !strings.Contains(logs, "[adapter:fake] fake adapter: clean shutdown") {
		t.Errorf("the polite adapter was not shut down through stdin:\n%s", logs)
	}
	if !strings.Contains(logs, "adapter other (instance stubborn) did not exit within") {
		t.Errorf("the stubborn adapter was not terminated:\n%s", logs)
	}
	if strings.Contains(logs, "adapter fake (instance polite) did not exit within") {
		t.Errorf("the polite adapter was terminated instead of asked:\n%s", logs)
	}
	for _, inst := range m.List() {
		if inst.State != StateStopped {
			t.Errorf("after StopAll: %+v", inst)
		}
	}

	// Starting the services again brings both back.
	h.setMode(adaptertest.ModeOK)
	m.StartAll("node", h.dir)
	waitFor(t, "both to start again", func() bool {
		return instanceOf(t, m, "polite").State == StateRunning && instanceOf(t, m, "stubborn").State == StateRunning
	})
}

func TestRuntimeSwitchRestartsOnNewAdapterCode(t *testing.T) {
	h := newHarness(t)
	var mu sync.Mutex
	var entries []string
	m := h.manager(func(o *Options) {
		o.Command = func(_ string, manifest Manifest) *exec.Cmd {
			mu.Lock()
			entries = append(entries, manifest.EntryPath)
			mu.Unlock()
			return adaptertest.Command(adaptertest.ModeOK, h.pidDir)
		}
	})
	before, err := m.Ensure(t.Context(), "inst-1", "fake")
	if err != nil {
		t.Fatal(err)
	}

	// A new runtime version: the same adapters in another folder, and one removed.
	next := t.TempDir()
	writeManifest(t, next, "fake", fakeManifest)
	if _, err := m.Ensure(t.Context(), "inst-2", "other"); err != nil {
		t.Fatal(err)
	}
	m.StartAll("node", next)

	wantEntry := filepath.Join(next, "fake", "dist", "main.js")
	waitFor(t, "the instance to run the new runtime's code", func() bool {
		mu.Lock()
		defer mu.Unlock()
		return len(entries) > 0 && entries[len(entries)-1] == wantEntry && instanceOf(t, m, "inst-1").State == StateRunning
	})
	after := instanceOf(t, m, "inst-1")
	if after.Secret != before.Secret || after.BaseURL != before.BaseURL {
		t.Errorf("after the switch = %+v, want the same secret and address as %+v", after, before)
	}
	waitFor(t, "the removed adapter's instance to report it", func() bool {
		inst := instanceOf(t, m, "inst-2")
		return inst.State == StateError && strings.Contains(inst.Error, "not part of this Squirmy runtime")
	})
	if len(m.Catalog()) != 1 {
		t.Errorf("catalog = %d entries, want 1", len(m.Catalog()))
	}
}

func TestReloadFollowsTheFile(t *testing.T) {
	h := newHarness(t)
	m := h.manager(nil)
	kept, err := m.Ensure(t.Context(), "kept", "fake")
	if err != nil {
		t.Fatal(err)
	}
	snapshot, err := os.ReadFile(h.stateFile)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := m.Ensure(t.Context(), "later", "other"); err != nil {
		t.Fatal(err)
	}

	// A restore puts an older file back.
	if err := os.WriteFile(h.stateFile, snapshot, 0o600); err != nil {
		t.Fatal(err)
	}
	m.Reload()
	h.assertNothingRunning()
	m.StartAll("node", h.dir)
	waitFor(t, "the kept instance", func() bool {
		list := m.List()
		return len(list) == 1 && list[0].State == StateRunning
	})
	if got := instanceOf(t, m, "kept"); got != kept {
		t.Errorf("after reload = %+v, want %+v", got, kept)
	}

	// A file that cannot be read as JSON is ignored, not fatal.
	if err := os.WriteFile(h.stateFile, []byte("{nope"), 0o600); err != nil {
		t.Fatal(err)
	}
	m.Reload()
	if len(m.List()) != 0 {
		t.Errorf("instances from a broken file: %+v", m.List())
	}
}

func TestEnsureCanBeCancelled(t *testing.T) {
	h := newHarness(t)
	h.setMode(adaptertest.ModeSilent)
	m := h.manager(nil)
	ctx, cancel := context.WithTimeout(t.Context(), 200*time.Millisecond)
	defer cancel()
	if _, err := m.Ensure(ctx, "inst-1", "fake"); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("Ensure = %v, want the context's error", err)
	}
}
