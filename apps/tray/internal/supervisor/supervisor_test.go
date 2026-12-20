package supervisor

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	goruntime "runtime"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/IsaacThoman/squirmy/apps/tray/internal/config"
	"github.com/IsaacThoman/squirmy/apps/tray/internal/proc"
	"github.com/IsaacThoman/squirmy/apps/tray/internal/runtime"
)

// TestHelperMockServer acts as a lightweight stand-in for Node when invoked as a child process.
func TestHelperMockServer(t *testing.T) {
	if os.Getenv("SQUIRMY_MOCK_SERVER_HELPER") != "1" {
		return
	}
	if os.Getenv("SQUIRMY_MOCK_SERVER_EXIT_IMMEDIATELY") == "1" {
		fmt.Fprintln(os.Stderr, "mock squirmy simulated startup crash")
		os.Exit(1)
	}
	if os.Getenv("SQUIRMY_MOCK_SERVER_HANG_IMPORT") == "1" {
		// Simulate Node stuck in ESM module import before watchSupervisor is attached
		// to stdin and before the HTTP port is bound.
		time.Sleep(2 * time.Minute)
		os.Exit(0)
	}
	port := os.Getenv("PORT")
	if os.Getenv("SQUIRMY_SUPERVISED") != "1" {
		fmt.Fprintln(os.Stderr, "missing SQUIRMY_SUPERVISED=1")
		os.Exit(2)
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/ready", func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"status":"ready"}`))
	})
	mux.HandleFunc("/health", func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"status":"ok","service":"squirmy"}`))
	})
	mux.HandleFunc("/api/v1/setup/status", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"setupRequired":true}`))
	})

	srv := &http.Server{Addr: "127.0.0.1:" + port, Handler: mux}
	go func() {
		fmt.Println("mock squirmy listening on port", port)
		_ = srv.ListenAndServe()
	}()

	// Wait for supervised "shutdown\n" on stdin.
	scanner := bufio.NewScanner(os.Stdin)
	for scanner.Scan() {
		if strings.TrimSpace(scanner.Text()) == "shutdown" {
			fmt.Println("mock squirmy received graceful stdin shutdown")
			ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
			_ = srv.Shutdown(ctx)
			cancel()
			os.Exit(0)
		}
	}
	os.Exit(0)
}

func freePort(t *testing.T) int {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen free port: %v", err)
	}
	port := ln.Addr().(*net.TCPAddr).Port
	_ = ln.Close()
	return port
}

func newMockSupervisor(t *testing.T, embedded bool) *Supervisor {
	t.Helper()
	paths, err := config.ResolvePaths(t.TempDir(), "")
	if err != nil {
		t.Fatalf("ResolvePaths: %v", err)
	}

	cfg := config.DefaultConfig()
	cfg.Onboarded = true
	cfg.ServerPort = freePort(t)
	if embedded {
		cfg.PGPort = freePort(t)
	} else {
		cfg.DatabaseURL = "postgres://user:secretpass@127.0.0.1:5432/squirmy"
	}

	exe, err := os.Executable()
	if err != nil {
		t.Fatalf("os.Executable: %v", err)
	}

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
	})
	if err != nil {
		t.Fatalf("supervisor.New: %v", err)
	}
	t.Cleanup(func() { sup.Close(context.Background()) })
	return sup
}

func TestSupervisorLifecycleAndGracefulShutdown(t *testing.T) {
	sup := newMockSupervisor(t, false)
	sub := sup.Subscribe()
	defer sup.Unsubscribe(sub)

	if snap := sup.Snapshot(); snap.State != StateStopped {
		t.Fatalf("initial state = %q, want stopped", snap.State)
	}

	if err := sup.Start(context.Background()); err != nil {
		t.Fatalf("Start failed: %v", err)
	}

	snap := sup.Snapshot()
	if snap.State != StateRunning {
		t.Fatalf("state after Start = %q, want running", snap.State)
	}

	// Wait briefly for background setup status probe.
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if sup.Snapshot().SetupRequired {
			break
		}
		time.Sleep(50 * time.Millisecond)
	}
	if !sup.Snapshot().SetupRequired {
		t.Fatal("expected SetupRequired=true from mock /api/v1/setup/status")
	}

	if err := sup.Stop(context.Background()); err != nil {
		t.Fatalf("Stop failed: %v", err)
	}
	if snap := sup.Snapshot(); snap.State != StateStopped {
		t.Fatalf("state after Stop = %q, want stopped", snap.State)
	}

	// Verify graceful stdin shutdown message was captured in server logs.
	foundShutdown := false
	for _, entry := range sup.Logs().List("server", 100) {
		if strings.Contains(entry.Message, "graceful stdin shutdown") {
			foundShutdown = true
			break
		}
	}
	if !foundShutdown {
		t.Fatalf("expected graceful stdin shutdown log entry, got %+v", sup.Logs().List("server", 50))
	}
}

