package postgres

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	goruntime "runtime"
	"strings"
	"testing"
	"time"

	"github.com/IsaacThoman/squirmy/apps/tray/internal/runtime"
)

func TestReadPostmasterLock(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "postmaster.pid")
	if err := os.WriteFile(path, []byte("4242\n/data/pg\n1765300000\n54329\n\n127.0.0.1\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	pid, port, ok := readPostmasterLock(path)
	if !ok || pid != 4242 || port != 54329 {
		t.Fatalf("readPostmasterLock = %d, %d, %v; want 4242, 54329, true", pid, port, ok)
	}
	if _, _, ok := readPostmasterLock(filepath.Join(dir, "missing")); ok {
		t.Fatal("a missing lock file read as a lock")
	}
	if err := os.WriteFile(path, []byte("not a pid\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, _, ok := readPostmasterLock(path); ok {
		t.Fatal("a malformed lock file read as a lock")
	}
}

func TestInitNeverTouchesANonEmptyDataDir(t *testing.T) {
	dir := t.TempDir()
	pgdata := filepath.Join(dir, "pgdata")
	sentinel := filepath.Join(pgdata, "base", "keep-me")
	if err := os.MkdirAll(filepath.Dir(sentinel), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(sentinel, []byte("data"), 0o600); err != nil {
		t.Fatal(err)
	}
	m := NewManager(pgdata, filepath.Join(dir, "pg.pass"), 0, runtime.Bundle{InitDB: "/nonexistent/initdb"}, nil)
	if err := m.ensureInitialized(context.Background(), m.bundle); err == nil {
		t.Fatal("initialized over a non-empty data folder")
	}
	if _, err := os.Stat(sentinel); err != nil {
		t.Fatalf("existing file was removed: %v", err)
	}
}

func TestInitRetriesInFreshFolders(t *testing.T) {
	if goruntime.GOOS == "windows" {
		t.Skip("uses a shell script as initdb")
	}
	dir := t.TempDir()
	pgdata := filepath.Join(dir, "pgdata")
	// The fake initdb fails for the builtin locale provider and succeeds otherwise. Each
	// attempt must start in an empty folder, or initdb refuses it.
	initdb := filepath.Join(t.TempDir(), "initdb")
	script := `#!/bin/sh
target=""
prev=""
for a in "$@"; do
  if [ "$prev" = "-D" ]; then target="$a"; fi
  prev="$a"
done
if [ -n "$(ls -A "$target")" ]; then echo "directory not empty" >&2; exit 1; fi
touch "$target/attempted"
case "$*" in *--locale-provider=builtin*) exit 1;; esac
echo 17 > "$target/PG_VERSION"
`
	if err := os.WriteFile(initdb, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	m := NewManager(pgdata, filepath.Join(dir, "pg.pass"), 0, runtime.Bundle{InitDB: initdb}, nil)
	if err := m.ensureInitialized(context.Background(), m.bundle); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(pgdata, "PG_VERSION")); err != nil {
		t.Fatalf("cluster was not moved into place: %v", err)
	}
	leftovers, _ := filepath.Glob(filepath.Join(dir, ".pgdata-init-*"))
	if len(leftovers) != 0 {
		t.Fatalf("staging folders left behind: %v", leftovers)
	}
}

func TestFormatCmdError(t *testing.T) {
	base := errors.New("exit status 0xc0000135")
	if got := formatCmdError("initdb failed", base, "").Error(); got != "initdb failed: exit status 0xc0000135" {
		t.Fatalf("empty output = %q", got)
	}
	if got := formatCmdError("initdb failed", base, "   \r\n\t ").Error(); got != "initdb failed: exit status 0xc0000135" {
		t.Fatalf("whitespace output = %q", got)
	}
	if got := formatCmdError("initdb failed", base, "  bad locale\n").Error(); got != "initdb failed: exit status 0xc0000135: bad locale" {
		t.Fatalf("non-empty output = %q", got)
	}
}

func TestInitEmptyOutputOmitsTrailingColon(t *testing.T) {
	if goruntime.GOOS == "windows" {
		t.Skip("uses a shell script as initdb")
	}
	dir := t.TempDir()
	initdb := filepath.Join(t.TempDir(), "initdb")
	if err := os.WriteFile(initdb, []byte("#!/bin/sh\nexit 1\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	m := NewManager(filepath.Join(dir, "pgdata"), filepath.Join(dir, "pg.pass"), 0, runtime.Bundle{InitDB: initdb}, nil)
	err := m.ensureInitialized(context.Background(), m.bundle)
	if err == nil {
		t.Fatal("expected initdb failure")
	}
	if strings.HasSuffix(strings.TrimSpace(err.Error()), ":") {
		t.Fatalf("initdb error has trailing colon: %q", err.Error())
	}
}

func TestStopRunsPGCtlEvenWithCanceledContext(t *testing.T) {
	if goruntime.GOOS == "windows" {
		t.Skip("fixture PostgreSQL tools are shell scripts")
	}
	binDir := t.TempDir()
	marker := filepath.Join(t.TempDir(), "pg_ctl_stopped")
	for name, script := range map[string]string{
		"initdb":     "echo 17 > \"$2/PG_VERSION\"",
		"pg_isready": "exit 0",
		"pg_ctl":     "touch \"" + marker + "\"\nexit 0",
		"postgres":   "exec sleep 120",
		"psql":       "echo 1",
	} {
		if err := os.WriteFile(filepath.Join(binDir, name), []byte("#!/bin/sh\n"+script+"\n"), 0o700); err != nil {
			t.Fatal(err)
		}
	}
	bundle := runtime.Bundle{
		Postgres:  filepath.Join(binDir, "postgres"),
		InitDB:    filepath.Join(binDir, "initdb"),
		PGCtl:     filepath.Join(binDir, "pg_ctl"),
		PGIsReady: filepath.Join(binDir, "pg_isready"),
	}
	dir := t.TempDir()
	m := NewManager(filepath.Join(dir, "pgdata"), filepath.Join(dir, "pg.pass"), 0, bundle, nil)
	if err := m.Start(context.Background()); err != nil {
		t.Fatalf("Start: %v", err)
	}
	p := m.Process()
	if p == nil {
		t.Fatal("expected running postgres process")
	}

	canceled, cancel := context.WithCancel(context.Background())
	cancel()
	if err := m.Stop(canceled); err != nil {
		t.Fatalf("Stop: %v", err)
	}

	if _, err := os.Stat(marker); err != nil {
		t.Fatalf("pg_ctl stop did not run when Stop received a canceled context: %v", err)
	}
	select {
	case <-p.Done():
	case <-time.After(3 * time.Second):
		t.Fatal("postgres process still alive after Stop")
	}
}

func TestExistingClusterNeverGetsAReplacementPassword(t *testing.T) {
	for _, existing := range []string{"", "short\n"} {
		dir := t.TempDir()
		pgdata := filepath.Join(dir, "pgdata")
		if err := os.Mkdir(pgdata, 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(pgdata, "PG_VERSION"), []byte("17"), 0o600); err != nil {
			t.Fatal(err)
		}
		path := filepath.Join(dir, "pg.pass")
		if existing != "" {
			if err := os.WriteFile(path, []byte(existing), 0o600); err != nil {
				t.Fatal(err)
			}
		}
		m := NewManager(pgdata, path, 0, runtime.Bundle{}, nil)
		if _, err := m.ensurePassword(); err == nil {
			t.Error("accepted missing or invalid pg.pass")
		}
		data, err := os.ReadFile(path)
		if existing == "" && !errors.Is(err, os.ErrNotExist) || existing != "" && (err != nil || string(data) != existing) {
			t.Error("pg.pass was replaced")
		}
	}
}

func TestFreshClusterReusesGeneratedPassword(t *testing.T) {
	dir := t.TempDir()
	m := NewManager(filepath.Join(dir, "pgdata"), filepath.Join(dir, "pg.pass"), 0, runtime.Bundle{}, nil)
	first, err := m.ensurePassword()
	if err != nil || len(first) < 16 {
		t.Fatalf("generate: %v", err)
	}
	if second, err := m.ensurePassword(); err != nil || first != second {
		t.Fatalf("reuse: %v", err)
	}
}
