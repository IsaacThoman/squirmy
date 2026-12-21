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
	return writeDesktopEntry(p, exePath)
}

// RefreshIfEnabled updates an existing autostart entry when the binary path or
// desktop display name has changed.
func RefreshIfEnabled() error {
	p, err := desktopPath()
	if err != nil {
		return err
	}
	data, err := os.ReadFile(p)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return fmt.Errorf("read desktop entry: %w", err)
	}
	exePath, err := os.Executable()
	if err != nil {
		return err
	}
	expected := renderDesktopEntry(exePath)
	if string(data) == expected {
		return nil
	}
	return writeDesktopEntry(p, exePath)
}

func renderDesktopEntry(exePath string) string {
	escaped := strings.ReplaceAll(exePath, `"`, `\"`)
	return fmt.Sprintf(`[Desktop Entry]
Type=Application
Version=1.0
Name=Squirmy Server
Comment=Self-hosted music server
Exec="%s" --no-open
Terminal=false
X-GNOME-Autostart-enabled=true
`, escaped)
}

func writeDesktopEntry(p, exePath string) error {
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		return err
	}
	return os.WriteFile(p, []byte(renderDesktopEntry(exePath)), 0o644)
}
