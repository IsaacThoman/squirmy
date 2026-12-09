package supervisor

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/IsaacThoman/squirmy/apps/tray/internal/autostart"
	"github.com/IsaacThoman/squirmy/apps/tray/internal/backup"
	"github.com/IsaacThoman/squirmy/apps/tray/internal/config"
	"github.com/IsaacThoman/squirmy/apps/tray/internal/lan"
	"github.com/IsaacThoman/squirmy/apps/tray/internal/postgres"
	"github.com/IsaacThoman/squirmy/apps/tray/internal/power"
	"github.com/IsaacThoman/squirmy/apps/tray/internal/proc"
	"github.com/IsaacThoman/squirmy/apps/tray/internal/runtime"
	"github.com/IsaacThoman/squirmy/apps/tray/internal/updater"
	relay "github.com/IsaacThoman/squirmy/packages/relay-go"
)

// State describes the supervisor lifecycle state machine.
type State string

const (
	StateStopped        State = "stopped"
	StateStartingPG     State = "starting_pg"
	StateStartingServer State = "starting_server"
	StateRunning        State = "running"
	StateStopping       State = "stopping"
	StateError          State = "error"
)

// Snapshot is the complete status object pushed to the UI and system tray.
type Snapshot struct {
	State                State         `json:"state"`
	LastError            string        `json:"lastError,omitempty"`
	AppVersion           string        `json:"appVersion"`
	ActiveRuntimeVersion string        `json:"activeRuntimeVersion,omitempty"`
	ServerPort           int           `json:"serverPort"`
	LocalURL             string        `json:"localUrl"`
	LANURL               string        `json:"lanUrl,omitempty"`
	LANAddresses         []lan.Address `json:"lanAddresses"`
	PublicURL            string        `json:"publicUrl,omitempty"`
	BindLAN              bool          `json:"bindLan"`
	LANDiscovery         bool          `json:"lanDiscovery"`
	SetupRequired        bool          `json:"setupRequired"`
	PostgresRunning      bool          `json:"postgresRunning"`
	PostgresPort         int           `json:"postgresPort,omitempty"`
	ExternalDB           bool          `json:"externalDb"`
	RelayEnabled         bool          `json:"relayEnabled"`
	RelayStatus          relay.Status  `json:"relayStatus"`
	RelayFingerprint     string        `json:"relayFingerprint,omitempty"`
	RelayPublicKey       string        `json:"relayPublicKey,omitempty"`
	StartAtLogin         bool          `json:"startAtLogin"`
	PreventSleep         bool          `json:"preventSleep"`
	Onboarded            bool          `json:"onboarded"`
	StartedAt            *time.Time    `json:"startedAt,omitempty"`
	DiskUsage            DiskUsage     `json:"diskUsage"`
}

// CommandFactory builds the server exec.Cmd. Production uses Node; tests may override.
type CommandFactory func(cfg config.Config, bundle runtime.Bundle, dsn string) (*exec.Cmd, error)

// Options configures a Supervisor instance.
type Options struct {
	Paths          config.Paths
	AppVersion     string
	InitialConfig  config.Config
	CommandFactory CommandFactory
	ReadyTimeout   time.Duration
	StopTimeout    time.Duration
	SkipAutoStart  bool
	SkipSleepSync  bool
	HTTPClient     *http.Client
}

// Supervisor orchestrates Postgres, the Squirmy Node server, and the Relay client.
type Supervisor struct {
	paths          config.Paths
	appVersion     string
	logs           *LogStore
	pg             *postgres.Manager
	sleepInhibitor *power.SleepInhibitor
	wakeWatcher    *power.WakeWatcher
	cmdFactory     CommandFactory
	httpClient     *http.Client
	readyTimeout   time.Duration
	stopTimeout    time.Duration
	skipAutoStart  bool
	skipSleepSync  bool

	opMu sync.Mutex // serializes Start / Stop / Restart / Restore operations

	mu             sync.Mutex
	cfg            config.Config
	bundle         runtime.Bundle
	state          State
	lastError      string
	setupRequired  bool
	startedAt      *time.Time
	serverProc     *proc.Process
	serverStdin    io.WriteCloser
	serverCancel   context.CancelFunc
	wantRunning    bool
	crashCount     int
	lastHealthyAt  time.Time
	relayIdentity  *relay.Identity
	relayClient    *relay.Client
	relayStatus    relay.Status
	subs           map[chan Snapshot]struct{}
	lastUpdateInfo *updater.CheckResult
	diskCache      DiskUsage
	diskCachedAt   time.Time
	controlURL     string
	controlToken   string
	restoring      bool
	setupWatchGen  uint64
}

