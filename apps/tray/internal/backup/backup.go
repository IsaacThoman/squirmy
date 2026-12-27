package backup

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	goruntime "runtime"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/IsaacThoman/squirmy/apps/tray/internal/config"
	"github.com/IsaacThoman/squirmy/apps/tray/internal/proc"
)

const FormatVersion = 1

// Metadata is stored as metadata.json inside each backup archive.
type Metadata struct {
	FormatVersion    int       `json:"formatVersion"`
	AppVersion       string    `json:"appVersion"`
	CreatedAt        time.Time `json:"createdAt"`
	IncludesDB       bool      `json:"includesDb"`
	IncludesSecret   bool      `json:"includesSecret"`
	IncludesAdapters bool      `json:"includesAdapters"`
	AssetCount       int       `json:"assetCount"`
}

// Entry describes a saved local backup archive on disk.
type Entry struct {
	Name      string    `json:"name"`
	Path      string    `json:"path"`
	Size      int64     `json:"size"`
	CreatedAt time.Time `json:"createdAt"`
}

// Options configures backup and restore operations.
type Options struct {
	ServerDataDir string
	BackupsDir    string
	AppVersion    string
	PGDumpPath    string
	PGRestorePath string
	DatabaseURL   string
	// AdaptersFile is the tray's record of managed adapter instances. The database
	// refers to those instances by id, so the two are backed up and restored together.
	AdaptersFile string

	// Optional hooks for stopping/starting the server around restore and
	// for overriding database dump/restore in tests.
	StopServer  func(ctx context.Context) error
	StartServer func(ctx context.Context) error
	DumpDB      func(ctx context.Context, outPath string) error
	RestoreDB   func(ctx context.Context, dumpPath string) error
}

// Create generates a .tar.gz backup archive saved in BackupsDir and returns its Entry and Metadata.
func Create(ctx context.Context, opts Options) (Entry, Metadata, error) {
	if opts.BackupsDir == "" {
		return Entry{}, Metadata{}, errors.New("backups directory is required")
	}
	if err := os.MkdirAll(opts.BackupsDir, 0o700); err != nil {
		return Entry{}, Metadata{}, fmt.Errorf("create backups dir: %w", err)
	}

	f, err := os.CreateTemp(opts.BackupsDir, ".squirmy-backup-*.tmp")
	if err != nil {
		return Entry{}, Metadata{}, fmt.Errorf("create temp backup file: %w", err)
	}
	tmpPath := f.Name()

	meta, writeErr := WriteArchive(ctx, f, opts)
	closeErr := f.Close()
	if writeErr != nil {
		_ = os.Remove(tmpPath)
		return Entry{}, Metadata{}, writeErr
	}
	if closeErr != nil {
		_ = os.Remove(tmpPath)
		return Entry{}, Metadata{}, closeErr
	}
	name, destPath, err := claimBackupName(opts.BackupsDir, tmpPath, time.Now().UTC())
	if err != nil {
		_ = os.Remove(tmpPath)
		return Entry{}, Metadata{}, err
	}

	st, err := os.Lstat(destPath)
	if err != nil {
		return Entry{}, meta, err
	}
	return Entry{
		Name:      name,
		Path:      destPath,
		Size:      st.Size(),
		CreatedAt: meta.CreatedAt,
	}, meta, nil
}

// nameMu makes picking a free backup name and renaming onto it one step. Only one tray
// runs per data folder, so a lock within the process is enough.
var nameMu sync.Mutex

// claimBackupName moves tmpPath to squirmy-backup-<timestamp>.tar.gz, adding -2, -3 and
// so on when a backup from the same second already has that name.
func claimBackupName(dir, tmpPath string, now time.Time) (string, string, error) {
	nameMu.Lock()
	defer nameMu.Unlock()
	base := "squirmy-backup-" + now.Format("20060102-150405")
	for i := 1; i < 1000; i++ {
		name := base + ".tar.gz"
		if i > 1 {
			name = fmt.Sprintf("%s-%d.tar.gz", base, i)
		}
		dest := filepath.Join(dir, name)
		if _, err := os.Lstat(dest); err == nil {
			continue
		} else if !errors.Is(err, os.ErrNotExist) {
			return "", "", err
		}
		if err := os.Rename(tmpPath, dest); err != nil {
			return "", "", err
		}
		return name, dest, nil
	}
	return "", "", errors.New("too many backups with the same timestamp")
}