func waitForState(t *testing.T, sub <-chan Snapshot, state State) Snapshot {
	t.Helper()
	timer := time.NewTimer(10 * time.Second)
	defer timer.Stop()
	for {
		select {
		case snap := <-sub:
			if snap.State == state {
				return snap
			}
		case <-timer.C:
			t.Fatalf("supervisor never reached state %q", state)
		}
	}
}

func serverProcess(sup *Supervisor) *proc.Process {
	sup.mu.Lock()
	defer sup.mu.Unlock()
	return sup.serverProc
}

func TestCrashBackoffSurvivesAutomaticRestart(t *testing.T) {
	sup := newMockSupervisor(t, false)
	sub := sup.Subscribe()
	defer sup.Unsubscribe(sub)
	if err := sup.Start(t.Context()); err != nil {
		t.Fatal(err)
	}
	waitForState(t, sub, StateRunning)

	for i, backoff := range []string{"1s", "2s", "1s"} {
		if err := serverProcess(sup).Kill(); err != nil {
			t.Fatal(err)
		}
		crashed := waitForState(t, sub, StateStartingServer)
		if !strings.Contains(crashed.LastError, "restarting in "+backoff) {
			t.Fatalf("expected %s backoff, got %q", backoff, crashed.LastError)
		}
		if i < 2 {
			waitForState(t, sub, StateRunning)
		}
		if i == 1 {
			sup.mu.Lock()
			healthySince := time.Now().Add(-time.Minute)
			sup.startedAt = &healthySince
			sup.mu.Unlock()
		}
	}
}

func TestStartRejectsAnOccupiedServerPort(t *testing.T) {
	sup := newMockSupervisor(t, false)
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	sup.cfg.ServerPort = listener.Addr().(*net.TCPAddr).Port
	if err := sup.Start(t.Context()); err == nil || !strings.Contains(err.Error(), "server cannot listen") {
		t.Fatalf("Start with an occupied port returned %v", err)
	}
}

func TestSupervisorRecoversWhenEmbeddedPostgresExits(t *testing.T) {
	if goruntime.GOOS == "windows" {
		t.Skip("fixture PostgreSQL tools are shell scripts")
	}
	dir := t.TempDir()
	for name, script := range map[string]string{
		"initdb":     "echo 17 > \"$2/PG_VERSION\"",
		"pg_isready": "exit 0",
		"pg_ctl":     "exit 0",
		"postgres":   "exec sleep 120",
		"psql":       "echo 1",
	} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte("#!/bin/sh\n"+script+"\n"), 0o700); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("SQUIRMY_PG_BIN_DIR", dir)
	sup := newMockSupervisor(t, true)
	sub := sup.Subscribe()
	defer sup.Unsubscribe(sub)
	if err := sup.Start(t.Context()); err != nil {
		t.Fatal(err)
	}
	waitForState(t, sub, StateRunning)
	oldPG, oldServer := sup.pg.Process(), serverProcess(sup)
	if err := oldPG.Kill(); err != nil {
		t.Fatal(err)
	}

	crashed := waitForState(t, sub, StateStartingServer)
	if crashed.PostgresRunning || crashed.StartedAt != nil || !strings.Contains(crashed.LastError, "embedded PostgreSQL exited unexpectedly") {
		t.Fatalf("unexpected state after Postgres exit: %+v", crashed)
	}
	running := waitForState(t, sub, StateRunning)
	if !running.PostgresRunning || sup.pg.Process() == oldPG || serverProcess(sup) == oldServer {
		t.Fatalf("expected replacement Postgres and server processes, got %+v", running)
	}
	select {
	case <-oldServer.Done():
	default:
		t.Fatal("previous server is still running")
	}
}

