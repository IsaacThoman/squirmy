package browser

import (
	"fmt"
	"os/exec"
	"runtime"

	"github.com/IsaacThoman/squirmy/apps/tray/internal/proc"
)

// OpenURL opens an HTTP(S) URL in the user's default web browser.
func OpenURL(target string) error {
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "darwin":
		cmd = exec.Command("open", target)
	case "windows":
		cmd = exec.Command("rundll32.exe", "url.dll,FileProtocolHandler", target)
		proc.ConfigureHidden(cmd)
	default:
		cmd = exec.Command("xdg-open", target)
	}
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("open url %s: %w", target, err)
	}
	go func() { _ = cmd.Wait() }()
	return nil
}

// OpenFolder reveals a directory in the native OS file manager.
func OpenFolder(dir string) error {
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "darwin":
		cmd = exec.Command("open", dir)
	case "windows":
		cmd = exec.Command("explorer.exe", dir)
		proc.ConfigureHidden(cmd)
	default:
		cmd = exec.Command("xdg-open", dir)
	}
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("open folder %s: %w", dir, err)
	}
	go func() { _ = cmd.Wait() }()
	return nil
}
