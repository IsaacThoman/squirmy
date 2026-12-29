package postgres

import (
	"bufio"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	goruntime "runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/IsaacThoman/squirmy/apps/tray/internal/config"
	"github.com/IsaacThoman/squirmy/apps/tray/internal/proc"
	"github.com/IsaacThoman/squirmy/apps/tray/internal/runtime"
)

const (
	DBUser = "squirmy"
	DBName = "squirmy"
)

// Logger receives line-oriented Postgres log output.
type Logger func(line string)

// Manager controls the embedded PostgreSQL instance lifecycle.
type Manager struct {
	mu            sync.Mutex
	pgDataDir     string
	pgPassFile    string
	preferredPort int
	activePort    int
	password      string
	bundle        runtime.Bundle
	logger        Logger
	process       *proc.Process
}

// NewManager constructs an embedded PostgreSQL manager.
func NewManager(pgDataDir, pgPassFile string, preferredPort int, bundle runtime.Bundle, logger Logger) *Manager {
	if preferredPort <= 0 {
		preferredPort = config.DefaultPGPort
	}
	if logger == nil {
		logger = func(string) {}
	}
	return &Manager{
		pgDataDir:     pgDataDir,
		pgPassFile:    pgPassFile,
		preferredPort: preferredPort,
		bundle:        bundle,
		logger:        logger,
	}
}

// SetBundle updates the binary bundle used for subsequent operations.
func (m *Manager) SetBundle(bundle runtime.Bundle) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.bundle = bundle
}

// Port returns the currently bound PostgreSQL port.
func (m *Manager) Port() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.activePort
}

// Running reports whether the managed Postgres process is active.
func (m *Manager) Running() bool {
	p := m.Process()
	select {
	case <-p.Done():
		return false
	default:
		return p != nil
	}
}

// Process returns the current Postgres child so the supervisor can watch its exit.
func (m *Manager) Process() *proc.Process {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.process
}

// DSN returns the PostgreSQL connection URI for the squirmy database.
func (m *Manager) DSN() string {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.activePort == 0 || m.password == "" {
		return ""
	}
	return fmt.Sprintf("postgres://%s@127.0.0.1:%d/%s?sslmode=disable",
		url.UserPassword(DBUser, m.password),
		m.activePort,
		DBName,
	)
}

// AdminDSN returns the PostgreSQL connection URI for the maintenance postgres database.
func (m *Manager) AdminDSN() string {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.activePort == 0 || m.password == "" {
		return ""
	}
	return fmt.Sprintf("postgres://%s@127.0.0.1:%d/postgres?sslmode=disable",
		url.UserPassword(DBUser, m.password),
		m.activePort,
	)
}

// Password returns the generated password for the embedded cluster.
func (m *Manager) Password() string {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.password
}

