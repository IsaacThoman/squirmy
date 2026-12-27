package backup

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestPGToolConnectionKeepsPasswordOutOfArgs(t *testing.T) {
	t.Setenv("PGPASSWORD", "ambient-password")
	for _, tc := range []struct {
		name, dsn, encoded, password, uri string
	}{
		{"embedded", "postgres://squirmy:embedded-password@127.0.0.1:5555/squirmy?sslmode=disable",
			"embedded-password", "embedded-password", "postgres://squirmy@127.0.0.1:5555/squirmy?sslmode=disable"},
		{"escaped", "postgresql://someone:some%40secret%3A%2F@database.example/squirmy?sslmode=require",
			"some%40secret%3A%2F", "some@secret:/", "postgresql://someone@database.example/squirmy?sslmode=require"},
		{"query override", "postgres://someone:old-password@database.example/squirmy?sslmode=require&%70assword=new+pass%26word",
			"new+pass%26word", "new+pass&word", "postgres://someone@database.example/squirmy?sslmode=require"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			conn, err := parsePGToolConnection(tc.dsn)
			if err != nil {
				t.Fatal(err)
			}
			for _, binary := range []string{"pg_dump", "psql"} {
				cmd := conn.command(t.Context(), binary)
				for _, arg := range cmd.Args {
					if strings.Contains(arg, tc.encoded) || strings.Contains(arg, tc.password) || strings.Contains(arg, "old-password") {
						t.Fatalf("%s args contain a password", binary)
					}
				}
				if !slices.Contains(cmd.Args, "--dbname="+tc.uri) {
					t.Errorf("%s args = %q, want database URI %q", binary, cmd.Args, tc.uri)
				}
				if env := cmd.Environ(); !slices.Contains(env, "PGPASSWORD="+tc.password) ||
					slices.Contains(env, "PGPASSWORD=ambient-password") {
					t.Errorf("%s did not receive the database password through PGPASSWORD", binary)
				}
			}
		})
	}
}

func TestCreateListAndRestoreBackup(t *testing.T) {
	tmp := t.TempDir()
	serverData := filepath.Join(tmp, "server-data")
	backupsDir := filepath.Join(tmp, "backups")

	// Seed secret.key and artwork asset.
	assetFile := filepath.Join(serverData, "assets", "ab", "cd", "cover.jpg")
	if err := os.MkdirAll(filepath.Dir(assetFile), 0o700); err != nil {
		t.Fatalf("mkdir assets: %v", err)
	}
	if err := os.WriteFile(filepath.Join(serverData, "secret.key"), []byte("super-secret-root-key"), 0o600); err != nil {
		t.Fatalf("write secret.key: %v", err)
	}
	if err := os.WriteFile(assetFile, []byte("fake-jpeg-bytes"), 0o600); err != nil {
		t.Fatalf("write asset: %v", err)
	}

	opts := Options{
		ServerDataDir: serverData,
		BackupsDir:    backupsDir,
		AppVersion:    "0.9.0",
		DumpDB: func(_ context.Context, outPath string) error {
			return os.WriteFile(outPath, []byte("PGDMP-TEST-DATA"), 0o600)
		},
	}

	entry, meta, err := Create(context.Background(), opts)
	if err != nil {
		t.Fatalf("Create failed: %v", err)
	}
	if !meta.IncludesDB || !meta.IncludesSecret || meta.AssetCount != 1 {
		t.Fatalf("unexpected backup metadata: %+v", meta)
	}
	if entry.Size == 0 || !strings.HasSuffix(entry.Name, ".tar.gz") {
		t.Fatalf("unexpected backup entry: %+v", entry)
	}

	list, err := List(backupsDir)
	if err != nil {
		t.Fatalf("List failed: %v", err)
	}
	if len(list) != 1 || list[0].Name != entry.Name {
		t.Fatalf("unexpected backup list: %+v", list)
	}

	// Restore into a fresh server-data directory and verify lifecycle hooks.
	restoreData := filepath.Join(tmp, "restored-server-data")
	var events []string
	var restoredDump []byte

	f, err := os.Open(entry.Path)
	if err != nil {
		t.Fatalf("open backup: %v", err)
	}
	defer f.Close()

	restoreMeta, err := Restore(context.Background(), f, Options{
		ServerDataDir: restoreData,
		StopServer: func(_ context.Context) error {
			events = append(events, "stop")
			return nil
		},
		RestoreDB: func(_ context.Context, dumpPath string) error {
			events = append(events, "restore_db")
			var readErr error
			restoredDump, readErr = os.ReadFile(dumpPath)
			return readErr
		},
		StartServer: func(_ context.Context) error {
			events = append(events, "start")
			return nil
		},
	})
	if err != nil {
		t.Fatalf("Restore failed: %v", err)
	}
	if restoreMeta.AppVersion != "0.9.0" {
		t.Fatalf("restored metadata version = %q", restoreMeta.AppVersion)
	}
	if strings.Join(events, ",") != "stop,restore_db,start" {
		t.Fatalf("unexpected lifecycle hook order: %v", events)
	}
	if string(restoredDump) != "PGDMP-TEST-DATA" {
		t.Fatalf("restored dump mismatch: %q", string(restoredDump))
	}

	gotSecret, err := os.ReadFile(filepath.Join(restoreData, "secret.key"))
	if err != nil || string(gotSecret) != "super-secret-root-key" {
		t.Fatalf("restored secret mismatch: %q err=%v", string(gotSecret), err)
	}
	gotAsset, err := os.ReadFile(filepath.Join(restoreData, "assets", "ab", "cd", "cover.jpg"))
	if err != nil || string(gotAsset) != "fake-jpeg-bytes" {
		t.Fatalf("restored asset mismatch: %q err=%v", string(gotAsset), err)
	}
}

