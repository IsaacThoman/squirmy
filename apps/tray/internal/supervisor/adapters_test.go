package supervisor

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"sync/atomic"
	"testing"
	"time"

	"github.com/IsaacThoman/squirmy/apps/tray/internal/adapters"
	"github.com/IsaacThoman/squirmy/apps/tray/internal/adapters/adaptertest"
	"github.com/IsaacThoman/squirmy/apps/tray/internal/config"
	"github.com/IsaacThoman/squirmy/apps/tray/internal/proc"
	"github.com/IsaacThoman/squirmy/apps/tray/internal/runtime"
)

// TestHelperFakeAdapter is the adapter process when this binary is run by the supervisor.
func TestHelperFakeAdapter(_ *testing.T) { adaptertest.RunIfHelper() }

// newAdapterSupervisor is the mock-server supervisor with one adapter, "fake", in its
// runtime. It returns the folder the adapter processes record their PIDs in.
func newAdapterSupervisor(t *testing.T, dataDir string, mode *atomic.Value) (*Supervisor, string) {
	t.Helper()
	adaptersDir := t.TempDir()
	dist := filepath.Join(adaptersDir, "fake", "dist")
	if err := os.MkdirAll(dist, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dist, "main.js"), []byte("// entry\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(adaptersDir, "fake", adapters.ManifestFile), []byte(`{"id":"fake","entry":"dist/main.js"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("SQUIRMY_ADAPTERS_DIR", adaptersDir)

	paths, err := config.ResolvePaths(dataDir, "")
	if err != nil {
		t.Fatal(err)
	}
	cfg := config.DefaultConfig()
	cfg.Onboarded = true
	cfg.ServerPort = freePort(t)
	cfg.DatabaseURL = "postgres://user:secretpass@127.0.0.1:5432/squirmy"
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	pidDir := t.TempDir()
	sup, err := New(Options{
		Paths:         paths,
		AppVersion:    "test-1.0",
		InitialConfig: cfg,
		ReadyTimeout:  10 * time.Second,
		StopTimeout:   5 * time.Second,
		SkipAutoStart: true,
		SkipSleepSync: true,
		CommandFactory: func(c config.Config, _ runtime.Bundle, _ string) (*exec.Cmd, error) {
			cmd := exec.Command(exe, "-test.run=^TestHelperMockServer$")
			cmd.Env = append(os.Environ(),
				"SQUIRMY_MOCK_SERVER_HELPER=1",
				"SQUIRMY_SUPERVISED=1",
				"PORT="+strconv.Itoa(c.ServerPort),
				"GORACE=atexit_sleep_ms=0",
			)
			return cmd, nil
		},
		AdapterCommand: func(string, adapters.Manifest) *exec.Cmd {
			return adaptertest.Command(mode.Load().(string), pidDir)
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { sup.Close(context.Background()) })
	return sup, pidDir
}

func adapterState(sup *Supervisor, id string) adapters.State {
	for _, inst := range sup.Adapters().List() {
		if inst.InstanceID == id {
			return inst.State
		}
	}
	return ""
}

func waitAdapterState(t *testing.T, sup *Supervisor, id string, want adapters.State) {
	t.Helper()
	deadline := time.Now().Add(15 * time.Second)
	for adapterState(sup, id) != want {
		if time.Now().After(deadline) {
			t.Fatalf("adapter instance %s is %q, want %q", id, adapterState(sup, id), want)
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func alivePIDs(pidDir string) []int {
	var out []int
	for _, pid := range adaptertest.PIDs(pidDir) {
		if proc.Alive(pid) {
			out = append(out, pid)
		}
	}
	return out
}

func TestAdaptersFollowTheServicesNotTheServer(t *testing.T) {
	var mode atomic.Value
	mode.Store(adaptertest.ModeOK)
	dataDir := t.TempDir()
	sup, pidDir := newAdapterSupervisor(t, dataDir, &mode)

	if err := sup.Start(context.Background()); err != nil {
		t.Fatalf("Start: %v", err)
	}
	inst, err := sup.Adapters().Ensure(context.Background(), "inst-1", "fake")
	if err != nil {
		t.Fatalf("Ensure: %v", err)
	}
	running := alivePIDs(pidDir)
	if len(running) != 1 {
		t.Fatalf("%d adapter processes, want 1", len(running))
	}

	// Restarting the server leaves the adapter alone.
	if err := sup.Restart(context.Background()); err != nil {
		t.Fatalf("Restart: %v", err)
	}
	if now := alivePIDs(pidDir); len(now) != 1 || now[0] != running[0] || len(adaptertest.PIDs(pidDir)) != 1 {
		t.Fatalf("a server restart restarted the adapter: %v -> %v", running, now)
	}

	// Stopping the services stops it; starting them brings it back unasked.
	if err := sup.Stop(context.Background()); err != nil {
		t.Fatalf("Stop: %v", err)
	}
	if now := alivePIDs(pidDir); len(now) != 0 || adapterState(sup, "inst-1") != adapters.StateStopped {
		t.Fatalf("after Stop: processes %v, state %q", now, adapterState(sup, "inst-1"))
	}
	if err := sup.Start(context.Background()); err != nil {
		t.Fatalf("second Start: %v", err)
	}
	waitAdapterState(t, sup, "inst-1", adapters.StateRunning)
	if got := sup.Adapters().List()[0]; got != inst {
		t.Errorf("after a stop and start = %+v, want %+v", got, inst)
	}

	sup.Close(context.Background())
	if now := alivePIDs(pidDir); len(now) != 0 {
		t.Fatalf("adapter processes survived Close: %v", now)
	}

	// A new tray on the same data folder starts the saved instance with its secret.
	next, nextPIDs := newAdapterSupervisor(t, dataDir, &mode)
	if err := next.Start(context.Background()); err != nil {
		t.Fatalf("Start of a second supervisor: %v", err)
	}
	waitAdapterState(t, next, "inst-1", adapters.StateRunning)
	if got := next.Adapters().List()[0]; got != inst {
		t.Errorf("after a tray restart = %+v, want %+v", got, inst)
	}
	if len(alivePIDs(nextPIDs)) != 1 {
		t.Errorf("the saved instance was not started")
	}
}

func TestBrokenAdapterNeverHoldsUpTheServer(t *testing.T) {
	var mode atomic.Value
	mode.Store(adaptertest.ModeSilent) // never becomes ready
	paths, err := config.ResolvePaths(t.TempDir(), "")
	if err != nil {
		t.Fatal(err)
	}
	saved := `{"instances":[{"instanceId":"inst-1","adapterId":"fake","secret":"` +
		"00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff" + `","port":0},` +
		`{"instanceId":"inst-2","adapterId":"gone","secret":"x","port":0}]}`
	if err := os.WriteFile(paths.AdaptersFile, []byte(saved), 0o600); err != nil {
		t.Fatal(err)
	}
	sup, _ := newAdapterSupervisor(t, paths.DataDir, &mode)

	started := time.Now()
	if err := sup.Start(context.Background()); err != nil {
		t.Fatalf("Start failed because of an adapter: %v", err)
	}
	if took := time.Since(started); took > 8*time.Second {
		t.Errorf("Start took %s with an adapter that never answers", took)
	}
	if snap := sup.Snapshot(); snap.State != StateRunning || snap.LastError != "" {
		t.Fatalf("server state = %q (%q), want running", snap.State, snap.LastError)
	}
	if got := adapterState(sup, "inst-1"); got != adapters.StateStarting {
		t.Errorf("the silent adapter is %q, want starting", got)
	}
	// An instance whose adapter this runtime does not have says so and stays.
	waitAdapterState(t, sup, "inst-2", adapters.StateError)
}
