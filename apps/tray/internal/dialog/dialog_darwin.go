//go:build darwin

package dialog

import (
	"context"
	"fmt"
	"os/exec"
	"strings"
)

func pickFolderPlatform(ctx context.Context, title string) (string, error) {
	escaped := strings.ReplaceAll(title, `\`, `\\`)
	escaped = strings.ReplaceAll(escaped, `"`, `\"`)
	script := fmt.Sprintf(`POSIX path of (choose folder with prompt "%s")`, escaped)
	cmd := exec.CommandContext(ctx, "osascript", "-e", script)
	out, err := cmd.CombinedOutput()
	if err != nil {
		msg := strings.TrimSpace(string(out))
		if strings.Contains(msg, "-128") || strings.Contains(strings.ToLower(msg), "cancel") {
			return "", ErrCancelled
		}
		return "", fmt.Errorf("folder picker failed: %w: %s", err, msg)
	}
	chosen := strings.TrimRight(strings.TrimSpace(string(out)), "/")
	if chosen == "" {
		return "", ErrCancelled
	}
	return chosen, nil
}
