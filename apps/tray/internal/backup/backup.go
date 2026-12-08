package backup

import (
	"archive/tar"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	goruntime "runtime"
	"sort"
	"strings"
	"time"

	"github.com/IsaacThoman/squirmy/apps/tray/internal/config"
	"github.com/IsaacThoman/squirmy/apps/tray/internal/proc"
)

const FormatVersion = 1

// Metadata is stored as metadata.json inside each backup archive.
type Metadata struct {
	FormatVersion  int       `json:"formatVersion"`
	AppVersion     string    `json:"appVersion"`
	CreatedAt      time.Time `json:"createdAt"`
	IncludesDB     bool      `json:"includesDb"`
	IncludesSecret bool      `json:"includesSecret"`
	AssetCount     int       `json:"assetCount"`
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

	name := fmt.Sprintf("squirmy-backup-%s.tar.gz", time.Now().UTC().Format("20060102-150405"))
	destPath := filepath.Join(opts.BackupsDir, name)
	tmpPath := destPath + ".tmp"
	f, err := os.OpenFile(tmpPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return Entry{}, Metadata{}, fmt.Errorf("create temp backup file: %w", err)
	}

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
	if err := os.Rename(tmpPath, destPath); err != nil {
		_ = os.Remove(tmpPath)
		return Entry{}, Metadata{}, err
	}

	st, err := os.Stat(destPath)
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
		meta.IncludesDB = true
	} else if opts.DatabaseURL != "" {
		if opts.PGDumpPath == "" {
			return Metadata{}, errors.New("pg_dump binary not found")
		}
		if err := runPGDump(ctx, opts.PGDumpPath, opts.DatabaseURL, dumpFile); err != nil {
			return Metadata{}, err
		}
		meta.IncludesDB = true
	}

	secretPath := filepath.Join(opts.ServerDataDir, "secret.key")
	if opts.ServerDataDir != "" {
		if st, err := os.Stat(secretPath); err == nil && !st.IsDir() {
			meta.IncludesSecret = true
		}
	}

	type assetItem struct {
		abs string
		rel string
	}
	var assets []assetItem
	if opts.ServerDataDir != "" {
		assetsDir := filepath.Join(opts.ServerDataDir, "assets")
		if st, err := os.Stat(assetsDir); err == nil && st.IsDir() {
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
		}
	}
	meta.AssetCount = len(assets)

	gz := gzip.NewWriter(w)
	tw := tar.NewWriter(gz)

	metaBytes, err := json.MarshalIndent(meta, "", "  ")
	if err != nil {
		return Metadata{}, err
	}
	if err := addBytesToTar(tw, "metadata.json", metaBytes, 0o600, meta.CreatedAt); err != nil {
		return Metadata{}, err
	}

	if meta.IncludesDB {
		if err := addFileToTar(tw, dumpFile, "db.dump"); err != nil {
			return Metadata{}, err
		}
	}
	if meta.IncludesSecret {
		if err := addFileToTar(tw, secretPath, "secret.key"); err != nil {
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
	var meta Metadata
	if err := json.Unmarshal(metaBytes, &meta); err != nil {
		return "", Metadata{}, fmt.Errorf("invalid metadata.json: %w", err)
	}
	if meta.FormatVersion != FormatVersion {
		return "", Metadata{}, fmt.Errorf("unsupported backup format version %d", meta.FormatVersion)
	}

	cleanup = false
	return tmpDir, meta, nil
}

// ApplyStagedRestore stops the server, restores the database, secret.key, and assets from
// stageDir, restarts the server, and cleans up stageDir.
func ApplyStagedRestore(ctx context.Context, stageDir string, opts Options) error {
	defer os.RemoveAll(stageDir)

	if opts.StopServer != nil {
		if err := opts.StopServer(ctx); err != nil {
			return fmt.Errorf("stop server before restore: %w", err)
		}
	}

	var restoreErr error
	dumpPath := filepath.Join(stageDir, "db.dump")
	if _, err := os.Stat(dumpPath); err == nil {
		if opts.RestoreDB != nil {
			restoreErr = opts.RestoreDB(ctx, dumpPath)
		} else if opts.DatabaseURL != "" {
			if opts.PGRestorePath == "" {
				restoreErr = errors.New("pg_restore binary not found")
			} else {
				restoreErr = runPGRestore(ctx, opts.PGRestorePath, opts.DatabaseURL, dumpPath)
			}
		}
	}

	if restoreErr == nil && opts.ServerDataDir != "" {
		if err := os.MkdirAll(opts.ServerDataDir, 0o700); err != nil {
			restoreErr = err
		}
	}

	if restoreErr == nil && opts.ServerDataDir != "" {
		secretSrc := filepath.Join(stageDir, "secret.key")
		if data, err := os.ReadFile(secretSrc); err == nil {
			restoreErr = config.WriteFileAtomic(filepath.Join(opts.ServerDataDir, "secret.key"), data, 0o600)
		}
	}

	if restoreErr == nil && opts.ServerDataDir != "" {
		assetsSrc := filepath.Join(stageDir, "assets")
		if st, err := os.Stat(assetsSrc); err == nil && st.IsDir() {
			assetsDst := filepath.Join(opts.ServerDataDir, "assets")
			_ = os.RemoveAll(assetsDst)
			restoreErr = copyDir(assetsSrc, assetsDst)
		}
	}

	if opts.StartServer != nil {
		if startErr := opts.StartServer(ctx); startErr != nil && restoreErr == nil {
			return fmt.Errorf("restore succeeded but server restart failed: %w", startErr)
		}
	}

	return restoreErr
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
		if de.IsDir() || !strings.HasSuffix(de.Name(), ".tar.gz") {
			continue
		}
		info, err := de.Info()
		if err != nil {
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

func runPGDump(ctx context.Context, pgDumpPath, databaseURL, outPath string) error {
	cmd := exec.CommandContext(ctx, pgDumpPath,
		"--format=custom",
		"--no-owner",
		"--no-privileges",
		"--file="+outPath,
		databaseURL,
	)
	cmd.Env = pgToolEnv(pgDumpPath)
	proc.ConfigureHidden(cmd)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("pg_dump failed: %w: %s", err, strings.TrimSpace(string(out)))
	}
	return nil
}

func runPGRestore(ctx context.Context, pgRestorePath, databaseURL, dumpPath string) error {
	cmd := exec.CommandContext(ctx, pgRestorePath,
		"--clean",
		"--if-exists",
		"--no-owner",
		"--no-privileges",
		"--dbname="+databaseURL,
		dumpPath,
	)
	cmd.Env = pgToolEnv(pgRestorePath)
	proc.ConfigureHidden(cmd)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("pg_restore failed: %w: %s", err, strings.TrimSpace(string(out)))
	}
	return nil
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
		out, err := os.OpenFile(target, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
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
	return nil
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