func TestWaitServerReadyChecksSquirmyIdentity(t *testing.T) {
	for _, tc := range []struct {
		name, ready, health string
		wantReady           bool
	}{
		{"generic 200", "OK", "OK", false},
		{"other service", `{"status":"ready"}`, `{"status":"ok","service":"other"}`, false},
		{"Squirmy still starting", `{"status":"unavailable"}`, `{"status":"ok","service":"squirmy"}`, false},
		{"Squirmy ready", `{"status":"ready"}`, `{"status":"ok","service":"squirmy"}`, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			mux := http.NewServeMux()
			mux.HandleFunc("/ready", func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte(tc.ready)) })
			mux.HandleFunc("/health", func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte(tc.health)) })
			server := httptest.NewServer(mux)
			defer server.Close()
			sup := &Supervisor{httpClient: server.Client(), readyTimeout: 250 * time.Millisecond}
			port := server.Listener.Addr().(*net.TCPAddr).Port
			if err := sup.waitServerReady(t.Context(), port, nil, nil); (err == nil) != tc.wantReady {
				t.Fatalf("waitServerReady error = %v, want ready = %t", err, tc.wantReady)
			}
		})
	}
}

func TestBuildNodeCommandInjectsSupervisorCredentials(t *testing.T) {
	tmp := t.TempDir()
	paths, err := config.ResolvePaths(tmp, "")
	if err != nil {
		t.Fatalf("ResolvePaths: %v", err)
	}

	fakeNode := filepath.Join(tmp, "node")
	fakeMain := filepath.Join(tmp, "main.js")
	if err := os.WriteFile(fakeNode, []byte("#!/bin/sh\n"), 0o700); err != nil {
		t.Fatalf("write fake node: %v", err)
	}
	if err := os.WriteFile(fakeMain, []byte("console.log('ok')\n"), 0o600); err != nil {
		t.Fatalf("write fake main: %v", err)
	}
	bundle := runtime.Bundle{
		Node:       fakeNode,
		ServerMain: fakeMain,
		Version:    "1.2.3",
	}

	cfg := config.DefaultConfig()
	sup, err := New(Options{
		Paths:         paths,
		AppVersion:    "1.2.3",
		InitialConfig: cfg,
		SkipAutoStart: true,
		SkipSleepSync: true,
	})
	if err != nil {
		t.Fatalf("supervisor.New: %v", err)
	}
	defer sup.Close(context.Background())

	findEnv := func(env []string, key string) (string, bool) {
		prefix := key + "="
		for _, kv := range env {
			if strings.HasPrefix(kv, prefix) {
				return strings.TrimPrefix(kv, prefix), true
			}
		}
		return "", false
	}

	// Without SetControlEndpoint, supervisor credentials must not be injected.
	cmd, err := sup.buildNodeCommand(cfg, bundle, "postgres://127.0.0.1:54329/squirmy")
	if err != nil {
		t.Fatalf("buildNodeCommand without control endpoint: %v", err)
	}
	if _, ok := findEnv(cmd.Env, "SQUIRMY_SUPERVISOR_URL"); ok {
		t.Fatal("unexpected SQUIRMY_SUPERVISOR_URL before SetControlEndpoint")
	}
	if _, ok := findEnv(cmd.Env, "SQUIRMY_SUPERVISOR_TOKEN"); ok {
		t.Fatal("unexpected SQUIRMY_SUPERVISOR_TOKEN before SetControlEndpoint")
	}

	// With SetControlEndpoint, both env vars must be injected cleanly.
	sup.SetControlEndpoint("http://127.0.0.1:51234/", "tray-secret-token")
	cmd, err = sup.buildNodeCommand(cfg, bundle, "postgres://127.0.0.1:54329/squirmy")
	if err != nil {
		t.Fatalf("buildNodeCommand with control endpoint: %v", err)
	}
	if got, ok := findEnv(cmd.Env, "SQUIRMY_SUPERVISOR_URL"); !ok || got != "http://127.0.0.1:51234" {
		t.Fatalf("SQUIRMY_SUPERVISOR_URL = %q (ok=%v), want http://127.0.0.1:51234", got, ok)
	}
	if got, ok := findEnv(cmd.Env, "SQUIRMY_SUPERVISOR_TOKEN"); !ok || got != "tray-secret-token" {
		t.Fatalf("SQUIRMY_SUPERVISOR_TOKEN = %q (ok=%v), want tray-secret-token", got, ok)
	}
}

