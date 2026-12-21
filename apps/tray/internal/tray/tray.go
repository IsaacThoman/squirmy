package tray

import (
	"context"
	"fmt"
	"runtime"
	"strings"

	"fyne.io/systray"
	"github.com/IsaacThoman/squirmy/apps/tray/internal/browser"
	"github.com/IsaacThoman/squirmy/apps/tray/internal/supervisor"
	"github.com/IsaacThoman/squirmy/apps/tray/internal/webui"
	relay "github.com/IsaacThoman/squirmy/packages/relay-go"
)

// Options configures the native system tray UI.
type Options struct {
	Supervisor *supervisor.Supervisor
	ControlUI  *webui.Server
	OnQuit     func()
}

// Run blocks on the OS system tray event loop until Quit is requested or ctx is cancelled.
func Run(ctx context.Context, opts Options) {
	go func() {
		<-ctx.Done()
		systray.Quit()
	}()

	systray.Run(func() {
		onReady(ctx, opts)
	}, func() {
		if opts.OnQuit != nil {
			opts.OnQuit()
		}
	})
}

func menuLabelForOS(goos, label string) string {
	// Win32 native menus treat a single '&' as a mnemonic prefix unless doubled.
	if goos == "windows" {
		return strings.ReplaceAll(label, "&", "&&")
	}
	return label
}

func menuLabel(label string) string {
	return menuLabelForOS(runtime.GOOS, label)
}

func statusTitle(snap supervisor.Snapshot) string {
	switch snap.State {
	case supervisor.StateRunning:
		if snap.RelayEnabled && snap.RelayStatus.State == relay.StateConnected {
			return "Squirmy Server — Running (Remote)"
		}
		return "Squirmy Server — Running"
	case supervisor.StateStartingPG, supervisor.StateStartingServer:
		return "Squirmy Server — Starting…"
	case supervisor.StateStopping:
		return "Squirmy Server — Stopping…"
	case supervisor.StateError:
		return "Squirmy Server — Error"
	default:
		return "Squirmy Server — Stopped"
	}
}

func onReady(ctx context.Context, opts Options) {
	if runtime.GOOS == "darwin" {
		systray.SetTemplateIcon(templateIconPNG, iconPNG)
	} else {
		systray.SetIcon(platformIcon())
	}
	systray.SetTooltip("Squirmy Server")

	mStatus := systray.AddMenuItem(menuLabel("Squirmy Server — Starting…"), "Current server status")
	mStatus.Disable()

	mOpenApp := systray.AddMenuItem(menuLabel("Open Squirmy Web"), "Open Squirmy web player")
	mConnect := systray.AddMenuItem(menuLabel("Connect & Remote Access…"), "Open QR connect and remote access settings")
	mAdminHost := systray.AddMenuItem(menuLabel("Admin & Host Settings…"), "Open server settings, backups, updates, and logs")

	systray.AddSeparator()

	mRestart := systray.AddMenuItem(menuLabel("Restart Server"), "Restart Squirmy Server")
	mStartStop := systray.AddMenuItem(menuLabel("Stop Server"), "Start or stop Squirmy Server")

	systray.AddSeparator()

	initialCfg := opts.Supervisor.Config()
	mAutoStart := systray.AddMenuItemCheckbox(menuLabel("Start Server at Login"), "Launch Squirmy Server when you log in", initialCfg.StartAtLogin)
	mPreventSleep := systray.AddMenuItemCheckbox(menuLabel("Prevent Sleep"), "Keep computer awake while Squirmy Server is running", initialCfg.PreventSleep)
	mLogsFolder := systray.AddMenuItem(menuLabel("Open Logs Folder"), "Reveal logs folder")
	mDataFolder := systray.AddMenuItem(menuLabel("Open Data Folder"), "Reveal data folder")

	systray.AddSeparator()

	mQuit := systray.AddMenuItem(menuLabel("Quit Squirmy Server"), "Stop server and exit")

	openRoute := func(next string) {
		snap := opts.Supervisor.Snapshot()
		if snap.State == supervisor.StateRunning && snap.LocalURL != "" {
			_ = browser.OpenURL(snap.LocalURL + next)
			return
		}
		_ = browser.OpenURL(opts.ControlUI.AuthURL(next))
	}

	applySnap := func(snap supervisor.Snapshot) {
		mStatus.SetTitle(menuLabel(statusTitle(snap)))
		switch snap.State {
		case supervisor.StateRunning:
			mStartStop.SetTitle(menuLabel("Stop Server"))
			mStartStop.Enable()
			mRestart.Enable()
		case supervisor.StateStartingPG, supervisor.StateStartingServer:
			mStartStop.SetTitle(menuLabel("Stop Server"))
			mStartStop.Enable()
			mRestart.Disable()
		case supervisor.StateStopping:
			mStartStop.Disable()
			mRestart.Disable()
		case supervisor.StateError:
			mStartStop.SetTitle(menuLabel("Start Server"))
			mStartStop.Enable()
			mRestart.Enable()
		default:
			mStartStop.SetTitle(menuLabel("Start Server"))
			mStartStop.Enable()
			mRestart.Disable()
		}

		if snap.StartAtLogin {
			mAutoStart.Check()
		} else {
			mAutoStart.Uncheck()
		}
		if snap.PreventSleep {
			mPreventSleep.Check()
		} else {
			mPreventSleep.Uncheck()
		}
	}

	applySnap(opts.Supervisor.Snapshot())
	subCh := opts.Supervisor.Subscribe()

	go func() {
		defer opts.Supervisor.Unsubscribe(subCh)
		for {
			select {
			case <-ctx.Done():
				return
			case snap, ok := <-subCh:
				if !ok {
					return
				}
				applySnap(snap)
			case <-mOpenApp.ClickedCh:
				openRoute("")
			case <-mConnect.ClickedCh:
				openRoute("/admin/connect")
			case <-mAdminHost.ClickedCh:
				openRoute("/admin/host")
			case <-mRestart.ClickedCh:
				go func() {
					if err := opts.Supervisor.Restart(context.Background()); err != nil {
						opts.Supervisor.Logs().Append("tray", fmt.Sprintf("restart error: %v", err))
					}
				}()
			case <-mStartStop.ClickedCh:
				snap := opts.Supervisor.Snapshot()
				if snap.State == supervisor.StateStopped || snap.State == supervisor.StateError {
					go func() { _ = opts.Supervisor.Start(context.Background()) }()
				} else {
					go func() { _ = opts.Supervisor.Stop(context.Background()) }()
				}
			case <-mAutoStart.ClickedCh:
				next := !mAutoStart.Checked()
				if err := opts.Supervisor.SetStartAtLogin(next); err != nil {
					opts.Supervisor.Logs().Append("tray", fmt.Sprintf("start at login toggle failed: %v", err))
				}
			case <-mPreventSleep.ClickedCh:
				next := !mPreventSleep.Checked()
				if err := opts.Supervisor.SetPreventSleep(next); err != nil {
					opts.Supervisor.Logs().Append("tray", fmt.Sprintf("prevent sleep toggle failed: %v", err))
				}
			case <-mLogsFolder.ClickedCh:
				_ = browser.OpenFolder(opts.Supervisor.Paths().LogsDir)
			case <-mDataFolder.ClickedCh:
				_ = browser.OpenFolder(opts.Supervisor.Paths().DataDir)
			case <-mQuit.ClickedCh:
				systray.Quit()
				return
			}
		}
	}()
}
