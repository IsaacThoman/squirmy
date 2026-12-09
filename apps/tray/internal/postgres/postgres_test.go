package postgres

import (
	"context"
	"os"
	"path/filepath"
	goruntime "runtime"
	"testing"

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