func TestRedactSecrets(t *testing.T) {
	in := `DATABASE_URL=postgres://squirmy:topsecret123@127.0.0.1:54329/squirmy Authorization: Bearer abc.def.ghi token=my-secret-token`
	out := Redact(in)
	for _, leak := range []string{"topsecret123", "abc.def.ghi", "my-secret-token"} {
		if strings.Contains(out, leak) {
			t.Fatalf("Redact leaked %q in %q", leak, out)
		}
	}
	if !strings.Contains(out, "postgres://squirmy:[REDACTED]@127.0.0.1:54329/squirmy") {
		t.Fatalf("unexpected redacted DSN output: %q", out)
	}
}

func newIdleSupervisor(t *testing.T, cfg config.Config) *Supervisor {
	t.Helper()
	paths, err := config.ResolvePaths(t.TempDir(), "")
	if err != nil {
		t.Fatalf("ResolvePaths: %v", err)
	}
	sup, err := New(Options{
		Paths:         paths,
		AppVersion:    "1.2.3",
		InitialConfig: cfg,
		SkipAutoStart: true,
		SkipSleepSync: true,
	})
	if err != nil {
		t.Fatalf("supervisor.New: %v", err)
	}
	t.Cleanup(func() { sup.Close(context.Background()) })
	return sup
}

func TestServerStaysOnLoopbackUntilSetupFinishes(t *testing.T) {
	cfg := config.DefaultConfig()
	cfg.BindLAN = true
	cfg.LANDiscovery = true
	sup := newIdleSupervisor(t, cfg)

	tmp := t.TempDir()
	bundle := runtime.Bundle{Node: filepath.Join(tmp, "node"), ServerMain: filepath.Join(tmp, "main.js")}
	for _, f := range []string{bundle.Node, bundle.ServerMain} {
		if err := os.WriteFile(f, []byte("#!/bin/sh\n"), 0o700); err != nil {
			t.Fatal(err)
		}
	}
	envOf := func() map[string]string {
		cmd, err := sup.buildNodeCommand(cfg, bundle, "postgres://127.0.0.1:1/squirmy")
		if err != nil {
			t.Fatal(err)
		}
		out := map[string]string{}
		for _, kv := range cmd.Env {
			if k, v, ok := strings.Cut(kv, "="); ok {
				out[k] = v
			}
		}
		return out
	}

	env := envOf()
	if env["HOST"] != "127.0.0.1" || env["SQUIRMY_LAN_DISCOVERY"] != "false" {
		t.Fatalf("before setup: HOST=%q discovery=%q; want loopback and no discovery", env["HOST"], env["SQUIRMY_LAN_DISCOVERY"])
	}
	if err := os.WriteFile(sup.setupMarkerPath(), []byte("1\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	env = envOf()
	if env["HOST"] != "0.0.0.0" || env["SQUIRMY_LAN_DISCOVERY"] != "true" {
		t.Fatalf("after setup: HOST=%q discovery=%q; want the network and discovery", env["HOST"], env["SQUIRMY_LAN_DISCOVERY"])
	}
}

func TestOnlyOneRestoreAtATime(t *testing.T) {
	sup := newIdleSupervisor(t, config.DefaultConfig())
	if err := sup.BeginRestore(); err != nil {
		t.Fatal(err)
	}
	if err := sup.BeginRestore(); !errors.Is(err, ErrRestoreInProgress) {
		t.Fatalf("second BeginRestore = %v, want ErrRestoreInProgress", err)
	}
	sup.EndRestore()
	if err := sup.BeginRestore(); err != nil {
		t.Fatalf("BeginRestore after EndRestore = %v", err)
	}
	sup.EndRestore()
}

func TestAsyncDiskUsageRefreshAndWalkDir(t *testing.T) {
	sup := newIdleSupervisor(t, config.DefaultConfig())
	paths := sup.Paths()

	writeFile := func(path string, n int) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, make([]byte, n), 0o600); err != nil {
			t.Fatal(err)
		}
	}

	writeFile(filepath.Join(paths.PGDataDir, "nested", "db.dat"), 120)
	writeFile(filepath.Join(paths.ServerData, "transcodes", "sub", "track.opus"), 230)
	writeFile(filepath.Join(paths.ServerData, "art", "cover.jpg"), 40)
	writeFile(filepath.Join(paths.ServerData, "assets", "icon.png"), 60)
	writeFile(filepath.Join(paths.BackupsDir, "b1.tar.gz"), 350)

	want := DiskUsage{
		DatabaseBytes:   120,
		TranscodesBytes: 230,
		ArtworkBytes:    100,
		BackupsBytes:    350,
		TotalBytes:      800,
	}
	if got := ComputeDiskUsage(paths); got != want {
		t.Fatalf("ComputeDiskUsage = %+v, want %+v", got, want)
	}

	// Trigger non-blocking async refresh and wait for cached Snapshot to reflect updated totals.
	_ = sup.SnapshotWithDisk()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if sup.Snapshot().DiskUsage == want {
			return
		}
		time.Sleep(15 * time.Millisecond)
	}
	t.Fatalf("async disk usage cache did not converge: got %+v, want %+v", sup.Snapshot().DiskUsage, want)
}

