//go:build linux

package autostart

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

func desktopPath() (string, error) {
	if xdg := os.Getenv("XDG_CONFIG_HOME"); xdg != "" {
		return filepath.Join(xdg, "autostart", "squirmy.desktop"), nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(home, ".config", "autostart", "squirmy.desktop"), nil
}

// IsEnabled reports whether ~/.config/autostart/squirmy.desktop exists.
func IsEnabled() bool {
	p, err := desktopPath()
	if err != nil {
		return false
	}
	_, err = os.Stat(p)
	return err == nil
}

// SetEnabled creates or removes the XDG autostart desktop entry.
func SetEnabled(enabled bool, exePath string) error {
	p, err := desktopPath()
	if err != nil {
		return err
	}
	if !enabled {
		if err := os.Remove(p); err != nil && !os.IsNotExist(err) {
			return fmt.Errorf("remove desktop entry: %w", err)
		}
		return nil
	}
	if exePath == "" {
		exePath, err = os.Executable()
		if err != nil {
			return err
		}
	}
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		return err
	}
	escaped := strings.ReplaceAll(exePath, `"`, `\"`)
	entry := fmt.Sprintf(`[Desktop Entry]
Type=Application
Version=1.0
Name=Squirmy
Comment=Self-hosted music server
Exec="%s" --no-open
Terminal=false
X-GNOME-Autostart-enabled=true
`, escaped)

	return os.WriteFile(p, []byte(entry), 0o644)
}