func TestRestoreRejectsPathTraversal(t *testing.T) {
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	payload := []byte("pwned")
	_ = tw.WriteHeader(&tar.Header{
		Name: "../escape.txt",
		Mode: 0o600,
		Size: int64(len(payload)),
	})
	_, _ = tw.Write(payload)
	_ = tw.Close()
	_ = gz.Close()

	_, err := Restore(context.Background(), &buf, Options{ServerDataDir: t.TempDir()})
	if err == nil || !strings.Contains(err.Error(), "unsafe path") {
		t.Fatalf("expected unsafe path error, got %v", err)
	}
}

func TestRestoreRejectsIncompleteArchiveBeforeStopping(t *testing.T) {
	for _, tc := range []struct {
		name, metadata string
		files          []string
	}{
		{"missing dump", `{"formatVersion":1,"includesDb":true,"includesSecret":true,"assetCount":1}`, []string{"secret.key", "assets/art"}},
		{"files only", `{"formatVersion":1,"includesDb":false,"includesSecret":true}`, []string{"secret.key"}},
		{"missing key", `{"formatVersion":1,"includesDb":true,"includesSecret":true}`, []string{"db.dump"}},
		{"missing art", `{"formatVersion":1,"assetCount":2}`, []string{"db.dump", "assets/a/art"}},
		{"unexpected key", `{"formatVersion":1,"includesSecret":false}`, []string{"db.dump", "secret.key"}},
		{"duplicate key", `{"formatVersion":1}`, []string{"db.dump", "secret.key", "./secret.key"}},
		{"missing providers", `{"formatVersion":1,"includesAdapters":true}`, []string{"db.dump"}},
		{"bad checksum", `{"formatVersion":1}`, []string{"db.dump", "secret.key"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			archive := testArchive(t, tc.metadata, tc.files...)
			if tc.name == "bad checksum" {
				archive[len(archive)-8] ^= 1
			}
			data := t.TempDir()
			seedDataDir(t, data, "live-key", "old.jpg")
			_, err := Restore(context.Background(), bytes.NewReader(archive), Options{
				ServerDataDir: data,
				StopServer:    func(context.Context) error { t.Fatal("stopped server"); return nil },
				RestoreDB:     func(context.Context, string) error { t.Fatal("replaced database"); return nil },
			})
			if err == nil {
				t.Fatal("accepted incomplete archive")
			}
			assertDataDir(t, data, "live-key", "old.jpg")
		})
	}
}

func testArchive(t *testing.T, metadata string, files ...string) []byte {
	t.Helper()
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	for _, name := range append([]string{"metadata.json"}, files...) {
		content := "archived"
		if name == "metadata.json" {
			content = metadata
		}
		if err := addBytesToTar(tw, name, []byte(content), 0o600, time.Time{}); err != nil {
			t.Fatal(err)
		}
	}
	if err := tw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := gz.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestDockerArchiveWithMinimalMetadata(t *testing.T) {
	archive := testArchive(t, `{"formatVersion":1}`, "db.dump", "secret.key", "assets/ab/cover.jpg")
	stage, meta, err := StageRestore(bytes.NewReader(archive))
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(stage)
	if !meta.IncludesDB || !meta.IncludesSecret || meta.AssetCount != 1 {
		t.Fatalf("wrong inferred contents: %+v", meta)
	}
}

func TestUnavailableDatabase(t *testing.T) {
	data := t.TempDir()
	seedDataDir(t, data, "live-key", "old.jpg")
	opts := Options{ServerDataDir: data}
	if _, err := WriteArchive(context.Background(), &bytes.Buffer{}, opts); err == nil {
		t.Error("created backup without a database")
	}
	archive := testArchive(t, `{"formatVersion":1}`, "db.dump", "secret.key")
	if _, err := Restore(context.Background(), bytes.NewReader(archive), opts); err == nil {
		t.Error("restored files without a database")
	}
	assertDataDir(t, data, "live-key", "old.jpg")
}
