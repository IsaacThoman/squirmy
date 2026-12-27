package backup

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	goruntime "runtime"
	"strings"
	"testing"
	"time"
)

// seedDataDir writes a secret.key and one artwork file.
func seedDataDir(t *testing.T, dir, key, asset string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Join(dir, "assets", "ab"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "secret.key"), []byte(key), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "assets", "ab", asset), []byte(asset), 0o600); err != nil {
		t.Fatal(err)
	}
}

// archiveOf creates a backup of a data folder holding key and asset and returns its path.
func archiveOf(t *testing.T, key, asset string) string {
	t.Helper()
	tmp := t.TempDir()
	src := filepath.Join(tmp, "src")
	seedDataDir(t, src, key, asset)
	entry, _, err := Create(context.Background(), Options{
		ServerDataDir: src,
		BackupsDir:    filepath.Join(tmp, "backups"),
		DumpDB: func(_ context.Context, out string) error {
			return os.WriteFile(out, []byte("PGDMP"), 0o600)
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	return entry.Path
}

type restoreRun struct {
	events []string
	err    error
}

func restoreInto(t *testing.T, archive, dataDir string, dbErr error) restoreRun {
	t.Helper()
	f, err := os.Open(archive)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	var run restoreRun
	_, run.err = Restore(context.Background(), f, Options{
		ServerDataDir: dataDir,
		StopServer:    func(context.Context) error { run.events = append(run.events, "stop"); return nil },
		RestoreDB: func(context.Context, string) error {
			run.events = append(run.events, "restore_db")
			return dbErr
		},
		StartServer: func(context.Context) error { run.events = append(run.events, "start"); return nil },
	})
	return run
}

func assertDataDir(t *testing.T, dir, key, asset string) {
	t.Helper()
	got, err := os.ReadFile(filepath.Join(dir, "secret.key"))
	if err != nil || string(got) != key {
		t.Fatalf("secret.key = %q (%v), want %q", got, err, key)
	}
	if _, err := os.Stat(filepath.Join(dir, "assets", "ab", asset)); err != nil {
		t.Fatalf("artwork %s missing: %v", asset, err)
	}
	entries, _ := os.ReadDir(dir)
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), ".restore-") {
			t.Fatalf("restore left %s behind", e.Name())
		}
	}
}

func TestRestoreSwapsFilesAfterDatabase(t *testing.T) {
	archive := archiveOf(t, "new-key", "new.jpg")
	data := filepath.Join(t.TempDir(), "data")
	seedDataDir(t, data, "old-key", "old.jpg")

	run := restoreInto(t, archive, data, nil)
	if run.err != nil {
		t.Fatal(run.err)
	}
	if strings.Join(run.events, ",") != "stop,restore_db,start" {
		t.Fatalf("events = %v", run.events)
	}
	assertDataDir(t, data, "new-key", "new.jpg")
	if _, err := os.Stat(filepath.Join(data, "assets", "ab", "old.jpg")); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("old artwork was not replaced")
	}
}

func TestRestoreKeepsFilesWhenDatabaseRestoreFails(t *testing.T) {
	archive := archiveOf(t, "new-key", "new.jpg")
	data := filepath.Join(t.TempDir(), "data")
	seedDataDir(t, data, "old-key", "old.jpg")

	run := restoreInto(t, archive, data, errors.New("pg_restore failed"))
	if run.err == nil {
		t.Fatal("restore reported success")
	}
	if strings.Join(run.events, ",") != "stop,restore_db,start" {
		t.Fatalf("events = %v; the server should restart on the untouched data", run.events)
	}
	assertDataDir(t, data, "old-key", "old.jpg")
}

func TestRestoreSkipsDatabaseWhenFilesCannotBeStaged(t *testing.T) {
	if goruntime.GOOS == "windows" || os.Geteuid() == 0 {
		t.Skip("needs Unix permissions that apply to the test user")
	}
	archive := archiveOf(t, "new-key", "new.jpg")
	data := filepath.Join(t.TempDir(), "data")
	seedDataDir(t, data, "old-key", "old.jpg")
	if err := os.Chmod(data, 0o500); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(data, 0o700) })

	run := restoreInto(t, archive, data, nil)
	if run.err == nil {
		t.Fatal("restore reported success")
	}
	if strings.Join(run.events, ",") != "stop,start" {
		t.Fatalf("events = %v; the database must not be restored when the files cannot be", run.events)
	}
	assertDataDir(t, data, "old-key", "old.jpg")
}

