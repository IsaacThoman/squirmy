//go:build linux

package dialog

import (
	"context"
	"errors"
	"fmt"
	"os/exec"
	"strings"
)

func pickFolderPlatform(ctx context.Context, title string) (string, error) {
	if zenity, err := exec.LookPath("zenity"); err == nil {
		cmd := exec.CommandContext(ctx, zenity, "--file-selection", "--directory", "--title="+title)
		out, runErr := cmd.CombinedOutput()
		if runErr != nil {
			var exitErr *exec.ExitError
			if errors.As(runErr, &exitErr) && exitErr.ExitCode() == 1 {
				return "", ErrCancelled
			}
			return "", fmt.Errorf("zenity failed: %w: %s", runErr, strings.TrimSpace(string(out)))
		}
		chosen := strings.TrimSpace(string(out))
		if chosen == "" {
			return "", ErrCancelled
		}
		return chosen, nil
	}

	if kdialog, err := exec.LookPath("kdialog"); err == nil {
		cmd := exec.CommandContext(ctx, kdialog, "--getexistingdirectory", ".", "--title", title)
		out, runErr := cmd.CombinedOutput()
		if runErr != nil {
			var exitErr *exec.ExitError
			if errors.As(runErr, &exitErr) && exitErr.ExitCode() == 1 {
				return "", ErrCancelled
			}
			return "", fmt.Errorf("kdialog failed: %w: %s", runErr, strings.TrimSpace(string(out)))
		}
		chosen := strings.TrimSpace(string(out))
		if chosen == "" {
			return "", ErrCancelled
		}
		return chosen, nil
	}

	return "", errors.New("no graphical folder picker found (install zenity or kdialog, or enter path manually)")
}