func TestDefaultReadyTimeout(t *testing.T) {
	sup := newIdleSupervisor(t, config.DefaultConfig())
	want := defaultReadyTimeoutUnix
	if goruntime.GOOS == "windows" {
		want = defaultReadyTimeoutWindows
	}
	if sup.readyTimeout != want {
		t.Fatalf("default readyTimeout = %s, want %s", sup.readyTimeout, want)
	}
	if defaultReadyTimeoutWindows < 180*time.Second {
		t.Fatalf("Windows default readyTimeout = %s, want >= 180s", defaultReadyTimeoutWindows)
	}
}

func TestWaitServerReadyFailsFastOnEarlyExit(t *testing.T) {
	paths, err := config.ResolvePaths(t.TempDir(), "")
	if err != nil {
		t.Fatalf("ResolvePaths: %v", err)
	}
	cfg := config.DefaultConfig()
	cfg.Onboarded = true
	cfg.ServerPort = freePort(t)
	cfg.DatabaseURL = "postgres://user:secretpass@127.0.0.1:5432/squirmy"

	exe, err := os.Executable()
	if err != nil {
		t.Fatalf("os.Executable: %v", err)
	}
	sup, err := New(Options{
		Paths:         paths,
		AppVersion:    "test-1.0",
		InitialConfig: cfg,
		ReadyTimeout:  30 * time.Second,
		StopTimeout:   5 * time.Second,
		SkipAutoStart: true,
		SkipSleepSync: true,
		CommandFactory: func(c config.Config, _ runtime.Bundle, _ string) (*exec.Cmd, error) {
			cmd := exec.Command(exe, "-test.run=^TestHelperMockServer$")
			cmd.Env = append(os.Environ(),
				"SQUIRMY_MOCK_SERVER_HELPER=1",
				"SQUIRMY_MOCK_SERVER_EXIT_IMMEDIATELY=1",
				"SQUIRMY_SUPERVISED=1",
				"PORT="+strconv.Itoa(c.ServerPort),
				"GORACE=atexit_sleep_ms=0",
			)
			return cmd, nil
		},
	})
	if err != nil {
		t.Fatalf("supervisor.New: %v", err)
	}
	defer sup.Close(context.Background())

	start := time.Now()
	err = sup.Start(context.Background())
	elapsed := time.Since(start)
	if err == nil || !strings.Contains(err.Error(), "server exited before becoming ready") {
		t.Fatalf("Start error = %v, want early exit error", err)
	}
	if elapsed > 5*time.Second {
		t.Fatalf("early exit took %s, expected fail-fast well below ReadyTimeout", elapsed)
	}
}

func TestCloseIsIdempotentAndStopsEmbeddedPostgresAfterSignalCancel(t *testing.T) {
	if goruntime.GOOS == "windows" {
		t.Skip("fixture PostgreSQL tools are shell scripts")
	}
	binDir := t.TempDir()
	pgStopMarker := filepath.Join(t.TempDir(), "pg_ctl_stopped")
	for name, script := range map[string]string{
		"initdb":     "echo 17 > \"$2/PG_VERSION\"",
		"pg_isready": "exit 0",
		"pg_ctl":     "touch \"" + pgStopMarker + "\"\nexit 0",
		"postgres":   "exec sleep 120",
		"psql":       "echo 1",
	} {
		if err := os.WriteFile(filepath.Join(binDir, name), []byte("#!/bin/sh\n"+script+"\n"), 0o700); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("SQUIRMY_PG_BIN_DIR", binDir)

	sup := newMockSupervisor(t, true)
	if err := sup.Start(context.Background()); err != nil {
		t.Fatalf("Start: %v", err)
	}
	pgProc := sup.pg.Process()
	srvProc := serverProcess(sup)
	if pgProc == nil || srvProc == nil {
		t.Fatalf("expected both postgres and server processes running")
	}

	// Simulate Close invoked concurrently with an already-canceled signal context
	// (e.g., OnQuit and deferred shutdown racing on SIGTERM).
	canceled, cancel := context.WithCancel(context.Background())
	cancel()

	var wg sync.WaitGroup
	for range 3 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			sup.Close(canceled)
		}()
	}
	wg.Wait()
	// Repeated sequential Close must also be a clean no-op.
	sup.Close(context.Background())

	if _, err := os.Stat(pgStopMarker); err != nil {
		t.Fatalf("expected pg_ctl fast shutdown to run despite canceled context: %v", err)
	}
	select {
	case <-srvProc.Done():
	default:
		t.Fatal("server process still running after Close")
	}
	select {
	case <-pgProc.Done():
	default:
		t.Fatal("embedded postgres process still running after Close")
	}
	if snap := sup.Snapshot(); snap.State != StateStopped || snap.PostgresRunning {
		t.Fatalf("post-Close snapshot = %+v, want stopped and postgres not running", snap)
	}
	if err := sup.Start(context.Background()); !errors.Is(err, ErrClosed) {
		t.Fatalf("Start after Close = %v, want ErrClosed", err)
	}
}