// New constructs a Supervisor and prepares its log store, Postgres manager, and relay identity.
func New(opts Options) (*Supervisor, error) {
	if err := opts.Paths.EnsureDirs(); err != nil {
		return nil, fmt.Errorf("ensure data directories: %w", err)
	}
	cfg := opts.InitialConfig
	cfg.Normalize()

	logs := NewLogStore(opts.Paths.LogsDir, defaultRingCapacity)
	bundle := runtime.Resolve(opts.Paths.RuntimeDir, cfg.ActiveVersion)

	readyTimeout := opts.ReadyTimeout
	if readyTimeout <= 0 {
		readyTimeout = 60 * time.Second
	}
	stopTimeout := opts.StopTimeout
	if stopTimeout <= 0 {
		stopTimeout = 22 * time.Second
	}
	httpClient := opts.HTTPClient
	if httpClient == nil {
		httpClient = &http.Client{Timeout: 3 * time.Second}
	}

	s := &Supervisor{
		paths:          opts.Paths,
		appVersion:     opts.AppVersion,
		logs:           logs,
		bundle:         bundle,
		cfg:            cfg,
		state:          StateStopped,
		sleepInhibitor: power.NewSleepInhibitor(),
		cmdFactory:     opts.CommandFactory,
		httpClient:     httpClient,
		readyTimeout:   readyTimeout,
		stopTimeout:    stopTimeout,
		skipAutoStart:  opts.SkipAutoStart,
		skipSleepSync:  opts.SkipSleepSync,
		subs:           make(map[chan Snapshot]struct{}),
		relayStatus:    relay.Status{State: relay.StateDisconnected},
	}

	s.pg = postgres.NewManager(
		opts.Paths.PGDataDir,
		opts.Paths.PGPassFile,
		cfg.PGPort,
		bundle,
		func(line string) { s.logs.Append("postgres", line) },
	)

	id, err := relay.LoadOrCreateIdentity(opts.Paths.RelayKeyFile)
	if err != nil {
		s.logs.Append("tray", fmt.Sprintf("warning: failed to load relay identity: %v", err))
	} else {
		s.relayIdentity = id
	}

	s.wakeWatcher = power.NewWakeWatcher(func() {
		s.logs.Append("tray", "system wake detected; reconnecting remote access tunnel if active")
		s.ReconnectRelay()
	})

	if !opts.SkipSleepSync && cfg.PreventSleep {
		if err := s.sleepInhibitor.SetEnabled(true); err != nil {
			s.logs.Append("tray", fmt.Sprintf("warning: prevent sleep failed: %v", err))
		}
	}

	return s, nil
}

// SetControlEndpoint sets the loopback control API base URL and secret token
// injected into the supervised Node child process environment.
func (s *Supervisor) SetControlEndpoint(baseURL, token string) {
	s.mu.Lock()
	s.controlURL = strings.TrimRight(strings.TrimSpace(baseURL), "/")
	s.controlToken = strings.TrimSpace(token)
	s.mu.Unlock()
}

// StartBackgroundServices starts sleep/wake monitoring.
func (s *Supervisor) StartBackgroundServices(ctx context.Context) {
	s.wakeWatcher.Start(ctx)
}

// Close shuts down background watchers, sleep inhibitor, server, relay, postgres, and logs.
func (s *Supervisor) Close(ctx context.Context) {
	s.wakeWatcher.Stop()
	_ = s.Stop(ctx)
	s.sleepInhibitor.Close()
	s.logs.Close()
}

// Logs returns the rolling LogStore.
func (s *Supervisor) Logs() *LogStore { return s.logs }

// Paths returns the resolved filesystem paths.
func (s *Supervisor) Paths() config.Paths { return s.paths }

// Config returns a copy of the current configuration.
func (s *Supervisor) Config() config.Config {
	s.mu.Lock()
	defer s.mu.Unlock()
	cp := s.cfg
	cp.MusicFolders = append([]config.MusicFolder(nil), s.cfg.MusicFolders...)
	return cp
}

// Snapshot returns the current status snapshot.
func (s *Supervisor) Snapshot() Snapshot {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.snapshotLocked(false)
}

// SnapshotWithDisk returns the current status snapshot with fresh disk usage figures.
func (s *Supervisor) SnapshotWithDisk() Snapshot {
	usage := ComputeDiskUsage(s.paths)
	s.mu.Lock()
	s.diskCache = usage
	s.diskCachedAt = time.Now()
	defer s.mu.Unlock()
	return s.snapshotLocked(false)
}

func (s *Supervisor) snapshotLocked(refreshDisk bool) Snapshot {
	if refreshDisk || time.Since(s.diskCachedAt) > 30*time.Second {
		s.diskCache = ComputeDiskUsage(s.paths)
		s.diskCachedAt = time.Now()
	}
	port := s.cfg.ServerPort
	localURL := fmt.Sprintf("http://localhost:%d", port)
	lanAddrs := lan.DiscoverIPv4()
	lanURL := ""
	if s.cfg.BindLAN && len(lanAddrs) > 0 {
		lanURL = fmt.Sprintf("http://%s:%d", lanAddrs[0].IP, port)
	}
	pubURL := s.effectivePublicURLLocked()

	fp := ""
	pubKey := ""
	if s.relayIdentity != nil {
		fp = s.relayIdentity.Fingerprint()
		pubKey = s.relayIdentity.PublicKeyBase64()
	}

	var startedCopy *time.Time
	if s.startedAt != nil {
		t := *s.startedAt
		startedCopy = &t
	}

	return Snapshot{
		State:                s.state,
		LastError:            s.lastError,
		AppVersion:           s.appVersion,
		ActiveRuntimeVersion: s.bundle.Version,
		ServerPort:           port,
		LocalURL:             localURL,
		LANURL:               lanURL,
		LANAddresses:         lanAddrs,
		PublicURL:            pubURL,
		BindLAN:              s.cfg.BindLAN,
		LANDiscovery:         s.cfg.LANDiscovery,
		SetupRequired:        s.setupRequired,
		PostgresRunning:      s.pg.Running(),
		PostgresPort:         s.pg.Port(),
		ExternalDB:           strings.TrimSpace(s.cfg.DatabaseURL) != "",
		RelayEnabled:         s.cfg.Relay.Enabled,
		RelayStatus:          s.relayStatus,
		RelayFingerprint:     fp,
		RelayPublicKey:       pubKey,
		StartAtLogin:         s.cfg.StartAtLogin,
		PreventSleep:         s.cfg.PreventSleep,
		Onboarded:            s.cfg.Onboarded,
		StartedAt:            startedCopy,
		DiskUsage:            s.diskCache,
	}
}