// WriteArchive streams a backup .tar.gz archive into w.
func WriteArchive(ctx context.Context, w io.Writer, opts Options) (Metadata, error) {
	tmpDir, err := os.MkdirTemp("", "squirmy-backup-*")
	if err != nil {
		return Metadata{}, fmt.Errorf("create temp dir: %w", err)
	}
	defer os.RemoveAll(tmpDir)

	meta := Metadata{
		FormatVersion: FormatVersion,
		AppVersion:    opts.AppVersion,
		CreatedAt:     time.Now().UTC(),
	}

	dumpFile := filepath.Join(tmpDir, "db.dump")
	if opts.DumpDB != nil {
		if err := opts.DumpDB(ctx, dumpFile); err != nil {
			return Metadata{}, fmt.Errorf("dump database: %w", err)
		}
	} else if opts.DatabaseURL != "" {
		if opts.PGDumpPath == "" {
			return Metadata{}, errors.New("pg_dump binary not found")
		}
		if err := runPGDump(ctx, opts.PGDumpPath, opts.DatabaseURL, dumpFile); err != nil {
			return Metadata{}, err
		}
	} else {
		return Metadata{}, errors.New("cannot back up until the database is available")
	}
	meta.IncludesDB = true

	secretPath := filepath.Join(opts.ServerDataDir, "secret.key")
	if opts.ServerDataDir != "" {
		if st, err := os.Stat(secretPath); err == nil {
			if !st.Mode().IsRegular() || st.Size() == 0 {
				return Metadata{}, errors.New("invalid secret.key")
			}
			meta.IncludesSecret = true
		} else if !errors.Is(err, os.ErrNotExist) {
			return Metadata{}, fmt.Errorf("inspect secret.key: %w", err)
		}
	}

	type assetItem struct {
		abs string
		rel string
	}
	var assets []assetItem
	if opts.ServerDataDir != "" {
		assetsDir := filepath.Join(opts.ServerDataDir, "assets")
		if st, err := os.Lstat(assetsDir); err == nil {
			if !st.IsDir() {
				return Metadata{}, errors.New("assets is not a directory")
			}
			err := filepath.Walk(assetsDir, func(path string, info os.FileInfo, walkErr error) error {
				if walkErr != nil {
					return walkErr
				}
				if info.IsDir() || !info.Mode().IsRegular() {
					return nil
				}
				rel, err := filepath.Rel(opts.ServerDataDir, path)
				if err != nil {
					return err
				}
				assets = append(assets, assetItem{
					abs: path,
					rel: filepath.ToSlash(rel),
				})
				return nil
			})
			if err != nil {
				return Metadata{}, fmt.Errorf("walk assets: %w", err)
			}
		} else if !errors.Is(err, os.ErrNotExist) {
			return Metadata{}, fmt.Errorf("inspect assets: %w", err)
		}
	}
	meta.AssetCount = len(assets)

	var adaptersData []byte
	if opts.AdaptersFile != "" {
		data, err := os.ReadFile(opts.AdaptersFile)
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			return Metadata{}, fmt.Errorf("read adapter instances: %w", err)
		}
		adaptersData = data
		meta.IncludesAdapters = data != nil
	}

	gz := gzip.NewWriter(w)
	tw := tar.NewWriter(gz)

	metaBytes, err := json.MarshalIndent(meta, "", "  ")
	if err != nil {
		return Metadata{}, err
	}
	if err := addBytesToTar(tw, "metadata.json", metaBytes, 0o600, meta.CreatedAt); err != nil {
		return Metadata{}, err
	}

	if err := addFileToTar(tw, dumpFile, "db.dump"); err != nil {
		return Metadata{}, err
	}
	if meta.IncludesSecret {
		if err := addFileToTar(tw, secretPath, "secret.key"); err != nil {
			return Metadata{}, err
		}
	}
	if adaptersData != nil {
		if err := addBytesToTar(tw, adaptersArchiveName, adaptersData, 0o600, meta.CreatedAt); err != nil {
			return Metadata{}, err
		}
	}
	for _, a := range assets {
		if err := addFileToTar(tw, a.abs, a.rel); err != nil {
			return Metadata{}, err
		}
	}

	if err := tw.Close(); err != nil {
		return Metadata{}, err
	}
	if err := gz.Close(); err != nil {
		return Metadata{}, err
	}
	return meta, nil
}

