package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/IsaacThoman/squirmy/apps/tray/internal/autostart"
	"github.com/IsaacThoman/squirmy/apps/tray/internal/browser"
	"github.com/IsaacThoman/squirmy/apps/tray/internal/config"
	"github.com/IsaacThoman/squirmy/apps/tray/internal/supervisor"
	"github.com/IsaacThoman/squirmy/apps/tray/internal/tray"
	"github.com/IsaacThoman/squirmy/apps/tray/internal/webui"
)

// Version is set at build time via -ldflags "-X main.Version=...".
var Version = "dev"

func main() {
	var (
		headless        bool
		dataDir         string
		runtimeDir      string
		controlAddr     string
		noOpen          bool
		printControlURL bool
		showVersion     bool
	)

	flag.BoolVar(&headless, "headless", false, "Run without a native system tray icon (for servers, NAS, CI, and tests)")
	flag.StringVar(&dataDir, "data-dir", "", "Override OS data directory")
	flag.StringVar(&runtimeDir, "runtime-dir", "", "Override bundled runtime directory")
	flag.StringVar(&controlAddr, "control-addr", "127.0.0.1:0", "Local loopback listen address for the control UI")
	flag.BoolVar(&noOpen, "no-open", false, "Do not automatically open the browser on launch")
	flag.BoolVar(&printControlURL, "print-control-url", false, "Print the local control UI URL and auth token to stdout")
	flag.BoolVar(&showVersion, "version", false, "Print version and exit")
	flag.Parse()

	if showVersion {
		fmt.Printf("squirmy-tray %s\n", Version)
		return
	}

	paths, err := config.ResolvePaths(dataDir, runtimeDir)
	if err != nil {
		fmt.Fprintf(os.Stderr, "squirmy-tray: resolve paths: %v\n", err)
		os.Exit(1)
	}
	if err := paths.EnsureDirs(); err != nil {
		fmt.Fprintf(os.Stderr, "squirmy-tray: prepare directories: %v\n", err)
		os.Exit(1)
	}

	lock, err := config.AcquireLock(paths.LockFile)
	if err != nil {
		if errors.Is(err, config.ErrAlreadyRunning) {
			if !headless && !noOpen {
				if info, infoErr := config.LoadControlInfo(paths.ControlInfo); infoErr == nil && info.URL != "" {
					target := fmt.Sprintf("%s/?token=%s", info.URL, info.Token)
					if localURL := probeRunningLocalURL(info); localURL != "" {
						target = localURL
					}
					_ = browser.OpenURL(target)
					return
				}
			}
			fmt.Fprintln(os.Stderr, "squirmy-tray: another instance is already running for this data directory")
			os.Exit(1)
		}
		fmt.Fprintf(os.Stderr, "squirmy-tray: lock failed: %v\n", err)
		os.Exit(1)
	}
	defer func() {
		_ = os.Remove(paths.ControlInfo)
		_ = lock.Release()
	}()

	cfg, err := config.Load(paths.ConfigFile)
	if err != nil {
		fmt.Fprintf(os.Stderr, "squirmy-tray: warning: load config failed (%v); using defaults\n", err)
	}

	sup, err := supervisor.New(supervisor.Options{
		Paths:         paths,
		AppVersion:    Version,
		InitialConfig: cfg,
	})
	if err != nil {
		fmt.Fprintf(os.Stderr, "squirmy-tray: init supervisor: %v\n", err)
		os.Exit(1)
	}

	if !headless {
		if err := autostart.RefreshIfEnabled(); err != nil {
			sup.Logs().Append("tray", fmt.Sprintf("warning: refresh start-at-login entry failed: %v", err))
		}
	}

	uiServer, err := webui.New(sup, controlAddr)
	if err != nil {
		fmt.Fprintf(os.Stderr, "squirmy-tray: start control server: %v\n", err)
		os.Exit(1)
	}

	sup.SetControlEndpoint(uiServer.BaseURL(), uiServer.Token())

	_ = config.SaveControlInfo(paths.ControlInfo, config.ControlInfo{
		URL:   uiServer.BaseURL(),
		Token: uiServer.Token(),
		PID:   os.Getpid(),
	})

	sup.Logs().Append("tray", fmt.Sprintf("squirmy-tray %s listening on %s", Version, uiServer.BaseURL()))
	// The token is only printed when asked for: --headless runs under systemd, whose
	// journal other users and log collectors can read. It is always in the 0600
	// control file.
	if printControlURL {
		fmt.Printf("CONTROL_URL=%s\nCONTROL_TOKEN=%s\nCONTROL_AUTH_URL=%s\n",
			uiServer.BaseURL(),
			uiServer.Token(),
			uiServer.AuthURL(""),
		)
	} else if headless {
		fmt.Printf("CONTROL_URL=%s\nCONTROL_INFO=%s\n", uiServer.BaseURL(), paths.ControlInfo)
	}

	sigCtx, stopSignals := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stopSignals()

	sup.StartBackgroundServices(sigCtx)

	go func() {
		if err := uiServer.Serve(); err != nil {
			sup.Logs().Append("tray", fmt.Sprintf("control server error: %v", err))
		}
	}()

	go func() {
		if err := sup.Start(sigCtx); err != nil && !errors.Is(err, context.Canceled) && !errors.Is(err, supervisor.ErrClosed) {
			sup.Logs().Append("tray", fmt.Sprintf("startup error: %v", err))
		}
	}()

	if !headless && !noOpen {
		snap := sup.Snapshot()
		if snap.State == supervisor.StateRunning && snap.LocalURL != "" {
			_ = browser.OpenURL(snap.LocalURL)
		} else {
			_ = browser.OpenURL(uiServer.AuthURL(""))
		}
	}

	var shutdownOnce sync.Once
	shutdown := func() {
		shutdownOnce.Do(func() {
			ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
			defer cancel()
			// Stop managed processes (relay, Node, adapters, embedded Postgres)
			// before closing the Control UI HTTP server: an open /api/events SSE
			// tab keeps http.Server.Shutdown waiting until its deadline, which
			// would otherwise starve Postgres teardown on SIGTERM / launchd stop.
			sup.Close(ctx)
			uiCtx, uiCancel := context.WithTimeout(context.Background(), 2*time.Second)
			defer uiCancel()
			_ = uiServer.Close(uiCtx)
		})
	}
	// On macOS, fyne.io/systray's Quit stops NSApp without firing
	// applicationWillTerminate, so OnQuit does not run on SIGTERM or menu Quit.
	// Deferring shutdown here ensures embedded Postgres, Node, adapters, and
	// relay always stop before control.json and the instance lock are released.
	defer shutdown()

	if headless {
		<-sigCtx.Done()
		sup.Logs().Append("tray", "shutdown signal received")
		shutdown()
		return
	}

	if sigCtx.Err() != nil {
		return
	}

	tray.Run(sigCtx, tray.Options{
		Supervisor: sup,
		ControlUI:  uiServer,
		OnQuit:     shutdown,
	})
}

func probeRunningLocalURL(info config.ControlInfo) string {
	ctx, cancel := context.WithTimeout(context.Background(), 1500*time.Millisecond)
	defer cancel()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(info.URL, "/")+"/api/status", nil)
	if err != nil {
		return ""
	}
	req.Header.Set("X-Tray-Token", info.Token)
	resp, err := (&http.Client{Timeout: 1500 * time.Millisecond}).Do(req)
	if err != nil {
		return ""
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return ""
	}
	var snap struct {
		State    supervisor.State `json:"state"`
		LocalURL string           `json:"localUrl"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&snap); err != nil {
		return ""
	}
	if snap.State == supervisor.StateRunning && snap.LocalURL != "" {
		return snap.LocalURL
	}
	return ""
}