func (s *Supervisor) effectivePublicURLLocked() string {
	if strings.TrimSpace(s.cfg.PublicURL) != "" {
		return strings.TrimRight(strings.TrimSpace(s.cfg.PublicURL), "/")
	}
	if s.cfg.Relay.Enabled {
		if s.relayStatus.PublicURL != "" {
			return strings.TrimRight(s.relayStatus.PublicURL, "/")
		}
		if s.cfg.Relay.PublicURL != "" {
			return strings.TrimRight(s.cfg.Relay.PublicURL, "/")
		}
	}
	return ""
}

// Subscribe registers a channel that receives Snapshot updates whenever state changes.
func (s *Supervisor) Subscribe() chan Snapshot {
	ch := make(chan Snapshot, 32)
	s.mu.Lock()
	s.subs[ch] = struct{}{}
	s.mu.Unlock()
	return ch
}

// Unsubscribe removes a status subscriber channel.
func (s *Supervisor) Unsubscribe(ch chan Snapshot) {
	s.mu.Lock()
	if _, ok := s.subs[ch]; ok {
		delete(s.subs, ch)
		close(ch)
	}
	s.mu.Unlock()
}

func (s *Supervisor) broadcastLocked() {
	snap := s.snapshotLocked(false)
	for ch := range s.subs {
		select {
		case ch <- snap:
		default:
		}
	}
}

func (s *Supervisor) setState(state State, errMsg string) {
	s.mu.Lock()
	s.state = state
	s.lastError = errMsg
	if state == StateRunning {
		now := time.Now().UTC()
		s.startedAt = &now
	} else if state == StateStopped || state == StateError {
		s.startedAt = nil
	}
	s.broadcastLocked()
	s.mu.Unlock()
}

// Start brings up embedded Postgres (if no external DATABASE_URL), starts Node,
// waits for GET /ready, and starts the relay tunnel if enabled.
func (s *Supervisor) Start(ctx context.Context) error {
	s.opMu.Lock()
	defer s.opMu.Unlock()
	return s.startLocked(ctx)
}

func (s *Supervisor) startLocked(ctx context.Context) error {
	s.mu.Lock()
	if s.state == StateRunning {
		s.mu.Unlock()
		return nil
	}
	cfg := s.cfg
	bundle := runtime.Resolve(s.paths.RuntimeDir, cfg.ActiveVersion)
	s.bundle = bundle
	s.pg.SetBundle(bundle)
	s.wantRunning = true
	s.crashCount = 0
	s.mu.Unlock()

	dsn := strings.TrimSpace(cfg.DatabaseURL)
	if dsn == "" {
		s.setState(StateStartingPG, "")
		s.logs.Append("tray", "starting embedded PostgreSQL")
		if err := s.pg.Start(ctx); err != nil {
			s.logs.Append("tray", fmt.Sprintf("embedded PostgreSQL failed: %v", err))
			s.setState(StateError, err.Error())
			return err
		}
		dsn = s.pg.DSN()
	}

	s.setState(StateStartingServer, "")
	if err := s.spawnServerAndWaitReady(ctx, cfg, bundle, dsn); err != nil {
		s.logs.Append("tray", fmt.Sprintf("server startup failed: %v", err))
		s.setState(StateError, err.Error())
		return err
	}

	s.setState(StateRunning, "")
	s.logs.Append("tray", fmt.Sprintf("Squirmy is running at http://localhost:%d", cfg.ServerPort))

	// Check setup status in background so UI knows whether first-admin setup is pending.
	// Until the first admin exists the server listens on loopback only (see lanAllowed),
	// so the status is polled until setup finishes and the server is then reopened to the
	// network.
	if s.lanAllowed() {
		go s.refreshSetupStatus(cfg.ServerPort)
	} else {
		s.mu.Lock()
		s.setupWatchGen++
		gen := s.setupWatchGen
		s.mu.Unlock()
		go s.watchSetup(cfg.ServerPort, gen)
	}

	if cfg.Relay.Enabled && cfg.Relay.Slug != "" {
		if err := s.startRelayLocked(cfg); err != nil {
			s.logs.Append("relay", fmt.Sprintf("failed to start relay client: %v", err))
		}
	}
	return nil
}

// Stop gracefully stops relay -> Node (via stdin shutdown pipe, 22s timeout) -> embedded Postgres.
func (s *Supervisor) Stop(ctx context.Context) error {
	s.opMu.Lock()
	defer s.opMu.Unlock()
	return s.stopLocked(ctx, true)
}