// StageRestore extracts and validates a backup archive into a temporary staging directory.
// The caller is responsible for passing stageDir to ApplyStagedRestore (which removes it)
// or removing it on its own if unused.
func StageRestore(r io.Reader) (string, Metadata, error) {
	tmpDir, err := os.MkdirTemp("", "squirmy-restore-*")
	if err != nil {
		return "", Metadata{}, fmt.Errorf("create restore temp dir: %w", err)
	}
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.RemoveAll(tmpDir)
		}
	}()

	if err := extractArchiveSafe(r, tmpDir); err != nil {
		return "", Metadata{}, fmt.Errorf("invalid backup archive: %w", err)
	}

	metaBytes, err := os.ReadFile(filepath.Join(tmpDir, "metadata.json"))
	if err != nil {
		return "", Metadata{}, errors.New("backup archive missing metadata.json")
	}
	// Docker imports may only specify formatVersion. Infer omitted fields from
	// the extracted files, but reject any explicit claim that disagrees.
	actual, err := archiveContents(tmpDir)
	if err != nil {
		return "", Metadata{}, fmt.Errorf("invalid backup archive: %w", err)
	}
	meta := actual
	if err := json.Unmarshal(metaBytes, &meta); err != nil {
		return "", Metadata{}, fmt.Errorf("invalid metadata.json: %w", err)
	}
	if meta.FormatVersion != FormatVersion {
		return "", Metadata{}, fmt.Errorf("unsupported backup format version %d", meta.FormatVersion)
	}

	if !meta.IncludesDB || !actual.IncludesDB {
		return "", Metadata{}, errors.New("restore requires a database dump (db.dump)")
	}
	if meta.IncludesSecret != actual.IncludesSecret || meta.IncludesAdapters != actual.IncludesAdapters || meta.AssetCount != actual.AssetCount {
		return "", Metadata{}, errors.New("backup key, adapter instances or asset count do not match metadata.json")
	}

	cleanup = false
	return tmpDir, meta, nil
}

func archiveContents(dir string) (Metadata, error) {
	var actual Metadata
	for name, present := range map[string]*bool{
		"db.dump":           &actual.IncludesDB,
		"secret.key":        &actual.IncludesSecret,
		adaptersArchiveName: &actual.IncludesAdapters,
	} {
		st, err := os.Stat(filepath.Join(dir, name))
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			return Metadata{}, err
		}
		if !st.Mode().IsRegular() || st.Size() == 0 {
			return Metadata{}, fmt.Errorf("invalid %s", name)
		}
		*present = true
	}
	assets := filepath.Join(dir, "assets")
	err := filepath.WalkDir(assets, func(path string, d os.DirEntry, err error) error {
		if path == assets && errors.Is(err, os.ErrNotExist) {
			return nil
		}
		if err != nil {
			return err
		}
		if !d.IsDir() {
			if path == assets {
				return errors.New("assets is not a directory")
			}
			actual.AssetCount++
		}
		return nil
	})
	return actual, err
}

// ErrLeftStopped marks a restore whose database was replaced but whose files could not
// be switched over. The server is left stopped rather than started on a database that
// does not match its key and artwork.
var ErrLeftStopped = errors.New("squirmy was left stopped")