// Start initializes (if needed), configures, starts, and verifies the embedded Postgres instance.
func (m *Manager) Start(ctx context.Context) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if m.Running() {
		return nil
	}
	m.mu.Lock()
	bundle := m.bundle
	m.mu.Unlock()

	if err := bundle.ValidatePostgres(); err != nil {
		return err
	}

	pass, err := m.ensurePassword()
	if err != nil {
		return err
	}

	if err := m.ensureInitialized(ctx, bundle); err != nil {
		return err
	}

	// postmaster.pid is Postgres's lock on the data directory. A crash leaves one
	// behind whose process is gone, and Postgres clears that itself. If the process is
	// still alive it may be a postmaster in recovery or shutdown (its tray died and macOS
	// does not kill orphans), so the lock is never removed here and the configuration is
	// not touched while someone else may own the directory.
	if pid, _, ok := readPostmasterLock(filepath.Join(m.pgDataDir, "postmaster.pid")); ok && proc.Alive(pid) {
		return fmt.Errorf("process %d still holds the PostgreSQL lock on %s; quit it and start Squirmy again (if no PostgreSQL is running, delete postmaster.pid in that folder)", pid, m.pgDataDir)
	}

	port, err := pickPort(m.preferredPort)
	if err != nil {
		return fmt.Errorf("select postgres port: %w", err)
	}

	if err := m.writeConfigs(port); err != nil {
		return err
	}

	args := []string{
		"-D", m.pgDataDir,
		"-h", "127.0.0.1",
		"-p", strconv.Itoa(port),
	}
	if goruntime.GOOS != "windows" {
		args = append(args, "-k", "")
	}
	cmd := exec.Command(bundle.Postgres, args...)
	cmd.Env = pgEnv(bundle, os.Environ())

	if err := ctx.Err(); err != nil {
		return err
	}

	cleanupToken, err := configureRestrictedToken(cmd, m.logger)
	if err != nil {
		return err
	}
	defer func() {
		if cleanupToken != nil {
			cleanupToken()
		}
	}()

	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return fmt.Errorf("postgres stdout pipe: %w", err)
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		return fmt.Errorf("postgres stderr pipe: %w", err)
	}

	p, err := proc.Start(cmd)
	cleanupToken()
	cleanupToken = nil
	if err != nil {
		return fmt.Errorf("start postgres: %w", err)
	}

	go streamLines(stdout, m.logger)
	go streamLines(stderr, m.logger)

	m.mu.Lock()
	m.process = p
	m.activePort = port
	m.password = pass
	m.mu.Unlock()

	if err := m.waitReady(ctx, bundle, port, p, 30*time.Second); err != nil {
		_ = m.Stop(context.Background())
		return err
	}

	if err := m.ensureDatabase(ctx, bundle, port, pass); err != nil {
		_ = m.Stop(context.Background())
		return err
	}

	m.logger(fmt.Sprintf("embedded postgres ready on 127.0.0.1:%d", port))
	return nil
}

// Stop shuts down PostgreSQL cleanly via pg_ctl -m fast and waits for exit.
func (m *Manager) Stop(ctx context.Context) error {
	m.mu.Lock()
	p := m.process
	bundle := m.bundle
	m.mu.Unlock()

	if p == nil {
		return nil
	}
	defer func() {
		m.mu.Lock()
		if m.process == p {
			m.process = nil
		}
		m.mu.Unlock()
	}()
	select {
	case <-p.Done():
		return nil
	default:
	}

	m.logger("stopping embedded postgres (fast shutdown)")
	if bundle.PGCtl != "" {
		stopParent := ctx
		if stopParent == nil || stopParent.Err() != nil {
			stopParent = context.Background()
		}
		stopCtx, cancel := context.WithTimeout(stopParent, 15*time.Second)
		cmd := exec.CommandContext(stopCtx, bundle.PGCtl, "-D", m.pgDataDir, "-m", "fast", "-w", "stop")
		cmd.Env = pgEnv(bundle, os.Environ())
		proc.ConfigureHidden(cmd)
		out, err := cmd.CombinedOutput()
		cancel()
		if err != nil && len(out) > 0 {
			m.logger(fmt.Sprintf("pg_ctl stop: %s", strings.TrimSpace(string(out))))
		}
	}

	_ = p.TerminateGracefully(10 * time.Second)
	return nil
}

func (m *Manager) ensurePassword() (string, error) {
	if data, err := os.ReadFile(m.pgPassFile); err == nil {
		pass := strings.TrimSpace(string(data))
		if len(pass) < 16 {
			return "", errors.New("invalid pg.pass; restore the original password file")
		}
		return pass, nil
	} else if !errors.Is(err, os.ErrNotExist) {
		return "", fmt.Errorf("read pg.pass: %w", err)
	}

	// initdb sets the password once. Writing a new one cannot change an
	// existing cluster, including one with a missing PG_VERSION marker.
	if entries, err := os.ReadDir(m.pgDataDir); err == nil && len(entries) > 0 {
		return "", errors.New("missing pg.pass for existing PostgreSQL data; restore the original password file")
	} else if err != nil && !errors.Is(err, os.ErrNotExist) {
		return "", fmt.Errorf("read pgdata dir: %w", err)
	}
	raw := make([]byte, 24)
	if _, err := rand.Read(raw); err != nil {
		return "", fmt.Errorf("generate postgres password: %w", err)
	}
	pass := hex.EncodeToString(raw)
	if err := os.MkdirAll(filepath.Dir(m.pgPassFile), 0o700); err != nil {
		return "", err
	}
	f, err := os.OpenFile(m.pgPassFile, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return "", fmt.Errorf("create pg.pass: %w", err)
	}
	_, writeErr := f.WriteString(pass + "\n")
	if err := errors.Join(writeErr, f.Sync(), f.Close()); err != nil {
		return "", fmt.Errorf("write pg.pass: %w", err)
	}
	return pass, nil
}