func (s *Supervisor) stopLocked(ctx context.Context, stopPG bool) error {
	s.mu.Lock()
	s.wantRunning = false
	if s.state == StateStopped && !stopPG {
		s.mu.Unlock()
		return nil
	}
	s.mu.Unlock()

	s.setState(StateStopping, "")
	s.stopRelay(ctx)
	s.stopServerProcess()

	if stopPG {
		if err := s.pg.Stop(ctx); err != nil {
			s.logs.Append("tray", fmt.Sprintf("postgres stop warning: %v", err))
		}
	}

	s.setState(StateStopped, "")
	s.logs.Append("tray", "Squirmy stopped")
	return nil
}

// Restart stops the server (keeping Postgres warm if unchanged) and starts it again.
func (s *Supervisor) Restart(ctx context.Context) error {
	s.opMu.Lock()
	defer s.opMu.Unlock()

	s.logs.Append("tray", "restarting Squirmy server")
	if err := s.stopLocked(ctx, false); err != nil {
		return err
	}
	return s.startLocked(ctx)
}

// SwitchRuntimeVersion changes the active runtime version and restarts the server,
// waiting until /ready succeeds. Used by the auto-updater for verified swaps and rollbacks.
func (s *Supervisor) SwitchRuntimeVersion(ctx context.Context, version string) error {
	s.opMu.Lock()
	defer s.opMu.Unlock()

	s.mu.Lock()
	s.cfg.ActiveVersion = version
	cfgCopy := s.cfg
	s.mu.Unlock()
	_ = config.Save(s.paths.ConfigFile, cfgCopy)

	if err := s.stopLocked(ctx, false); err != nil {
		return err
	}
	return s.startLocked(ctx)
}

func (s *Supervisor) spawnServerAndWaitReady(ctx context.Context, cfg config.Config, bundle runtime.Bundle, dsn string) error {
	var cmd *exec.Cmd
	var err error
	if s.cmdFactory != nil {
		cmd, err = s.cmdFactory(cfg, bundle, dsn)
	} else {
		cmd, err = s.buildNodeCommand(cfg, bundle, dsn)
	}
	if err != nil {
		return err
	}

	stdin, err := cmd.StdinPipe()
	if err != nil {
		return fmt.Errorf("server stdin pipe: %w", err)
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		_ = stdin.Close()
		return fmt.Errorf("server stdout pipe: %w", err)
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		_ = stdin.Close()
		return fmt.Errorf("server stderr pipe: %w", err)
	}

	p, err := proc.Start(cmd)
	if err != nil {
		_ = stdin.Close()
		return fmt.Errorf("start server process: %w", err)
	}

	go streamPipe(stdout, func(line string) { s.logs.Append("server", line) })
	go streamPipe(stderr, func(line string) { s.logs.Append("server", line) })

	watchCtx, watchCancel := context.WithCancel(context.Background())

	s.mu.Lock()
	s.serverProc = p
	s.serverStdin = stdin
	s.serverCancel = watchCancel
	s.mu.Unlock()

	if err := s.waitServerReady(ctx, cfg.ServerPort, p); err != nil {
		watchCancel()
		s.stopServerProcess()
		return err
	}

	s.mu.Lock()
	s.lastHealthyAt = time.Now()
	s.mu.Unlock()

	go s.watchServerExit(watchCtx, p)
	return nil
}

func (s *Supervisor) buildNodeCommand(cfg config.Config, bundle runtime.Bundle, dsn string) (*exec.Cmd, error) {
	if err := bundle.ValidateServer(); err != nil {
		return nil, err
	}
	cmd := exec.Command(bundle.Node, bundle.ServerMain)
	cmd.Dir = filepath.Dir(bundle.ServerMain)

	// A fresh install has no admin yet, and whoever finishes setup first becomes the
	// admin. Keeping the server off the network until then means that is someone at
	// this computer.
	lanOK := s.lanAllowed()
	host := "127.0.0.1"
	if cfg.BindLAN && lanOK {
		host = "0.0.0.0"
	}

	env := append([]string{}, os.Environ()...)
	env = setEnv(env, "NODE_ENV", "production")
	env = setEnv(env, "SQUIRMY_SUPERVISED", "1")
	env = setEnv(env, "SQUIRMY_ROLE", "all")
	env = setEnv(env, "HOST", host)
	env = setEnv(env, "PORT", strconv.Itoa(cfg.ServerPort))
	env = setEnv(env, "DATABASE_URL", dsn)
	env = setEnv(env, "SQUIRMY_DATA_DIR", s.paths.ServerData)
	env = setEnv(env, "SQUIRMY_LAN_DISCOVERY", strconv.FormatBool(cfg.LANDiscovery && lanOK))
	env = setEnv(env, "LOG_LEVEL", cfg.LogLevel)

	if bundle.WebDist != "" {
		env = setEnv(env, "SQUIRMY_WEB_DIST", bundle.WebDist)
	}
	if bundle.FFmpeg != "" {
		env = setEnv(env, "FFMPEG_PATH", bundle.FFmpeg)
	}
	if bundle.FFprobe != "" {
		env = setEnv(env, "FFPROBE_PATH", bundle.FFprobe)
	}
	if bundle.FPCalc != "" {
		env = setEnv(env, "FPCALC_PATH", bundle.FPCalc)
	}
	if ro := cfg.ReadOnlyPaths(); len(ro) > 0 {
		env = setEnv(env, "SQUIRMY_LIBRARY_PATHS", strings.Join(ro, ","))
	}
	if mg := cfg.ManagedPaths(); len(mg) > 0 {
		env = setEnv(env, "SQUIRMY_MANAGED_LIBRARY_PATHS", strings.Join(mg, ","))
	}
	if strings.TrimSpace(cfg.InboxPath) != "" {
		env = setEnv(env, "SQUIRMY_INBOX_PATH", strings.TrimSpace(cfg.InboxPath))
	}

	s.mu.Lock()
	pubURL := s.effectivePublicURLLocked()
	relayOn := cfg.Relay.Enabled && cfg.Relay.Slug != ""
	controlURL := s.controlURL
	controlToken := s.controlToken
	s.mu.Unlock()

	if controlURL != "" && controlToken != "" {
		env = setEnv(env, "SQUIRMY_SUPERVISOR_URL", controlURL)
		env = setEnv(env, "SQUIRMY_SUPERVISOR_TOKEN", controlToken)
	}
	if pubURL != "" {
		env = setEnv(env, "PUBLIC_URL", pubURL)
	}
	if relayOn {
		env = setEnv(env, "TRUST_PROXY", "loopback")
	}
	if v := strings.TrimSpace(bundle.Version); v != "" {
		env = setEnv(env, "SQUIRMY_VERSION", v)
	} else if v := strings.TrimSpace(s.appVersion); v != "" && v != "dev" {
		env = setEnv(env, "SQUIRMY_VERSION", v)
	}

	cmd.Env = env
	return cmd, nil
}