// ApplyStagedRestore stops the server, restores the database, secret.key, and assets from
// stageDir, restarts the server, and cleans up stageDir.
//
// The key and artwork are copied into a folder beside the live ones and checked before the
// database is touched, and the old ones are only moved aside once the database restore has
// committed. A failure before that point leaves everything as it was and starts the server
// again on it.
func ApplyStagedRestore(ctx context.Context, stageDir string, opts Options) error {
	defer os.RemoveAll(stageDir)

	if opts.RestoreDB == nil && (opts.DatabaseURL == "" || opts.PGRestorePath == "") {
		return errors.New("restore requires an available database and pg_restore")
	}
	if st, err := os.Stat(filepath.Join(stageDir, "db.dump")); err != nil || !st.Mode().IsRegular() || st.Size() == 0 {
		return errors.New("missing or invalid staged db.dump")
	}

	if opts.StopServer != nil {
		if err := opts.StopServer(ctx); err != nil {
			return fmt.Errorf("stop server before restore: %w", err)
		}
	}

	restoreErr := applyStaged(ctx, stageDir, opts)
	if errors.Is(restoreErr, ErrLeftStopped) {
		return restoreErr
	}

	if opts.StartServer != nil {
		if startErr := opts.StartServer(ctx); startErr != nil && restoreErr == nil {
			return fmt.Errorf("restore succeeded but server restart failed: %w", startErr)
		}
	}

	return restoreErr
}

// restoredFiles are the parts of the data folder a backup replaces.
var restoredFiles = []string{"secret.key", "assets"}

func applyStaged(ctx context.Context, stageDir string, opts Options) error {
	// Stage the files on the data folder's own filesystem so the switch is a rename.
	var next, prev string
	keepFiles := false
	if opts.ServerDataDir != "" {
		if err := os.MkdirAll(opts.ServerDataDir, 0o700); err != nil {
			return err
		}
		work, err := os.MkdirTemp(opts.ServerDataDir, ".restore-")
		if err != nil {
			return fmt.Errorf("prepare restored files: %w", err)
		}
		defer func() {
			if !keepFiles {
				_ = os.RemoveAll(work)
			}
		}()
		next = filepath.Join(work, "next")
		prev = filepath.Join(work, "previous")
		if err := stageFiles(stageDir, next); err != nil {
			return fmt.Errorf("prepare restored files: %w", err)
		}
	}

	dumpPath := filepath.Join(stageDir, "db.dump")
	if opts.RestoreDB != nil {
		if err := opts.RestoreDB(ctx, dumpPath); err != nil {
			return err
		}
	} else if err := runPGRestore(ctx, opts.PGRestorePath, opts.DatabaseURL, dumpPath); err != nil {
		return err
	}

	if next != "" {
		if err := switchFiles(opts.ServerDataDir, next, prev); err != nil {
			// Keep both generations where the owner can find them.
			kept := filepath.Join(opts.ServerDataDir, fmt.Sprintf("restore-failed-%s", time.Now().UTC().Format("20060102-150405")))
			keepFiles = true
			if renameErr := os.Rename(filepath.Dir(next), kept); renameErr != nil {
				kept = filepath.Dir(next)
			}
			return fmt.Errorf("the database was restored but its key and artwork could not be put in place (%v); %w; the restored and previous files are in %s", err, ErrLeftStopped, kept)
		}
	}
	if err := restoreAdaptersFile(stageDir, opts.AdaptersFile); err != nil {
		// The server can run without it: it asks the tray for any instance it misses.
		return fmt.Errorf("the backup was restored but its adapter instances could not be put in place: %w", err)
	}
	return nil
}

// adaptersArchiveName is the adapter instances file inside an archive.
const adaptersArchiveName = "adapters.json"

// restoreAdaptersFile makes the live instances file match the archive. An archive
// without one comes from a database with no managed providers, so the instances
// that exist now belong to nothing in it and are forgotten.
func restoreAdaptersFile(stageDir, live string) error {
	if live == "" {
		return nil
	}
	data, err := os.ReadFile(filepath.Join(stageDir, adaptersArchiveName))
	if errors.Is(err, os.ErrNotExist) {
		if err := os.Remove(live); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
		return nil
	}
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(live), 0o700); err != nil {
		return err
	}
	return config.WriteFileAtomic(live, data, 0o600)
}

