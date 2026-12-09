package backup

import (
	"context"
	"fmt"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	goruntime "runtime"
	"strings"
	"testing"
	"time"
)

// TestRestoreReplacesDatabaseAtomically runs the real pg_dump, pg_restore and psql
// against SQUIRMY_TEST_DATABASE_URL (the server tests' Postgres) when both are there.
func TestRestoreReplacesDatabaseAtomically(t *testing.T) {
	adminURL := os.Getenv("SQUIRMY_TEST_DATABASE_URL")
	pgDump, errDump := exec.LookPath("pg_dump")
	pgRestore, errRestore := exec.LookPath("pg_restore")
	if adminURL == "" || errDump != nil || errRestore != nil || siblingBinary(pgRestore, "psql") == "" {
		t.Skip("needs SQUIRMY_TEST_DATABASE_URL and pg_dump, pg_restore and psql on the PATH")
	}
	psql := siblingBinary(pgRestore, "psql")
	ctx := context.Background()

	name := fmt.Sprintf("tray_restore_%d", time.Now().UnixNano())
	run := func(dsn, sql string) string {
		t.Helper()
		out, err := exec.Command(psql, "-X", "-q", "-tA", "-v", "ON_ERROR_STOP=1", "-d", dsn, "-c", sql).CombinedOutput()
		if err != nil {
			t.Fatalf("psql %q: %v: %s", sql, err, out)
		}
		return strings.TrimSpace(string(out))
	}
	run(adminURL, "CREATE DATABASE "+name)
	t.Cleanup(func() { run(adminURL, "DROP DATABASE IF EXISTS "+name+" WITH (FORCE)") })
	u, err := url.Parse(adminURL)
	if err != nil {
		t.Fatal(err)
	}
	u.Path = "/" + name
	dsn := u.String()

	// A partitioned table like pg-boss's is what pg_restore --clean could not drop.
	run(dsn, `CREATE SCHEMA jobs;
		CREATE TABLE jobs.stats (day date NOT NULL, n int, PRIMARY KEY (day)) PARTITION BY RANGE (day);
		CREATE TABLE jobs.stats_2026 PARTITION OF jobs.stats FOR VALUES FROM ('2026-01-01') TO ('2027-01-01');
		CREATE TABLE public.notes (body text NOT NULL);
		INSERT INTO public.notes VALUES ('before');`)
	dumpPath := filepath.Join(t.TempDir(), "db.dump")
	if out, err := exec.Command(pgDump, "--format=custom", "--no-owner", "--no-privileges", "--file="+dumpPath, dsn).CombinedOutput(); err != nil {
		t.Fatalf("pg_dump: %v: %s", err, out)
	}

	run(dsn, `INSERT INTO public.notes VALUES ('after');
		CREATE TABLE public.added_later (id int);
		CREATE TABLE jobs.stats_2027 PARTITION OF jobs.stats FOR VALUES FROM ('2027-01-01') TO ('2028-01-01');`)
	if err := runPGRestore(ctx, pgRestore, dsn, dumpPath); err != nil {
		t.Fatalf("runPGRestore: %v", err)
	}
	if got := run(dsn, "SELECT string_agg(body, ',') FROM public.notes"); got != "before" {
		t.Fatalf("notes after restore = %q, want before", got)
	}
	if got := run(dsn, "SELECT count(*) FROM pg_tables WHERE tablename IN ('added_later', 'stats_2027')"); got != "0" {
		t.Fatalf("tables made after the backup survived the restore: %s", got)
	}

	// A dump that fails part way leaves the database as it was.
	broken := filepath.Join(t.TempDir(), "broken.dump")
	if err := os.WriteFile(broken, []byte("PGDMP not really a dump"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := runPGRestore(ctx, pgRestore, dsn, broken); err == nil {
		t.Fatal("restoring a broken dump succeeded")
	}
	if got := run(dsn, "SELECT string_agg(body, ',') FROM public.notes"); got != "before" {
		t.Fatalf("a failed restore changed the database: notes = %q", got)
	}

	// A restore whose files cannot be written leaves the database alone too: the key
	// and artwork are staged before the database is touched.
	if goruntime.GOOS == "windows" || os.Geteuid() == 0 {
		return
	}
	run(dsn, "INSERT INTO public.notes VALUES ('current')")
	stage := t.TempDir()
	if err := os.WriteFile(filepath.Join(stage, "secret.key"), []byte("archived-key"), 0o600); err != nil {
		t.Fatal(err)
	}
	src, err := os.ReadFile(dumpPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(stage, "db.dump"), src, 0o600); err != nil {
		t.Fatal(err)
	}
	data := filepath.Join(t.TempDir(), "data")
	if err := os.MkdirAll(data, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(data, "secret.key"), []byte("current-key"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(data, 0o500); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(data, 0o700) })
	err = ApplyStagedRestore(ctx, stage, Options{ServerDataDir: data, PGRestorePath: pgRestore, DatabaseURL: dsn})
	if err == nil {
		t.Fatal("restore into an unwritable data folder succeeded")
	}
	if got := run(dsn, "SELECT string_agg(body, ',' ORDER BY body) FROM public.notes"); got != "before,current" {
		t.Fatalf("a restore that could not write its files changed the database: notes = %q", got)
	}
	if key, _ := os.ReadFile(filepath.Join(data, "secret.key")); string(key) != "current-key" {
		t.Fatalf("secret.key = %q, want the current key", key)
	}
}