func (m *Manager) ensureInitialized(ctx context.Context, bundle runtime.Bundle) error {
	if _, err := os.Stat(filepath.Join(m.pgDataDir, "PG_VERSION")); err == nil {
		return nil
	}
	// A data folder with files but no PG_VERSION may be a damaged cluster someone wants
	// to recover, so it is never removed or initialized over.
	if entries, err := os.ReadDir(m.pgDataDir); err == nil && len(entries) > 0 {
		return fmt.Errorf("%s is not empty but holds no PostgreSQL cluster; move its contents elsewhere and start Squirmy again", m.pgDataDir)
	} else if err != nil && !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("read pgdata dir: %w", err)
	}

	m.logger("initializing embedded PostgreSQL cluster")
	parent := filepath.Dir(m.pgDataDir)
	if err := os.MkdirAll(parent, 0o700); err != nil {
		return fmt.Errorf("create data dir: %w", err)
	}

	initCtx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()

	var lastErr error
	var lastOut string
	for _, localeArgs := range initDBLocaleAttempts() {
		if err := initCtx.Err(); err != nil {
			return err
		}
		// Each attempt gets its own new folder next to pgdata, and only a finished
		// cluster is moved into place.
		staging, err := os.MkdirTemp(parent, ".pgdata-init-")
		if err != nil {
			return fmt.Errorf("create initdb staging dir: %w", err)
		}
		args := append([]string{
			"-D", staging,
			"--username=" + DBUser,
			"--encoding=UTF8",
			"--auth=scram-sha-256",
			"--pwfile=" + m.pgPassFile,
			"--no-instructions",
		}, localeArgs...)
		cmd := exec.CommandContext(initCtx, bundle.InitDB, args...)
		cmd.Env = pgEnv(bundle, os.Environ())
		proc.ConfigureHidden(cmd)
		out, err := cmd.CombinedOutput()
		if err != nil {
			_ = os.RemoveAll(staging)
			lastErr = err
			lastOut = strings.TrimSpace(string(out))
			continue
		}
		// os.Remove only removes an empty folder, so anything that appeared in pgdata
		// meanwhile stays where it is and the rename fails.
		if err := os.Remove(m.pgDataDir); err != nil && !errors.Is(err, os.ErrNotExist) {
			_ = os.RemoveAll(staging)
			return fmt.Errorf("install new cluster: %w", err)
		}
		if err := os.Rename(staging, m.pgDataDir); err != nil {
			_ = os.RemoveAll(staging)
			return fmt.Errorf("install new cluster: %w", err)
		}
		return nil
	}
	return formatCmdError("initdb failed", lastErr, lastOut)
}

func initDBLocaleAttempts() [][]string {
	// PostgreSQL 17 still uses LC_CTYPE for text search with the builtin provider.
	// Inheriting C makes a curly apostrophe part of the word. Try Unix locale
	// names only on Unix and keep the original fallbacks for minimal hosts.
	var attempts [][]string
	if goruntime.GOOS != "windows" {
		alias := "C.utf8"
		if goruntime.GOOS == "darwin" {
			alias = "UTF-8"
		}
		for _, ctype := range []string{"C.UTF-8", alias, "en_US.UTF-8"} {
			attempts = append(attempts, []string{
				"--locale-provider=builtin", "--builtin-locale=C.UTF-8",
				"--lc-collate=C", "--lc-ctype=" + ctype,
			})
		}
	}
	return append(attempts,
		[]string{"--locale-provider=builtin", "--builtin-locale=C.UTF-8"},
		[]string{"--locale=C.UTF-8"},
		[]string{"--locale=C"},
	)
}

