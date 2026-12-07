package config

import (
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestResolvePathsAndOverrides(t *testing.T) {
	tmp := t.TempDir()
	dataOverride := filepath.Join(tmp, "custom-data")
	rtOverride := filepath.Join(tmp, "custom-runtime")

	p, err := ResolvePaths(dataOverride, rtOverride)
	if err != nil {
		t.Fatalf("ResolvePaths override failed: %v", err)
	}
	if p.DataDir != dataOverride {
		t.Fatalf("DataDir = %q, want %q", p.DataDir, dataOverride)
	}
	if p.RuntimeDir != rtOverride {
		t.Fatalf("RuntimeDir = %q, want %q", p.RuntimeDir, rtOverride)
	}
	if p.ConfigFile != filepath.Join(dataOverride, "config.json") {
		t.Fatalf("unexpected ConfigFile: %q", p.ConfigFile)
	}
	if err := p.EnsureDirs(); err != nil {
		t.Fatalf("EnsureDirs failed: %v", err)
	}
	for _, d := range []string{p.DataDir, p.LogsDir, p.ServerData, p.BackupsDir, p.RuntimeDir} {
		st, err := os.Stat(d)
		if err != nil || !st.IsDir() {
			t.Fatalf("expected directory %s to exist", d)
		}
	}

	defPaths, err := ResolvePaths("", "")
	if err != nil {
		t.Fatalf("ResolvePaths default failed: %v", err)
	}
	if defPaths.DataDir == "" || defPaths.LogsDir == "" {
		t.Fatalf("default paths should not be empty: %+v", defPaths)
	}
}

func TestConfigAtomicSaveAndLoad(t *testing.T) {
	dir := t.TempDir()
	cfgPath := filepath.Join(dir, "config.json")

	// Missing config returns defaults cleanly.
	def, err := Load(cfgPath)
	if err != nil {
		t.Fatalf("Load missing file failed: %v", err)
	}
	if def.ServerPort != DefaultServerPort || def.Onboarded {
		t.Fatalf("unexpected defaults: %+v", def)
	}

	cfg := DefaultConfig()
	cfg.Onboarded = true
	cfg.ServerPort = 4848
	cfg.BindLAN = false
	cfg.MusicFolders = []MusicFolder{
		{Path: "/music/rock/", Managed: false},
		{Path: "/music/rock", Managed: true}, // duplicate path deduplicated
		{Path: "/music/managed", Managed: true},
		{Path: "   ", Managed: false},
	}
	cfg.Relay.Enabled = true
	cfg.Relay.Slug = "my-tunes"

	if err := Save(cfgPath, cfg); err != nil {
		t.Fatalf("Save failed: %v", err)
	}

	if runtime.GOOS != "windows" {
		st, err := os.Stat(cfgPath)
		if err != nil {
			t.Fatalf("stat config: %v", err)
		}
		if st.Mode().Perm() != 0o600 {
			t.Fatalf("config permissions = %o, want 0600", st.Mode().Perm())
		}
	}

	loaded, err := Load(cfgPath)
	if err != nil {
		t.Fatalf("Load saved config failed: %v", err)
	}
	if !loaded.Onboarded || loaded.ServerPort != 4848 || loaded.BindLAN {
		t.Fatalf("loaded mismatch: %+v", loaded)
	}
	if len(loaded.MusicFolders) != 2 {
		t.Fatalf("expected 2 deduplicated folders, got %+v", loaded.MusicFolders)
	}
	if got := loaded.ReadOnlyPaths(); len(got) != 1 || got[0] != filepath.Clean("/music/rock") {
		t.Fatalf("unexpected ReadOnlyPaths: %+v", got)
	}
	if got := loaded.ManagedPaths(); len(got) != 1 || got[0] != filepath.Clean("/music/managed") {
		t.Fatalf("unexpected ManagedPaths: %+v", got)
	}
}

func TestSingleInstanceLock(t *testing.T) {
	lockPath := filepath.Join(t.TempDir(), "tray.lock")

	first, err := AcquireLock(lockPath)
	if err != nil {
		t.Fatalf("first AcquireLock failed: %v", err)
	}

	second, err := AcquireLock(lockPath)
	if !errors.Is(err, ErrAlreadyRunning) {
		if second != nil {
			_ = second.Release()
		}
		t.Fatalf("second AcquireLock = %v, want ErrAlreadyRunning", err)
	}

	if err := first.Release(); err != nil {
		t.Fatalf("Release failed: %v", err)
	}

	third, err := AcquireLock(lockPath)
	if err != nil {
		t.Fatalf("AcquireLock after Release failed: %v", err)
	}
	_ = third.Release()
}
