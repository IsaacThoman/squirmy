package runtime

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	goruntime "runtime"
	"strings"
)

const ActiveVersionFile = "active-version"

// Bundle contains resolved paths to all runtime binaries and distributions.
type Bundle struct {
	RootDir    string
	Version    string
	Node       string
	Postgres   string
	InitDB     string
	PGCtl      string
	PGIsReady  string
	PGDump     string
	PGRestore  string
	FFmpeg     string
	FFprobe    string
	FPCalc     string
	ServerMain string
	WebDist    string
	// AdaptersDir holds one folder per managed adapter, each with an adapter.json.
	AdaptersDir string
}

// Resolve locates runtime binaries using environment overrides, versioned runtime
// directories, executable-adjacent directories, and system PATH fallbacks.
func Resolve(runtimeDir, activeVersion string) Bundle {
	version := strings.TrimSpace(activeVersion)
	if version == "" && runtimeDir != "" {
		if data, err := os.ReadFile(filepath.Join(runtimeDir, ActiveVersionFile)); err == nil {
			version = strings.TrimSpace(string(data))
		}
	}

	var searchRoots []string
	if runtimeDir != "" {
		if version != "" {
			vDir := filepath.Join(runtimeDir, version)
			if isDir(vDir) {
				searchRoots = append(searchRoots, vDir)
			}
		}
		if isDir(runtimeDir) {
			searchRoots = append(searchRoots, runtimeDir)
		}
	}
	if exe, err := os.Executable(); err == nil {
		exeDir := filepath.Dir(exe)
		for _, cand := range []string{
			filepath.Join(exeDir, "runtime"),
			filepath.Join(exeDir, "..", "Resources", "runtime"),
			filepath.Join(exeDir, "..", "lib", "squirmy", "runtime"),
			filepath.Join(exeDir, "..", "share", "squirmy", "runtime"),
			exeDir,
		} {
			if isDir(cand) {
				searchRoots = append(searchRoots, cand)
			}
		}
	}

	rootDir := runtimeDir
	if len(searchRoots) > 0 {
		rootDir = searchRoots[0]
	}

	pgBinEnv := strings.TrimSpace(os.Getenv("SQUIRMY_PG_BIN_DIR"))

	b := Bundle{
		RootDir:     rootDir,
		Version:     version,
		Node:        resolveBinary("SQUIRMY_NODE_PATH", "node", searchRoots, []string{"node/bin", "node", "bin"}),
		Postgres:    resolvePGBinary(pgBinEnv, "postgres", searchRoots),
		InitDB:      resolvePGBinary(pgBinEnv, "initdb", searchRoots),
		PGCtl:       resolvePGBinary(pgBinEnv, "pg_ctl", searchRoots),
		PGIsReady:   resolvePGBinary(pgBinEnv, "pg_isready", searchRoots),
		PGDump:      resolvePGBinary(pgBinEnv, "pg_dump", searchRoots),
		PGRestore:   resolvePGBinary(pgBinEnv, "pg_restore", searchRoots),
		FFmpeg:      resolveBinary("FFMPEG_PATH", "ffmpeg", searchRoots, []string{"ffmpeg/bin", "ffmpeg", "bin"}),
		FFprobe:     resolveBinary("FFPROBE_PATH", "ffprobe", searchRoots, []string{"ffmpeg/bin", "ffmpeg", "bin"}),
		FPCalc:      resolveBinary("FPCALC_PATH", "fpcalc", searchRoots, []string{"fpcalc", "bin"}),
		ServerMain:  resolveServerMain(searchRoots),
		WebDist:     resolveWebDist(searchRoots),
		AdaptersDir: resolveAdaptersDir(searchRoots),
	}
	return b
}

// ValidateServer checks that minimum binaries needed to launch the Squirmy server exist.
func (b Bundle) ValidateServer() error {
	if b.Node == "" {
		return fmt.Errorf("node binary not found in runtime or PATH (set SQUIRMY_NODE_PATH or --runtime-dir)")
	}
	if b.ServerMain == "" {
		return fmt.Errorf("squirmy server entry (dist/index.js) not found (set SQUIRMY_SERVER_DIST or --runtime-dir)")
	}
	return nil
}

// ValidatePostgres checks that embedded PostgreSQL binaries are available.
func (b Bundle) ValidatePostgres() error {
	missing := []string{}
	if b.InitDB == "" {
		missing = append(missing, "initdb")
	}
	if b.PGCtl == "" {
		missing = append(missing, "pg_ctl")
	}
	if b.PGIsReady == "" {
		missing = append(missing, "pg_isready")
	}
	if b.Postgres == "" {
		missing = append(missing, "postgres")
	}
	if len(missing) > 0 {
		return fmt.Errorf("embedded postgres binaries missing (%s); set SQUIRMY_PG_BIN_DIR or configure an external DATABASE_URL", strings.Join(missing, ", "))
	}
	return nil
}

// ReadActiveVersion reads the active-version pointer file if present.
func ReadActiveVersion(runtimeDir string) string {
	data, err := os.ReadFile(filepath.Join(runtimeDir, ActiveVersionFile))
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(data))
}

