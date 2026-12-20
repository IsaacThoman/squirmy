//go:build !windows

package browser

import (
	"fmt"
	"os/exec"
	"runtime"
)

func openURLPlatform(target string) error {
	var cmd *exec.Cmd
	if runtime.GOOS == "darwin" {
		cmd = exec.Command("open", target)
	} else {
		cmd = exec.Command("xdg-open", target)
	}
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("open url %s: %w", target, err)
	}
	go func() { _ = cmd.Wait() }()
	return nil
}

func openFolderPlatform(dir string) error {
	var cmd *exec.Cmd
	if runtime.GOOS == "darwin" {
		cmd = exec.Command("open", dir)
	} else {
		cmd = exec.Command("xdg-open", dir)
	}
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("open folder %s: %w", dir, err)
	}
	go func() { _ = cmd.Wait() }()
	return nil
}
