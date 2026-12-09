package postgres

import (
	"os"
	"path/filepath"
	"testing"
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