func TestRestoreLeavesServerStoppedWhenSwitchFails(t *testing.T) {
	if goruntime.GOOS == "windows" || os.Geteuid() == 0 {
		t.Skip("needs Unix permissions that apply to the test user")
	}
	archive := archiveOf(t, "new-key", "new.jpg")
	data := filepath.Join(t.TempDir(), "data")
	seedDataDir(t, data, "old-key", "old.jpg")
	// Moving a folder to another parent rewrites its "..", which needs write access to it.
	assets := filepath.Join(data, "assets")
	if err := os.Chmod(assets, 0o500); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(assets, 0o700) })
	if err := os.Rename(assets, filepath.Join(t.TempDir(), "probe")); err == nil {
		t.Skip("this filesystem moves read-only folders")
	}

	run := restoreInto(t, archive, data, nil)
	if !errors.Is(run.err, ErrLeftStopped) {
		t.Fatalf("err = %v, want ErrLeftStopped", run.err)
	}
	if strings.Join(run.events, ",") != "stop,restore_db" {
		t.Fatalf("events = %v; the server must stay stopped", run.events)
	}
	// The live files were put back, and both generations were kept for recovery.
	got, _ := os.ReadFile(filepath.Join(data, "secret.key"))
	if string(got) != "old-key" {
		t.Fatalf("secret.key = %q, want the previous key back in place", got)
	}
	kept, _ := filepath.Glob(filepath.Join(data, "restore-failed-*", "next", "secret.key"))
	if len(kept) != 1 {
		t.Fatalf("restored key was not kept for recovery: %v", kept)
	}
}

func TestSameSecondBackupsGetDistinctNames(t *testing.T) {
	dir := t.TempDir()
	now := time.Date(2026, 12, 9, 10, 0, 0, 0, time.UTC)
	var names []string
	for _, content := range []string{"first", "second"} {
		tmp, err := os.CreateTemp(dir, ".squirmy-backup-*.tmp")
		if err != nil {
			t.Fatal(err)
		}
		_, _ = tmp.WriteString(content)
		_ = tmp.Close()
		name, path, err := claimBackupName(dir, tmp.Name(), now)
		if err != nil {
			t.Fatal(err)
		}
		if got, _ := os.ReadFile(path); string(got) != content {
			t.Fatalf("%s holds %q, want %q", name, got, content)
		}
		names = append(names, name)
	}
	if names[0] != "squirmy-backup-20261209-100000.tar.gz" || names[1] != "squirmy-backup-20261209-100000-2.tar.gz" {
		t.Fatalf("names = %v", names)
	}
	list, err := List(dir)
	if err != nil || len(list) != 2 {
		t.Fatalf("List = %v, %v; want both archives", list, err)
	}
}

func TestRestoreKeepsWorkFolderIfRecoveryRenameFails(t *testing.T) {
	if goruntime.GOOS == "windows" || os.Geteuid() == 0 {
		t.Skip("needs Unix permissions that apply to the test user")
	}
	archive, err := os.Open(archiveOf(t, "new-key", "new.jpg"))
	if err != nil {
		t.Fatal(err)
	}
	defer archive.Close()
	data := t.TempDir()
	seedDataDir(t, data, "old-key", "old.jpg")
	t.Cleanup(func() { _ = os.Chmod(data, 0o700) })
	_, err = Restore(context.Background(), archive, Options{
		ServerDataDir: data,
		RestoreDB: func(context.Context, string) error {
			// After staging, block both the live file swap and the recovery rename.
			return os.Chmod(data, 0o500)
		},
	})
	if !errors.Is(err, ErrLeftStopped) {
		t.Fatalf("expected failed switch, got %v", err)
	}
	if err := os.Chmod(data, 0o700); err != nil {
		t.Fatal(err)
	}
	work, errGlob := filepath.Glob(filepath.Join(data, ".restore-*"))
	if errGlob != nil || len(work) != 1 || !strings.Contains(err.Error(), work[0]) {
		t.Fatalf("restore did not report the retained folder %v: %v", work, err)
	}
	assertDataDir(t, filepath.Join(work[0], "next"), "new-key", "new.jpg")
}