// stageFiles copies the archive's secret.key and assets into dir and checks the copies.
func stageFiles(stageDir, dir string) error {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	if data, err := os.ReadFile(filepath.Join(stageDir, "secret.key")); err == nil {
		dst := filepath.Join(dir, "secret.key")
		if err := os.WriteFile(dst, data, 0o600); err != nil {
			return err
		}
		written, err := os.ReadFile(dst)
		if err != nil {
			return err
		}
		if !bytes.Equal(written, data) {
			return errors.New("secret.key did not read back as written")
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	assets := filepath.Join(stageDir, "assets")
	if _, err := os.Stat(assets); err == nil {
		return copyDir(assets, filepath.Join(dir, "assets"))
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}

// switchFiles moves each live file the archive replaces into prev and the staged one into
// place. On failure it puts back what it already moved.
func switchFiles(dataDir, next, prev string) error {
	if err := os.MkdirAll(prev, 0o700); err != nil {
		return err
	}
	type move struct{ from, to string }
	var done []move
	undo := func() {
		for i := len(done) - 1; i >= 0; i-- {
			_ = os.Rename(done[i].to, done[i].from)
		}
	}
	for _, name := range restoredFiles {
		staged := filepath.Join(next, name)
		if _, err := os.Lstat(staged); errors.Is(err, os.ErrNotExist) {
			continue // not in the archive: keep the current one
		} else if err != nil {
			undo()
			return err
		}
		live := filepath.Join(dataDir, name)
		if _, err := os.Lstat(live); err == nil {
			if err := os.Rename(live, filepath.Join(prev, name)); err != nil {
				undo()
				return err
			}
			done = append(done, move{live, filepath.Join(prev, name)})
		} else if !errors.Is(err, os.ErrNotExist) {
			undo()
			return err
		}
		if err := os.Rename(staged, live); err != nil {
			undo()
			return err
		}
		done = append(done, move{staged, live})
	}
	return nil
}

// Restore extracts a validated backup archive, stops the server, restores the database,
// secret.key, and assets, and restarts the server.
func Restore(ctx context.Context, r io.Reader, opts Options) (Metadata, error) {
	stageDir, meta, err := StageRestore(r)
	if err != nil {
		return Metadata{}, err
	}
	if err := ApplyStagedRestore(ctx, stageDir, opts); err != nil {
		return meta, err
	}
	return meta, nil
}

// List returns saved .tar.gz backup archives in backupsDir, newest first.
func List(backupsDir string) ([]Entry, error) {
	entries, err := os.ReadDir(backupsDir)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return []Entry{}, nil
		}
		return nil, err
	}
	out := make([]Entry, 0, len(entries))
	for _, de := range entries {
		if !de.Type().IsRegular() || !validArchiveName(de.Name()) {
			continue
		}
		info, err := de.Info()
		if err != nil || !info.Mode().IsRegular() {
			continue
		}
		out = append(out, Entry{
			Name:      de.Name(),
			Path:      filepath.Join(backupsDir, de.Name()),
			Size:      info.Size(),
			CreatedAt: info.ModTime().UTC(),
		})
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].CreatedAt.After(out[j].CreatedAt)
	})
	return out, nil
}

// ErrInvalidArchiveName indicates a name that cannot identify a saved backup.
var ErrInvalidArchiveName = errors.New("invalid backup filename")

func validArchiveName(name string) bool {
	return filepath.IsLocal(name) && !strings.ContainsAny(name, `/\:`) &&
		!strings.Contains(name, "..") && strings.HasSuffix(name, ".tar.gz")
}

// openArchiveRoot verifies that name is a regular archive directly inside backupsDir.
// Keeping the directory open prevents a rename from redirecting later operations.
func openArchiveRoot(backupsDir, name string) (*os.Root, os.FileInfo, error) {
	if !validArchiveName(name) {
		return nil, nil, ErrInvalidArchiveName
	}
	root, err := os.OpenRoot(backupsDir)
	if err != nil {
		return nil, nil, err
	}
	info, err := root.Lstat(name)
	if err == nil && info.Mode().IsRegular() {
		return root, info, nil
	}
	_ = root.Close()
	if err == nil {
		err = os.ErrNotExist
	}
	return nil, nil, err
}

