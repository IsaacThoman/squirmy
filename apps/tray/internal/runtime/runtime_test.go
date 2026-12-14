package runtime

import (
	"os"
	"path/filepath"
	"testing"
)

func TestResolveAdaptersDir(t *testing.T) {
	runtimeDir := t.TempDir()
	mkdir := func(parts ...string) string {
		dir := filepath.Join(parts...)
		if err := os.MkdirAll(dir, 0o700); err != nil {
			t.Fatal(err)
		}
		return dir
	}
	t.Setenv("SQUIRMY_ADAPTERS_DIR", "")

	if got := Resolve(runtimeDir, "").AdaptersDir; got != "" {
		t.Errorf("no adapters anywhere: got %q", got)
	}

	unversioned := mkdir(runtimeDir, "app", "adapters")
	if got := Resolve(runtimeDir, "").AdaptersDir; got != unversioned {
		t.Errorf("unversioned runtime: got %q, want %q", got, unversioned)
	}

	// The active version's adapters win, so an update runs the new adapter code.
	v1 := mkdir(runtimeDir, "1.0.0", "app", "adapters")
	v2 := mkdir(runtimeDir, "2.0.0", "app", "adapters")
	if got := Resolve(runtimeDir, "1.0.0").AdaptersDir; got != v1 {
		t.Errorf("version 1.0.0: got %q, want %q", got, v1)
	}
	if got := Resolve(runtimeDir, "2.0.0").AdaptersDir; got != v2 {
		t.Errorf("version 2.0.0: got %q, want %q", got, v2)
	}
	if err := WriteActiveVersion(runtimeDir, "2.0.0"); err != nil {
		t.Fatal(err)
	}
	if got := Resolve(runtimeDir, "").AdaptersDir; got != v2 {
		t.Errorf("active-version file: got %q, want %q", got, v2)
	}

	// A checkout's adapters folder, in development.
	checkout := mkdir(t.TempDir(), "adapters")
	t.Setenv("SQUIRMY_ADAPTERS_DIR", checkout)
	if got := Resolve(runtimeDir, "2.0.0").AdaptersDir; got != checkout {
		t.Errorf("SQUIRMY_ADAPTERS_DIR: got %q, want %q", got, checkout)
	}
}
