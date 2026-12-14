package backup

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestBackupCarriesAdapterInstances(t *testing.T) {
	tmp := t.TempDir()
	live := filepath.Join(tmp, "adapters.json")
	atBackup := []byte(`{"instances":[{"instanceId":"a","adapterId":"fake","secret":"s1","port":50001}]}`)
	if err := os.WriteFile(live, atBackup, 0o600); err != nil {
		t.Fatal(err)
	}
	opts := Options{
		ServerDataDir: filepath.Join(tmp, "server-data"),
		AdaptersFile:  live,
		DumpDB: func(_ context.Context, out string) error {
			return os.WriteFile(out, []byte("dump"), 0o600)
		},
		RestoreDB: func(context.Context, string) error { return nil },
	}
	var with bytes.Buffer
	if _, err := WriteArchive(context.Background(), &with, opts); err != nil {
		t.Fatal(err)
	}

	// The instances change after the backup. A failed database restore leaves them.
	later := []byte(`{"instances":[{"instanceId":"b","adapterId":"fake","secret":"s2","port":50002}]}`)
	if err := os.WriteFile(live, later, 0o600); err != nil {
		t.Fatal(err)
	}
	failing := opts
	failing.RestoreDB = func(context.Context, string) error { return errors.New("database restore failed") }
	if _, err := Restore(context.Background(), bytes.NewReader(with.Bytes()), failing); err == nil {
		t.Fatal("restore with a failing database succeeded")
	}
	if got, _ := os.ReadFile(live); !bytes.Equal(got, later) {
		t.Fatalf("a failed restore changed the instances file: %s", got)
	}

	// A restore that goes through puts back the instances the database refers to.
	if _, err := Restore(context.Background(), bytes.NewReader(with.Bytes()), opts); err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(live)
	if err != nil || !bytes.Equal(got, atBackup) {
		t.Fatalf("restored instances = %s (%v), want %s", got, err, atBackup)
	}
	if st, err := os.Stat(live); err != nil || (st.Mode().Perm() != 0o600 && filepath.Separator == '/') {
		t.Fatalf("restored instances file mode = %v (%v), want 0600", st.Mode().Perm(), err)
	}

	// An archive made with no instances file holds a database with no managed
	// providers, so restoring it forgets the instances there are now.
	if err := os.Remove(live); err != nil {
		t.Fatal(err)
	}
	var without bytes.Buffer
	if _, err := WriteArchive(context.Background(), &without, opts); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(live, later, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := Restore(context.Background(), &without, opts); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(live); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("instances file after restoring an archive without one: %v", err)
	}
}