// Open opens a saved archive for download. Symlinks are never accepted as archives.
func Open(backupsDir, name string) (*os.File, error) {
	root, info, err := openArchiveRoot(backupsDir, name)
	if err != nil {
		return nil, err
	}
	defer root.Close()

	f, err := root.Open(name)
	if err != nil {
		return nil, err
	}
	current, err := root.Lstat(name)
	opened, statErr := f.Stat()
	if err != nil || statErr != nil || !current.Mode().IsRegular() ||
		!os.SameFile(current, info) || !os.SameFile(opened, info) {
		_ = f.Close()
		return nil, os.ErrNotExist
	}
	return f, nil
}

// Delete removes a saved regular archive. Remove unlinks the directory entry itself
// even if it is replaced with a symlink after the check.
func Delete(backupsDir, name string) error {
	root, _, err := openArchiveRoot(backupsDir, name)
	if err != nil {
		return err
	}
	defer root.Close()
	return root.Remove(name)
}

type pgToolConnection struct {
	uri         string
	passwordEnv []string
}

func parsePGToolConnection(databaseURL string) (pgToolConnection, error) {
	u, err := url.Parse(databaseURL)
	if err != nil || (u.Scheme != "postgres" && u.Scheme != "postgresql") || u.Opaque != "" {
		return pgToolConnection{}, errors.New("invalid PostgreSQL connection URI")
	}
	password, hasPassword := u.User.Password()
	if hasPassword {
		u.User = url.User(u.User.Username())
	}

	// libpq lets query parameters override URI credentials. Preserve the other
	// parameters verbatim and percent-decode the password as libpq does.
	params := strings.Split(u.RawQuery, "&")
	kept := params[:0]
	for _, param := range params {
		key, value, _ := strings.Cut(param, "=")
		key, err = url.PathUnescape(key)
		if err != nil {
			return pgToolConnection{}, errors.New("invalid PostgreSQL connection options")
		}
		if key != "password" {
			kept = append(kept, param)
			continue
		}
		password, err = url.PathUnescape(value)
		if err != nil {
			return pgToolConnection{}, errors.New("invalid PostgreSQL password encoding")
		}
		hasPassword = true
	}
	u.RawQuery = strings.Join(kept, "&")
	conn := pgToolConnection{uri: u.String()}
	if hasPassword {
		conn.passwordEnv = []string{"PGPASSWORD=" + password}
	}
	return conn, nil
}

func (c pgToolConnection) command(ctx context.Context, path string, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, path, append(args, "--dbname="+c.uri)...)
	cmd.Env = append(pgToolEnv(path), c.passwordEnv...)
	proc.ConfigureHidden(cmd)
	return cmd
}

func runPGDump(ctx context.Context, pgDumpPath, databaseURL, outPath string) error {
	conn, err := parsePGToolConnection(databaseURL)
	if err != nil {
		return err
	}
	cmd := conn.command(ctx, pgDumpPath,
		"--format=custom",
		"--no-owner",
		"--no-privileges",
		"--file="+outPath,
		"--no-password",
	)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("pg_dump failed: %w: %s", err, strings.TrimSpace(string(out)))
	}
	return nil
}