func (s *Supervisor) waitServerReady(ctx context.Context, port int, p *proc.Process) error {
	readyURL := fmt.Sprintf("http://127.0.0.1:%d/ready", port)
	deadline := time.NewTimer(s.readyTimeout)
	defer deadline.Stop()
	ticker := time.NewTicker(250 * time.Millisecond)
	defer ticker.Stop()

	for {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, readyURL, nil)
		if err == nil {
			resp, err := s.httpClient.Do(req)
			if err == nil {
				_, _ = io.Copy(io.Discard, resp.Body)
				_ = resp.Body.Close()
				if resp.StatusCode == http.StatusOK {
					return nil
				}
			}
		}

		select {
		case <-ctx.Done():
			return ctx.Err()
		case exitErr := <-p.Done():
			return fmt.Errorf("server exited before becoming ready: %w", exitErr)
		case <-deadline.C:
			return fmt.Errorf("timed out waiting for %s to return 200 OK", readyURL)
		case <-ticker.C:
		}
	}
}

func (s *Supervisor) stopServerProcess() {
	s.mu.Lock()
	p := s.serverProc
	stdin := s.serverStdin
	cancel := s.serverCancel
	s.serverProc = nil
	s.serverStdin = nil
	s.serverCancel = nil
	s.mu.Unlock()

	if cancel != nil {
		cancel()
	}
	if p == nil {
		if stdin != nil {
			_ = stdin.Close()
		}
		return
	}

	// Send graceful shutdown signal over supervised stdin pipe, then close stdin.
	if stdin != nil {
		_, _ = io.WriteString(stdin, "shutdown\n")
		_ = stdin.Close()
	}

	timer := time.NewTimer(s.stopTimeout)
	defer timer.Stop()

	select {
	case <-p.Done():
		return
	case <-timer.C:
		s.logs.Append("tray", "server did not exit within grace period; terminating forcefully")
		_ = p.TerminateGracefully(3 * time.Second)
	}
}

func (s *Supervisor) watchServerExit(ctx context.Context, p *proc.Process) {
	select {
	case <-ctx.Done():
		return
	case exitErr := <-p.Done():
		s.mu.Lock()
		if s.serverProc != p || !s.wantRunning {
			s.mu.Unlock()
			return
		}
		s.serverProc = nil
		if s.serverStdin != nil {
			_ = s.serverStdin.Close()
			s.serverStdin = nil
		}
		if time.Since(s.lastHealthyAt) > 60*time.Second {
			s.crashCount = 0
		}
		s.crashCount++
		attempt := s.crashCount
		s.mu.Unlock()

		s.logs.Append("tray", fmt.Sprintf("server exited unexpectedly (attempt %d): %v", attempt, exitErr))

		if attempt > 5 {
			s.setState(StateError, fmt.Sprintf("server crashed repeatedly (%v); inspect logs and restart manually", exitErr))
			return
		}

		backoff := time.Duration(1<<(attempt-1)) * time.Second
		if backoff > 30*time.Second {
			backoff = 30 * time.Second
		}
		s.setState(StateStartingServer, fmt.Sprintf("restarting in %s after unexpected exit", backoff))

		timer := time.NewTimer(backoff)
		defer timer.Stop()
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
		}

		s.opMu.Lock()
		s.mu.Lock()
		stillWanted := s.wantRunning
		s.mu.Unlock()
		if stillWanted {
			_ = s.startLocked(context.Background())
		}
		s.opMu.Unlock()
	}
}

