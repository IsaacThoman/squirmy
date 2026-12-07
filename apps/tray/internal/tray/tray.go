package tray

import (
	"context"
	"fmt"
	"runtime"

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

func onReady(ctx context.Context, opts Options) {
	if runtime.GOOS == "darwin" {
		systray.SetTemplateIcon(iconPNG, iconPNG)
	} else {
		systray.SetIcon(platformIcon())
	}
	systray.SetTooltip("Squirmy Music Server")

	mStatus := systray.AddMenuItem("Squirmy — Starting…", "Current server status")
	mStatus.Disable()

	mOpenApp := systray.AddMenuItem("Open Squirmy", "Open Squirmy web player")
	mConnect := systray.AddMenuItem("Connect Phone & TV…", "Show local & remote QR codes")
	mManage := systray.AddMenuItem("Manage Server…", "Open Squirmy Control")

	systray.AddSeparator()

	mRelay := systray.AddMenuItem("Remote Access: Off", "Manage remote access relay")
	mRestart := systray.AddMenuItem("Restart Server", "Restart Squirmy server")
	mStartStop := systray.AddMenuItem("Stop Server", "Start or stop Squirmy server")

	systray.AddSeparator()

	initialCfg := opts.Supervisor.Config()
	mAutoStart := systray.AddMenuItemCheckbox("Start at Login", "Launch Squirmy when you log in", initialCfg.StartAtLogin)
	mPreventSleep := systray.AddMenuItemCheckbox("Prevent Sleep", "Keep computer awake while running", initialCfg.PreventSleep)
	mUpdates := systray.AddMenuItem("Check for Updates…", "Check for signed runtime updates")
	mLogsFolder := systray.AddMenuItem("Open Logs Folder", "Reveal logs folder")
	mDataFolder := systray.AddMenuItem("Open Data Folder", "Reveal data folder")

	systray.AddSeparator()

	mQuit := systray.AddMenuItem("Quit Squirmy", "Stop server and exit")

	applySnap := func(snap supervisor.Snapshot) {
		switch snap.State {
		case supervisor.StateRunning:
			mStatus.SetTitle("Squirmy — Running")
			mOpenApp.Enable()
			mStartStop.SetTitle("Stop Server")
			mStartStop.Enable()
			mRestart.Enable()
		case supervisor.StateStartingPG, supervisor.StateStartingServer:
			mStatus.SetTitle("Starting…")
			mOpenApp.Disable()
			mStartStop.SetTitle("Stop Server")
			mStartStop.Enable()
			mRestart.Disable()
		case supervisor.StateStopping:
			mStatus.SetTitle("Stopping…")
			mOpenApp.Disable()
			mStartStop.Disable()
			mRestart.Disable()
		case supervisor.StateError:
			mStatus.SetTitle("Error — Open Logs")
			mOpenApp.Disable()
			mStartStop.SetTitle("Start Server")
			mStartStop.Enable()
			mRestart.Enable()
		default:
			mStatus.SetTitle("Squirmy — Stopped")
			mOpenApp.Disable()
			mStartStop.SetTitle("Start Server")
			mStartStop.Enable()
			mRestart.Disable()
		}

		if !snap.RelayEnabled {
			mRelay.SetTitle("Remote Access: Off")
		} else {
			switch snap.RelayStatus.State {
			case relay.StateConnected:
				mRelay.SetTitle("Remote Access: Connected")
			case relay.StateConnecting:
				mRelay.SetTitle("Remote Access: Connecting…")
			case relay.StateError:
				mRelay.SetTitle("Remote Access: Error")
			default:
				mRelay.SetTitle("Remote Access: Disconnected")
			}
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
				snap := opts.Supervisor.Snapshot()
				_ = browser.OpenURL(snap.LocalURL)
			case <-mConnect.ClickedCh:
				_ = browser.OpenURL(opts.ControlUI.AuthURL("#connect"))
			case <-mManage.ClickedCh:
				_ = browser.OpenURL(opts.ControlUI.AuthURL(""))
			case <-mRelay.ClickedCh:
				_ = browser.OpenURL(opts.ControlUI.AuthURL("#relay"))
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
			case <-mUpdates.ClickedCh:
				_ = browser.OpenURL(opts.ControlUI.AuthURL("#updates"))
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