// runPGRestore replaces the database's contents with the dump in one transaction.
// pg_restore --clean cannot drop what the dump did not create or what a newer
// schema added (pg-boss's partitions refuse it), and a failure part way through
// would leave a half-restored database. Instead every user schema is dropped and
// the dump is replayed as SQL by psql in one transaction with ON_ERROR_STOP. COMMIT
// is sent only once pg_restore has exited cleanly, so the restore either completes
// or leaves the database as it was.
func runPGRestore(ctx context.Context, pgRestorePath, databaseURL, dumpPath string) error {
	psqlPath := siblingBinary(pgRestorePath, "psql")
	if psqlPath == "" {
		return errors.New("psql binary not found next to pg_restore")
	}
	conn, err := parsePGToolConnection(databaseURL)
	if err != nil {
		return err
	}

	list := conn.command(ctx, psqlPath, "-X", "-q", "-tA", "--no-password", "-c",
		`SELECT quote_ident(nspname) FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname <> 'information_schema'`)
	out, err := list.Output()
	if err != nil {
		return fmt.Errorf("list schemas before restore: %w: %s", err, stderrOf(err))
	}
	var header strings.Builder
	header.WriteString("SET client_min_messages = warning;\nBEGIN;\n")
	for _, schema := range strings.Fields(string(out)) {
		fmt.Fprintf(&header, "DROP SCHEMA IF EXISTS %s CASCADE;\n", schema)
	}
	// pg_dump leaves the public schema out of the dump, as it exists in every database.
	header.WriteString("CREATE SCHEMA public;\n")

	dump := exec.CommandContext(ctx, pgRestorePath, "--no-owner", "--no-privileges", "--file=-", dumpPath)
	dump.Env = pgToolEnv(pgRestorePath)
	proc.ConfigureHidden(dump)
	var dumpErr strings.Builder
	dump.Stderr = &dumpErr
	sql, err := dump.StdoutPipe()
	if err != nil {
		return err
	}

	apply := conn.command(ctx, psqlPath, "-X", "-q", "--no-password", "-v", "ON_ERROR_STOP=1")
	var dumpWaitErr error
	dumpDone := false
	waitDump := func() error {
		if !dumpDone {
			dumpDone = true
			dumpWaitErr = dump.Wait()
		}
		return dumpWaitErr
	}
	apply.Stdin = io.MultiReader(strings.NewReader(header.String()), sql, &trailer{finish: func() string {
		// The dump's output has been read to its end, so pg_restore can be waited on.
		if waitDump() != nil {
			return "ROLLBACK;\n"
		}
		return "COMMIT;\n"
	}})
	var applyOut strings.Builder
	apply.Stdout = io.Discard
	apply.Stderr = &applyOut

	if err := dump.Start(); err != nil {
		return fmt.Errorf("start pg_restore: %w", err)
	}
	applyErr := apply.Run()
	// Whatever psql left unread is drained so pg_restore can exit.
	_, _ = io.Copy(io.Discard, sql)
	if waitDump() != nil {
		return fmt.Errorf("pg_restore failed: %w: %s", dumpWaitErr, strings.TrimSpace(dumpErr.String()))
	}
	if applyErr != nil {
		return fmt.Errorf("restore failed and the database was left unchanged: %w: %s", applyErr, strings.TrimSpace(applyOut.String()))
	}
	return nil
}

// trailer yields the text finish returns, once, when the reader reaches it.
type trailer struct {
	finish func() string
	rest   *strings.Reader
}

func (t *trailer) Read(p []byte) (int, error) {
	if t.rest == nil {
		t.rest = strings.NewReader(t.finish())
	}
	return t.rest.Read(p)
}

func siblingBinary(binPath, name string) string {
	if binPath == "" {
		return ""
	}
	if goruntime.GOOS == "windows" {
		name += ".exe"
	}
	candidate := filepath.Join(filepath.Dir(binPath), name)
	if st, err := os.Stat(candidate); err == nil && !st.IsDir() {
		return candidate
	}
	return ""
}

func stderrOf(err error) string {
	var exitErr *exec.ExitError
	if errors.As(err, &exitErr) {
		return strings.TrimSpace(string(exitErr.Stderr))
	}
	return ""
}

func pgToolEnv(binPath string) []string {
	env := os.Environ()
	if binPath == "" {
		return env
	}
	binDir := filepath.Dir(binPath)
	libDir := filepath.Clean(filepath.Join(binDir, "..", "lib"))
	switch goruntime.GOOS {
	case "linux":
		return prependPath(env, "LD_LIBRARY_PATH", libDir, ":")
	case "darwin":
		return prependPath(env, "DYLD_FALLBACK_LIBRARY_PATH", libDir, ":")
	case "windows":
		env = prependPath(env, "PATH", libDir, ";")
		return prependPath(env, "PATH", binDir, ";")
	default:
		return env
	}
}

