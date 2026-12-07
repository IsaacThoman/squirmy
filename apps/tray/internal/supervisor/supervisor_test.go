package supervisor

import (
	"bufio"
	"context"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/IsaacThoman/squirmy/apps/tray/internal/config"
	"github.com/IsaacThoman/squirmy/apps/tray/internal/runtime"
)

// TestHelperMockServer acts as a lightweight stand-in for Node when invoked as a child process.
func TestHelperMockServer(t *testing.T) {
	if os.Getenv("SQUIRMY_MOCK_SERVER_HELPER") != "1" {
		return
	}
	port := os.Getenv("PORT")
	if os.Getenv("SQUIRMY_SUPERVISED") != "1" {
		fmt.Fprintln(os.Stderr, "missing SQUIRMY_SUPERVISED=1")
		os.Exit(2)
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/ready", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"ok":true}`))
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

func TestSupervisorLifecycleAndGracefulShutdown(t *testing.T) {
	tmp := t.TempDir()
	paths, err := config.ResolvePaths(tmp, "")
	if err != nil {
		t.Fatalf("ResolvePaths: %v", err)
	}

	port := freePort(t)
	cfg := config.DefaultConfig()
	cfg.Onboarded = true
	cfg.ServerPort = port
	cfg.DatabaseURL = "postgres://user:secretpass@127.0.0.1:5432/squirmy" // skips embedded PG in unit test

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
