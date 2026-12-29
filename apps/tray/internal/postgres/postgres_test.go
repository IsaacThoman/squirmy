package postgres

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	goruntime "runtime"
	"strconv"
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

func TestInitFallsBackWhenHostRejectsUTF8Ctype(t *testing.T) {
	if goruntime.GOOS == "windows" {
		t.Skip("uses a shell script as initdb")
	}
	dir := t.TempDir()
	initdb := filepath.Join(dir, "initdb")
	script := `#!/bin/sh
set -eu
echo "$*" >> "$(dirname "$0")/attempts"
case "$*" in
  *--lc-ctype=*) touch "$2/failed"; exit 1 ;;
  *--locale-provider=builtin*) echo 17 > "$2/PG_VERSION" ;;
  *) exit 1 ;;
esac
`
	if err := os.WriteFile(initdb, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	m := NewManager(filepath.Join(dir, "pgdata"), filepath.Join(dir, "pg.pass"), 0, runtime.Bundle{InitDB: initdb}, nil)
	if err := m.ensureInitialized(t.Context(), m.bundle); err != nil {
		t.Fatal(err)
	}
	out, err := os.ReadFile(filepath.Join(dir, "attempts"))
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(string(out)), "\n")
	if len(lines) < 2 || !strings.Contains(lines[0], "--lc-ctype=C.UTF-8") ||
		!strings.HasSuffix(lines[len(lines)-1], "--locale-provider=builtin --builtin-locale=C.UTF-8") {
		t.Fatalf("expected a UTF-8 attempt followed by the original builtin fallback, got %s", out)
	}
	if _, err := os.Stat(filepath.Join(m.pgDataDir, "failed")); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("a failed initdb attempt leaked into the installed cluster")
	}
}

// A builtin C.UTF-8 provider alone can still leave the text search parser using C.
func TestInitLyricSearchOnCHost(t *testing.T) {
	if testing.Short() || goruntime.GOOS == "windows" || os.Geteuid() == 0 {
		t.Skip("requires an unprivileged Unix host with PostgreSQL 17")
	}
	bundle := runtime.Resolve("", "")
	psql := findSibling(filepath.Dir(bundle.Postgres), "psql")
	if bundle.ValidatePostgres() != nil || psql == "" {
		t.Skip("requires the PostgreSQL server and client tools")
	}
	probe := exec.CommandContext(t.Context(), bundle.InitDB, "--version")
	probe.Env = pgEnv(bundle, os.Environ())
	version, err := probe.Output()
	if err != nil || !strings.Contains(string(version), "(PostgreSQL) 17.") {
		t.Skip("requires PostgreSQL 17")
	}
	if locales, err := exec.Command("locale", "-a").Output(); err == nil {
		names := "\n" + strings.ReplaceAll(strings.ToLower(string(locales)), "-", "") + "\n"
		if !strings.Contains(names, "\nc.utf8\n") && !strings.Contains(names, "\nen_us.utf8\n") &&
			!(goruntime.GOOS == "darwin" && strings.Contains(names, "\nutf8\n")) {
			t.Skip("host lacks a supported UTF-8 character locale")
		}
	}
	t.Setenv("LC_ALL", "C")
	t.Setenv("PSQLRC", os.DevNull)
	dir := t.TempDir()
	m := NewManager(filepath.Join(dir, "pgdata"), filepath.Join(dir, "pg.pass"), 0, bundle, nil)
	if err := m.Start(t.Context()); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := m.Stop(context.Background()); err != nil {
			t.Error(err)
		}
	})

	query := `SELECT datctype, to_tsvector('simple', 'you’ve kept'),
	  to_tsvector('simple', 'you’ve kept') @@ to_tsquery('simple', 'you <2> kept')
	  FROM pg_database WHERE datname = current_database()`
	cmd := exec.CommandContext(t.Context(), psql, "-X", "-w", "-h", "127.0.0.1",
		"-p", strconv.Itoa(m.Port()), "-U", DBUser, "-d", DBName, "-tAc", query)
	cmd.Env = append(pgEnv(bundle, os.Environ()), "PGPASSWORD="+m.Password(), "PGCLIENTENCODING=UTF8")
	out, err := cmd.Output()
	if err != nil {
		t.Fatal(err)
	}
	t.Log(strings.TrimSpace(string(out)))
	if !strings.HasSuffix(strings.TrimSpace(string(out)), "|'kept':3 've':2 'you':1|t") {
		t.Fatalf("expected to match words around a curly apostrophe, got %s", out)
	}
}