func (m *Manager) writeConfigs(port int) error {
	pgConf := fmt.Sprintf(`# Managed by squirmy-tray
listen_addresses = '127.0.0.1'
port = %d
max_connections = 64
shared_buffers = '64MB'
work_mem = '8MB'
effective_cache_size = '256MB'
unix_socket_directories = ''
logging_collector = off
log_min_messages = warning
password_encryption = 'scram-sha-256'
# The desktop bundle omits PostgreSQL's LLVM JIT components.
jit = off
`, port)

	hbaConf := `# Managed by squirmy-tray — loopback only
host    all             all             127.0.0.1/32            scram-sha-256
host    all             all             ::1/128                 scram-sha-256
`
	if err := config.WriteFileAtomic(filepath.Join(m.pgDataDir, "postgresql.conf"), []byte(pgConf), 0o600); err != nil {
		return fmt.Errorf("write postgresql.conf: %w", err)
	}
	if err := config.WriteFileAtomic(filepath.Join(m.pgDataDir, "pg_hba.conf"), []byte(hbaConf), 0o600); err != nil {
		return fmt.Errorf("write pg_hba.conf: %w", err)
	}
	return nil
}

func (m *Manager) isReady(ctx context.Context, bundle runtime.Bundle, port int) bool {
	checkCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	cmd := exec.CommandContext(checkCtx, bundle.PGIsReady,
		"-h", "127.0.0.1",
		"-p", strconv.Itoa(port),
		"-U", DBUser,
		"-q",
	)
	cmd.Env = pgEnv(bundle, os.Environ())
	proc.ConfigureHidden(cmd)
	return cmd.Run() == nil
}

func (m *Manager) waitReady(ctx context.Context, bundle runtime.Bundle, port int, p *proc.Process, timeout time.Duration) error {
	deadline := time.NewTimer(timeout)
	defer deadline.Stop()
	ticker := time.NewTicker(250 * time.Millisecond)
	defer ticker.Stop()

	for {
		if m.isReady(ctx, bundle, port) {
			return nil
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-p.Done():
			return fmt.Errorf("postgres exited prematurely while starting (exit error: %v)", p.Wait())
		case <-deadline.C:
			return fmt.Errorf("timed out waiting for postgres on 127.0.0.1:%d", port)
		case <-ticker.C:
		}
	}
}

func (m *Manager) ensureDatabase(ctx context.Context, bundle runtime.Bundle, port int, pass string) error {
	pgBinDir := filepath.Dir(bundle.Postgres)
	psql := findSibling(pgBinDir, "psql")
	createdb := findSibling(pgBinDir, "createdb")

	env := append(pgEnv(bundle, os.Environ()), "PGPASSWORD="+pass)

	if psql != "" {
		checkCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
		cmd := exec.CommandContext(checkCtx, psql,
			"--no-password",
			"-h", "127.0.0.1",
			"-p", strconv.Itoa(port),
			"-U", DBUser,
			"-d", "postgres",
			"-tAc", fmt.Sprintf("SELECT 1 FROM pg_database WHERE datname='%s'", DBName),
		)
		cmd.Env = env
		proc.ConfigureHidden(cmd)
		out, err := cmd.CombinedOutput()
		cancel()
		if err == nil && strings.TrimSpace(string(out)) == "1" {
			return nil
		}

		createCtx, cancelCreate := context.WithTimeout(ctx, 10*time.Second)
		createCmd := exec.CommandContext(createCtx, psql,
			"--no-password",
			"-h", "127.0.0.1",
			"-p", strconv.Itoa(port),
			"-U", DBUser,
			"-d", "postgres",
			"-c", fmt.Sprintf(`CREATE DATABASE "%s" OWNER "%s" ENCODING 'UTF8'`, DBName, DBUser),
		)
		createCmd.Env = env
		proc.ConfigureHidden(createCmd)
		cOut, cErr := createCmd.CombinedOutput()
		cancelCreate()
		if cErr != nil && !strings.Contains(string(cOut), "already exists") {
			return formatCmdError("create database "+DBName, cErr, string(cOut))
		}
		return nil
	}

	if createdb != "" {
		createCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
		defer cancel()
		cmd := exec.CommandContext(createCtx, createdb,
			"--no-password",
			"-h", "127.0.0.1",
			"-p", strconv.Itoa(port),
			"-U", DBUser,
			"-E", "UTF8",
			DBName,
		)
		cmd.Env = env
		proc.ConfigureHidden(cmd)
		out, err := cmd.CombinedOutput()
		if err != nil && !strings.Contains(string(out), "already exists") {
			return formatCmdError("createdb "+DBName, err, string(out))
		}
		return nil
	}

	return errors.New("neither psql nor createdb found in postgres bin directory")
}