// refreshSetupStatus asks the server whether first-admin setup is pending. ok is false
// when the server could not be asked.
func (s *Supervisor) refreshSetupStatus(port int) (needed, ok bool) {
	url := fmt.Sprintf("http://127.0.0.1:%d/api/v1/setup/status", port)
	resp, err := s.httpClient.Get(url)
	if err != nil {
		return false, false
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return false, false
	}
	var payload struct {
		SetupRequired bool `json:"setupRequired"`
		NeedsSetup    bool `json:"needsSetup"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		return false, false
	}
	needed = payload.SetupRequired || payload.NeedsSetup
	s.mu.Lock()
	if s.setupRequired != needed {
		s.setupRequired = needed
		s.broadcastLocked()
	}
	s.mu.Unlock()
	return needed, true
}

func (s *Supervisor) setupMarkerPath() string {
	return filepath.Join(s.paths.DataDir, "setup-complete")
}

// lanAllowed reports whether first-admin setup has been seen to finish on this install.
func (s *Supervisor) lanAllowed() bool {
	_, err := os.Stat(s.setupMarkerPath())
	return err == nil
}

// watchSetup polls the setup status until the first admin exists, records that, and
// restarts the server so it binds to the network if the owner asked for that. It stops
// when a newer start replaces it or the server is stopped.
func (s *Supervisor) watchSetup(port int, gen uint64) {
	for {
		needed, ok := s.refreshSetupStatus(port)
		s.mu.Lock()
		current := s.setupWatchGen == gen && s.wantRunning
		cfg := s.cfg
		s.mu.Unlock()
		if !current {
			return
		}
		if ok && !needed {
			if err := config.WriteFileAtomic(s.setupMarkerPath(), []byte("1\n"), 0o600); err != nil {
				s.logs.Append("tray", fmt.Sprintf("could not record finished setup: %v", err))
				return
			}
			if cfg.BindLAN || cfg.LANDiscovery {
				s.logs.Append("tray", "setup finished; restarting so Squirmy is reachable on your network")
				go func() { _ = s.Restart(context.Background()) }()
			}
			return
		}
		time.Sleep(2 * time.Second)
	}
}

// startRelayLocked creates and starts the outbound relay client.
func (s *Supervisor) startRelayLocked(cfg config.Config) error {
	s.stopRelay(context.Background())

	s.mu.Lock()
	id := s.relayIdentity
	s.mu.Unlock()
	if id == nil {
		var err error
		id, err = relay.LoadOrCreateIdentity(s.paths.RelayKeyFile)
		if err != nil {
			return fmt.Errorf("load relay identity: %w", err)
		}
		s.mu.Lock()
		s.relayIdentity = id
		s.mu.Unlock()
	}

	targetURL := fmt.Sprintf("http://127.0.0.1:%d", cfg.ServerPort)
	client, err := relay.NewClient(relay.ClientConfig{
		RelayURL:  cfg.Relay.URL,
		Slug:      cfg.Relay.Slug,
		Identity:  id,
		TargetURL: targetURL,
		Logger:    s.logs.SlogLogger("relay"),
		OnStatus: func(st relay.Status) {
			s.mu.Lock()
			s.relayStatus = st
			if st.PublicURL != "" && s.cfg.Relay.PublicURL != st.PublicURL {
				s.cfg.Relay.PublicURL = st.PublicURL
				_ = config.Save(s.paths.ConfigFile, s.cfg)
			}
			s.broadcastLocked()
			s.mu.Unlock()
		},
	})
	if err != nil {
		return err
	}

	if err := client.Start(context.Background()); err != nil {
		return err
	}

	s.mu.Lock()
	s.relayClient = client
	s.relayStatus = client.Status()
	s.broadcastLocked()
	s.mu.Unlock()
	return nil
}

func (s *Supervisor) stopRelay(ctx context.Context) {
	s.mu.Lock()
	c := s.relayClient
	s.relayClient = nil
	s.mu.Unlock()
	if c != nil {
		stopCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		_ = c.Stop(stopCtx)
		cancel()
	}
	s.mu.Lock()
	s.relayStatus = relay.Status{State: relay.StateDisconnected}
	s.broadcastLocked()
	s.mu.Unlock()
}

// RegisterRelay claims a slug on the relay server, enables relay access, and saves config.
// It returns needsRestart=true when the server is currently running and must be restarted
// for PUBLIC_URL and TRUST_PROXY=loopback to take effect.
func (s *Supervisor) RegisterRelay(ctx context.Context, relayURL, slug, token string) (*relay.RegisterResponse, bool, error) {
	relayURL = strings.TrimSpace(relayURL)
	if relayURL == "" {
		return nil, false, errors.New("enter the address of a relay server you run or trust")
	}
	slug = strings.TrimSpace(strings.ToLower(slug))
	if slug == "" {
		slug = relay.GenerateSlug()
	}
	if err := relay.ValidateSlug(slug); err != nil {
		return nil, false, err
	}

	s.mu.Lock()
	id := s.relayIdentity
	s.mu.Unlock()
	if id == nil {
		var err error
		id, err = relay.LoadOrCreateIdentity(s.paths.RelayKeyFile)
		if err != nil {
			return nil, false, err
		}
		s.mu.Lock()
		s.relayIdentity = id
		s.mu.Unlock()
	}

	resp, err := relay.Register(ctx, relayURL, id, relay.RegisterRequest{
		Slug:      slug,
		PublicKey: id.PublicKeyBase64(),
		Token:     strings.TrimSpace(token),
	})
	if err != nil {
		return nil, false, err
	}

	s.mu.Lock()
	s.cfg.Relay.Enabled = true
	s.cfg.Relay.URL = relayURL
	s.cfg.Relay.Slug = resp.Slug
	s.cfg.Relay.PublicURL = resp.PublicURL
	cfgCopy := s.cfg
	wasRunning := s.state == StateRunning
	s.broadcastLocked()
	s.mu.Unlock()

	if err := config.Save(s.paths.ConfigFile, cfgCopy); err != nil {
		return resp, false, err
	}
	s.logs.Append("relay", fmt.Sprintf("registered slug %q -> %s", resp.Slug, resp.PublicURL))

	return resp, wasRunning, nil
}

// ToggleRelay enables or disables the relay client cleanly and persists config.
// It returns needsRestart=true when the server is currently running and must be restarted
// for PUBLIC_URL and TRUST_PROXY changes to take effect.
func (s *Supervisor) ToggleRelay(ctx context.Context, enabled bool) (bool, error) {
	s.mu.Lock()
	if enabled && s.cfg.Relay.Slug == "" {
		s.mu.Unlock()
		return false, errors.New("claim a remote address before enabling remote access")
	}
	s.cfg.Relay.Enabled = enabled
	cfgCopy := s.cfg
	wasRunning := s.state == StateRunning
	s.broadcastLocked()
	s.mu.Unlock()

	if err := config.Save(s.paths.ConfigFile, cfgCopy); err != nil {
		return false, err
	}

	if !enabled {
		s.stopRelay(ctx)
	}
	return wasRunning, nil
}

// ReconnectRelay nudges an active relay client to drop and reconnect immediately.
func (s *Supervisor) ReconnectRelay() {
	s.mu.Lock()
	c := s.relayClient
	s.mu.Unlock()
	if c != nil {
		c.ReconnectNow()
	}
}

// RotateRelayIdentity generates a brand-new Ed25519 identity keypair for the relay tunnel.
func (s *Supervisor) RotateRelayIdentity(ctx context.Context) (string, error) {
	s.stopRelay(ctx)
	id, err := relay.RotateIdentity(s.paths.RelayKeyFile)
	if err != nil {
		return "", err
	}
	s.mu.Lock()
	s.relayIdentity = id
	s.cfg.Relay.Enabled = false
	s.cfg.Relay.Slug = ""
	s.cfg.Relay.PublicURL = ""
	cfgCopy := s.cfg
	s.broadcastLocked()
	s.mu.Unlock()

	if err := config.Save(s.paths.ConfigFile, cfgCopy); err != nil {
		return id.Fingerprint(), err
	}
	s.logs.Append("relay", fmt.Sprintf("rotated relay identity key (fingerprint %s)", id.Fingerprint()))
	return id.Fingerprint(), nil
}

// ApplyConfig validates, saves, and applies updated configuration settings without restarting
// the server. It returns true when the server is currently running and needs a restart for the
// changed settings to take effect.
func (s *Supervisor) ApplyConfig(_ context.Context, next config.Config) (bool, error) {
	next.Normalize()

	s.mu.Lock()
	prev := s.cfg
	wasRunning := s.state == StateRunning
	s.mu.Unlock()

	if !s.skipAutoStart && next.StartAtLogin != prev.StartAtLogin {
		if err := autostart.SetEnabled(next.StartAtLogin, ""); err != nil {
			s.logs.Append("tray", fmt.Sprintf("warning: update Start at Login failed: %v", err))
		}
	}
	if !s.skipSleepSync && next.PreventSleep != prev.PreventSleep {
		if err := s.sleepInhibitor.SetEnabled(next.PreventSleep); err != nil {
			s.logs.Append("tray", fmt.Sprintf("warning: update Prevent Sleep failed: %v", err))
		}
	}

	if err := config.Save(s.paths.ConfigFile, next); err != nil {
		return false, err
	}

	s.mu.Lock()
	s.cfg = next
	s.broadcastLocked()
	s.mu.Unlock()

	return wasRunning && serverConfigChanged(prev, next), nil
}

// UpdateConfig validates, saves, and applies updated configuration settings.
func (s *Supervisor) UpdateConfig(ctx context.Context, next config.Config, restartIfNeeded bool) error {
	needsRestart, err := s.ApplyConfig(ctx, next)
	if err != nil {
		return err
	}
	if restartIfNeeded && needsRestart {
		return s.Restart(ctx)
	}
	return nil
}

// SetStartAtLogin toggles Start at Login and persists config.
func (s *Supervisor) SetStartAtLogin(enabled bool) error {
	cfg := s.Config()
	cfg.StartAtLogin = enabled
	return s.UpdateConfig(context.Background(), cfg, false)
}

// SetPreventSleep toggles Prevent Sleep and persists config.
func (s *Supervisor) SetPreventSleep(enabled bool) error {
	cfg := s.Config()
	cfg.PreventSleep = enabled
	return s.UpdateConfig(context.Background(), cfg, false)
}

// BackupOptions constructs backup.Options wired to this supervisor's runtime, DB, and lifecycle.
func (s *Supervisor) BackupOptions() backup.Options {
	s.mu.Lock()
	cfg := s.cfg
	bundle := s.bundle
	s.mu.Unlock()

	dsn := strings.TrimSpace(cfg.DatabaseURL)
	if dsn == "" {
		dsn = s.pg.DSN()
	}

	return backup.Options{
		ServerDataDir: s.paths.ServerData,
		BackupsDir:    s.paths.BackupsDir,
		AppVersion:    s.appVersion,
		PGDumpPath:    bundle.PGDump,
		PGRestorePath: bundle.PGRestore,
		DatabaseURL:   dsn,
	}
}

// ErrRestoreInProgress is returned when a restore is asked for while another is running.
var ErrRestoreInProgress = errors.New("a backup restore is already running; wait for it to finish")

// BeginRestore reserves the single restore slot. Follow it with RunRestore, or with
// EndRestore if the restore does not go ahead.
func (s *Supervisor) BeginRestore() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.restoring {
		return ErrRestoreInProgress
	}
	s.restoring = true
	return nil
}

// EndRestore releases the slot BeginRestore reserved.
func (s *Supervisor) EndRestore() {
	s.mu.Lock()
	s.restoring = false
	s.mu.Unlock()
}

// RunRestore applies a staged archive and releases the restore slot. It holds the
// lifecycle lock from stopping the server until it is running again, so a start,
// restart, config change or update waits for the restore instead of running inside it.
func (s *Supervisor) RunRestore(ctx context.Context, stageDir string) error {
	defer s.EndRestore()
	s.opMu.Lock()
	defer s.opMu.Unlock()

	opts := s.BackupOptions()
	opts.StopServer = func(ctx context.Context) error { return s.stopLocked(ctx, false) }
	opts.StartServer = s.startLocked
	err := backup.ApplyStagedRestore(ctx, stageDir, opts)
	if errors.Is(err, backup.ErrLeftStopped) {
		s.setState(StateError, err.Error())
	}
	return err
}

// CheckUpdates queries and verifies the signed update manifest.
func (s *Supervisor) CheckUpdates(ctx context.Context) (*updater.CheckResult, error) {
	cfg := s.Config()
	curVer := s.appVersion
	if cfg.ActiveVersion != "" {
		curVer = cfg.ActiveVersion
	}
	u := updater.New(cfg.UpdateManifest, s.paths.RuntimeDir, curVer, nil)
	res, err := u.Check(ctx)
	if err != nil {
		return nil, err
	}
	s.mu.Lock()
	s.lastUpdateInfo = res
	s.mu.Unlock()
	return res, nil
}

// PrepareUpdateInstall ensures a signed update check has succeeded and an update is available.
func (s *Supervisor) PrepareUpdateInstall(ctx context.Context) (*updater.CheckResult, error) {
	s.mu.Lock()
	checked := s.lastUpdateInfo
	s.mu.Unlock()

	if checked == nil || checked.Manifest == nil {
		var err error
		checked, err = s.CheckUpdates(ctx)
		if err != nil {
			return nil, err
		}
	}
	if !checked.UpdateAvailable {
		return nil, errors.New("already running the latest version")
	}
	return checked, nil
}

// InstallUpdate downloads, verifies, and activates the latest checked update with automatic rollback.
func (s *Supervisor) InstallUpdate(ctx context.Context) error {
	checked, err := s.PrepareUpdateInstall(ctx)
	if err != nil {
		return err
	}

	cfg := s.Config()
	curVer := s.appVersion
	if cfg.ActiveVersion != "" {
		curVer = cfg.ActiveVersion
	}
	u := updater.New(cfg.UpdateManifest, s.paths.RuntimeDir, curVer, nil)
	s.logs.Append("tray", fmt.Sprintf("installing signed update %s", checked.LatestVersion))
	return u.Install(ctx, checked.Manifest, s.SwitchRuntimeVersion)
}

func serverConfigChanged(a, b config.Config) bool {
	if a.ServerPort != b.ServerPort ||
		a.BindLAN != b.BindLAN ||
		a.LANDiscovery != b.LANDiscovery ||
		a.DatabaseURL != b.DatabaseURL ||
		a.PublicURL != b.PublicURL ||
		a.InboxPath != b.InboxPath ||
		a.LogLevel != b.LogLevel ||
		a.Relay != b.Relay {
		return true
	}
	if len(a.MusicFolders) != len(b.MusicFolders) {
		return true
	}
	for i := range a.MusicFolders {
		if a.MusicFolders[i] != b.MusicFolders[i] {
			return true
		}
	}
	return false
}

func setEnv(env []string, key, value string) []string {
	prefix := key + "="
	for i, kv := range env {
		if strings.HasPrefix(kv, prefix) {
			env[i] = prefix + value
			return env
		}
	}
	return append(env, prefix+value)
}

func streamPipe(r io.Reader, fn func(string)) {
	scanner := bufio.NewScanner(r)
	scanner.Buffer(make([]byte, 0, 64*1024), 1024*1024)
	for scanner.Scan() {
		fn(scanner.Text())
	}
}