// WriteActiveVersion atomically updates the active-version pointer file.
func WriteActiveVersion(runtimeDir, version string) error {
	if err := os.MkdirAll(runtimeDir, 0o700); err != nil {
		return err
	}
	p := filepath.Join(runtimeDir, ActiveVersionFile)
	tmp, err := os.CreateTemp(runtimeDir, ".active-version-*")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	if _, err := tmp.WriteString(strings.TrimSpace(version) + "\n"); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpName)
		return err
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpName)
		return err
	}
	return os.Rename(tmpName, p)
}

func exeName(base string) string {
	if goruntime.GOOS == "windows" && !strings.HasSuffix(strings.ToLower(base), ".exe") {
		return base + ".exe"
	}
	return base
}

func resolvePGBinary(pgBinEnv, name string, roots []string) string {
	bin := exeName(name)
	if pgBinEnv != "" {
		cand := filepath.Join(pgBinEnv, bin)
		if isFile(cand) {
			return cand
		}
	}
	for _, root := range roots {
		for _, sub := range []string{"postgres/bin", "pgsql/bin", "pg/bin", "bin"} {
			cand := filepath.Join(root, filepath.FromSlash(sub), bin)
			if isFile(cand) {
				return cand
			}
		}
	}
	if found, err := exec.LookPath(name); err == nil {
		return found
	}
	// Check common platform Postgres locations as last-resort fallback.
	if goruntime.GOOS == "darwin" {
		for _, dir := range []string{
			"/opt/homebrew/opt/postgresql@17/bin",
			"/opt/homebrew/bin",
			"/usr/local/opt/postgresql@17/bin",
			"/Library/PostgreSQL/17/bin",
		} {
			cand := filepath.Join(dir, bin)
			if isFile(cand) {
				return cand
			}
		}
	} else if goruntime.GOOS == "linux" {
		for _, dir := range []string{
			"/usr/lib/postgresql/17/bin",
			"/usr/lib/postgresql/16/bin",
		} {
			cand := filepath.Join(dir, bin)
			if isFile(cand) {
				return cand
			}
		}
	}
	return ""
}

func resolveBinary(envKey, name string, roots []string, subdirs []string) string {
	if envKey != "" {
		if val := strings.TrimSpace(os.Getenv(envKey)); val != "" {
			if isFile(val) {
				return val
			}
			if found, err := exec.LookPath(val); err == nil {
				return found
			}
		}
	}
	bin := exeName(name)
	for _, root := range roots {
		for _, sub := range subdirs {
			cand := filepath.Join(root, filepath.FromSlash(sub), bin)
			if isFile(cand) {
				return cand
			}
		}
		cand := filepath.Join(root, bin)
		if isFile(cand) {
			return cand
		}
	}
	if found, err := exec.LookPath(name); err == nil {
		return found
	}
	return ""
}

func resolveServerMain(roots []string) string {
	if env := strings.TrimSpace(os.Getenv("SQUIRMY_SERVER_DIST")); env != "" {
		if isFile(env) {
			return env
		}
		for _, cand := range []string{
			filepath.Join(env, "index.js"),
			filepath.Join(env, "dist", "index.js"),
		} {
			if isFile(cand) {
				return cand
			}
		}
	}
	for _, root := range roots {
		for _, rel := range []string{
			"app/apps/server/dist/index.js",
			"server/dist/index.js",
			"server/index.js",
			"apps/server/dist/index.js",
		} {
			cand := filepath.Join(root, filepath.FromSlash(rel))
			if isFile(cand) {
				return cand
			}
		}
	}
	return ""
}

func resolveWebDist(roots []string) string {
	if env := strings.TrimSpace(os.Getenv("SQUIRMY_WEB_DIST")); env != "" && isDir(env) {
		return env
	}
	for _, root := range roots {
		for _, rel := range []string{
			"app/apps/web/dist",
			"web/dist",
			"web",
			"apps/web/dist",
		} {
			cand := filepath.Join(root, filepath.FromSlash(rel))
			if isFile(filepath.Join(cand, "index.html")) {
				return cand
			}
		}
	}
	return ""
}

// resolveAdaptersDir finds the folder of managed adapters: SQUIRMY_ADAPTERS_DIR (a
// checkout's adapters folder, in development), or app/adapters in the first runtime
// root that has one. Adapters are never mixed from two runtimes.
func resolveAdaptersDir(roots []string) string {
	if env := strings.TrimSpace(os.Getenv("SQUIRMY_ADAPTERS_DIR")); env != "" && isDir(env) {
		return env
	}
	for _, root := range roots {
		cand := filepath.Join(root, "app", "adapters")
		if isDir(cand) {
			return cand
		}
	}
	return ""
}

func isDir(path string) bool {
	st, err := os.Stat(path)
	return err == nil && st.IsDir()
}

func isFile(path string) bool {
	st, err := os.Stat(path)
	return err == nil && !st.IsDir()
}