func formatCmdError(op string, err error, output string) error {
	trimmed := strings.TrimSpace(output)
	if trimmed == "" {
		return fmt.Errorf("%s: %w", op, err)
	}
	return fmt.Errorf("%s: %w: %s", op, err, trimmed)
}

func findSibling(dir, base string) string {
	for _, cand := range []string{
		filepath.Join(dir, base),
		filepath.Join(dir, base+".exe"),
	} {
		if st, err := os.Stat(cand); err == nil && !st.IsDir() {
			return cand
		}
	}
	if p, err := exec.LookPath(base); err == nil {
		return p
	}
	return ""
}

func pickPort(preferred int) (int, error) {
	for offset := 0; offset < 25; offset++ {
		p := preferred + offset
		if p > 65535 {
			break
		}
		if portAvailable(p) {
			return p, nil
		}
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return 0, err
	}
	port := ln.Addr().(*net.TCPAddr).Port
	_ = ln.Close()
	return port, nil
}

func portAvailable(port int) bool {
	ln, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", port))
	if err != nil {
		return false
	}
	_ = ln.Close()
	return true
}

func pgEnv(bundle runtime.Bundle, env []string) []string {
	cleaned := cleanPGEnv(env)
	if bundle.Postgres == "" {
		return cleaned
	}
	pgBinDir := filepath.Dir(bundle.Postgres)
	pgLibDir := filepath.Clean(filepath.Join(pgBinDir, "..", "lib"))
	switch goruntime.GOOS {
	case "linux":
		return prependEnvPath(cleaned, "LD_LIBRARY_PATH", pgLibDir, ":")
	case "darwin":
		return prependEnvPath(cleaned, "DYLD_FALLBACK_LIBRARY_PATH", pgLibDir, ":")
	case "windows":
		cleaned = prependEnvPath(cleaned, "PATH", pgLibDir, ";")
		return prependEnvPath(cleaned, "PATH", pgBinDir, ";")
	default:
		return cleaned
	}
}

func prependEnvPath(env []string, key, dir, sep string) []string {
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

func cleanPGEnv(env []string) []string {
	out := make([]string, 0, len(env))
	for _, kv := range env {
		if strings.HasPrefix(kv, "PG") {
			continue
		}
		out = append(out, kv)
	}
	return out
}

func streamLines(r io.Reader, logFn Logger) {
	scanner := bufio.NewScanner(r)
	scanner.Buffer(make([]byte, 0, 64*1024), 512*1024)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line != "" {
			logFn(line)
		}
	}
}

// readPostmasterLock returns the PID (line 1) and port (line 4) of a postmaster.pid file.
func readPostmasterLock(path string) (pid, port int, ok bool) {
	data, err := os.ReadFile(path)
	if err != nil {
		return 0, 0, false
	}
	lines := strings.Split(string(data), "\n")
	pid, err = strconv.Atoi(strings.TrimSpace(lines[0]))
	if err != nil || pid <= 0 {
		return 0, 0, false
	}
	if len(lines) > 3 {
		port, _ = strconv.Atoi(strings.TrimSpace(lines[3]))
	}
	return pid, port, true
}