func TestCloseAbortsInFlightImportPhaseStartupAndStopsPostgres(t *testing.T) {
	if goruntime.GOOS == "windows" {
		t.Skip("fixture PostgreSQL tools are shell scripts")
	}
	binDir := t.TempDir()
	for name, script := range map[string]string{
		"initdb":     "echo 17 > \"$2/PG_VERSION\"",
		"pg_isready": "exit 0",
		"pg_ctl":     "exit 0",
		"postgres":   "exec sleep 120",
		"psql":       "echo 1",
	} {
		if err := os.WriteFile(filepath.Join(binDir, name), []byte("#!/bin/sh\n"+script+"\n"), 0o700); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("SQUIRMY_PG_BIN_DIR", binDir)

	paths, err := config.ResolvePaths(t.TempDir(), "")
	if err != nil {
		t.Fatalf("ResolvePaths: %v", err)
	}
	cfg := config.DefaultConfig()
	cfg.Onboarded = true
	cfg.ServerPort = freePort(t)
	cfg.PGPort = freePort(t)

	exe, err := os.Executable()
	if err != nil {
		t.Fatalf("os.Executable: %v", err)
	}
	sup, err := New(Options{
		Paths:         paths,
		AppVersion:    "test-1.0",
		InitialConfig: cfg,
		ReadyTimeout:  30 * time.Second,
		StopTimeout:   200 * time.Millisecond,
		SkipAutoStart: true,
		SkipSleepSync: true,
		CommandFactory: func(c config.Config, _ runtime.Bundle, _ string) (*exec.Cmd, error) {
			cmd := exec.Command(exe, "-test.run=^TestHelperMockServer$")
			cmd.Env = append(os.Environ(),
				"SQUIRMY_MOCK_SERVER_HELPER=1",
				"SQUIRMY_MOCK_SERVER_HANG_IMPORT=1",
				"SQUIRMY_SUPERVISED=1",
				"PORT="+strconv.Itoa(c.ServerPort),
				"GORACE=atexit_sleep_ms=0",
			)
			return cmd, nil
		},
	})
	if err != nil {
		t.Fatalf("supervisor.New: %v", err)
	}
	defer sup.Close(context.Background())

	sub := sup.Subscribe()
	defer sup.Unsubscribe(sub)

	startDone := make(chan error, 1)
	go func() {
		startDone <- sup.Start(context.Background())
	}()

	waitForState(t, sub, StateStartingServer)
	// Wait until the child server process has been registered.
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) && serverProcess(sup) == nil {
		time.Sleep(10 * time.Millisecond)
	}
	pgProc := sup.pg.Process()
	srvProc := serverProcess(sup)
	if pgProc == nil || srvProc == nil {
		t.Fatalf("expected postgres and starting server process to be active")
	}

	closeStart := time.Now()
	sup.Close(context.Background())
	if elapsed := time.Since(closeStart); elapsed > 10*time.Second {
		t.Fatalf("Close took %s while server was stuck in startup import phase", elapsed)
	}

	select {
	case <-startDone:
	case <-time.After(3 * time.Second):
		t.Fatal("in-flight Start did not return after Close")
	}
	select {
	case <-srvProc.Done():
	default:
		t.Fatal("hung startup server process still running after Close")
	}
	select {
	case <-pgProc.Done():
	default:
		t.Fatal("embedded postgres process still running after Close")
	}
}