func prependPath(env []string, key, dir, sep string) []string {
	if st, err := os.Stat(dir); err != nil || !st.IsDir() {
		return env
	}
	prefix := key + "="
	upperPrefix := strings.ToUpper(prefix)
	out := make([]string, 0, len(env)+1)
	found := false
	for _, kv := range env {
		match := strings.HasPrefix(kv, prefix)
		if !match && goruntime.GOOS == "windows" {
			match = strings.HasPrefix(strings.ToUpper(kv), upperPrefix)
		}
		if match {
			idx := strings.IndexByte(kv, '=')
			cur := kv[idx+1:]
			if cur == "" {
				out = append(out, kv[:idx+1]+dir)
			} else {
				out = append(out, kv[:idx+1]+dir+sep+cur)
			}
			found = true
		} else {
			out = append(out, kv)
		}
	}
	if !found {
		out = append(out, prefix+dir)
	}
	return out
}

func addBytesToTar(tw *tar.Writer, name string, data []byte, mode int64, modTime time.Time) error {
	hdr := &tar.Header{
		Name:    name,
		Mode:    mode,
		Size:    int64(len(data)),
		ModTime: modTime,
	}
	if err := tw.WriteHeader(hdr); err != nil {
		return err
	}
	_, err := tw.Write(data)
	return err
}

func addFileToTar(tw *tar.Writer, srcPath, tarName string) error {
	f, err := os.Open(srcPath)
	if err != nil {
		return err
	}
	defer f.Close()

	st, err := f.Stat()
	if err != nil {
		return err
	}
	hdr := &tar.Header{
		Name:    tarName,
		Mode:    0o600,
		Size:    st.Size(),
		ModTime: st.ModTime().UTC(),
	}
	if err := tw.WriteHeader(hdr); err != nil {
		return err
	}
	_, err = io.Copy(tw, f)
	return err
}

func extractArchiveSafe(r io.Reader, dstDir string) error {
	gz, err := gzip.NewReader(r)
	if err != nil {
		return fmt.Errorf("gzip open: %w", err)
	}
	defer gz.Close()

	tr := tar.NewReader(gz)
	cleanDst := filepath.Clean(dstDir) + string(os.PathSeparator)

	for {
		hdr, err := tr.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return fmt.Errorf("tar read: %w", err)
		}
		if hdr.Typeflag == tar.TypeDir {
			continue
		}
		if hdr.Typeflag != tar.TypeReg {
			return fmt.Errorf("unsupported tar entry type %q for %s", hdr.Typeflag, hdr.Name)
		}
		cleanName := filepath.Clean(filepath.FromSlash(hdr.Name))
		if filepath.IsAbs(cleanName) || strings.HasPrefix(cleanName, "..") {
			return fmt.Errorf("unsafe path in archive: %s", hdr.Name)
		}
		target := filepath.Join(dstDir, cleanName)
		if !strings.HasPrefix(target, cleanDst) {
			return fmt.Errorf("archive path escapes destination: %s", hdr.Name)
		}
		if err := os.MkdirAll(filepath.Dir(target), 0o700); err != nil {
			return err
		}
		out, err := os.OpenFile(target, os.O_CREATE|os.O_WRONLY|os.O_EXCL, 0o600)
		if err != nil {
			return err
		}
		_, copyErr := io.Copy(out, tr)
		closeErr := out.Close()
		if copyErr != nil {
			return copyErr
		}
		if closeErr != nil {
			return closeErr
		}
	}
	// tar ends before gzip verifies its checksum and uncompressed size.
	_, err = io.Copy(io.Discard, gz)
	return err
}

func copyDir(src, dst string) error {
	return filepath.Walk(src, func(path string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(src, path)
		if err != nil {
			return err
		}
		target := filepath.Join(dst, rel)
		if info.IsDir() {
			return os.MkdirAll(target, 0o700)
		}
		in, err := os.Open(path)
		if err != nil {
			return err
		}
		defer in.Close()
		if err := os.MkdirAll(filepath.Dir(target), 0o700); err != nil {
			return err
		}
		out, err := os.OpenFile(target, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
		if err != nil {
			return err
		}
		_, copyErr := io.Copy(out, in)
		closeErr := out.Close()
		if copyErr != nil {
			return copyErr
		}
		return closeErr
	})
}
