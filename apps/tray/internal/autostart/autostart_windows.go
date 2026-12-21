//go:build windows

package autostart

import (
	"errors"
	"fmt"
	"os"
	"strings"

	"golang.org/x/sys/windows/registry"
)

const (
	runKeyPath      = `Software\Microsoft\Windows\CurrentVersion\Run`
	valueName       = "SquirmyServer"
	legacyValueName = "Squirmy"
)

func isTrayCommand(val string) bool {
	return strings.Contains(strings.ToLower(val), "squirmy-tray.exe")
}

// IsEnabled reports whether the Windows Run registry entry is present.
func IsEnabled() bool {
	k, err := registry.OpenKey(registry.CURRENT_USER, runKeyPath, registry.QUERY_VALUE)
	if err != nil {
		return false
	}
	defer k.Close()
	if _, _, err := k.GetStringValue(valueName); err == nil {
		return true
	}
	if legacy, _, err := k.GetStringValue(legacyValueName); err == nil && isTrayCommand(legacy) {
		return true
	}
	return false
}

// SetEnabled configures or removes the Windows HKCU Run entry.
func SetEnabled(enabled bool, exePath string) error {
	k, _, err := registry.CreateKey(registry.CURRENT_USER, runKeyPath, registry.QUERY_VALUE|registry.SET_VALUE)
	if err != nil {
		return fmt.Errorf("open registry Run key: %w", err)
	}
	defer k.Close()

	// Remove the legacy value name only when it targets squirmy-tray.exe so we
	// never touch a Run entry belonging to the Squirmy desktop client.
	if legacy, _, err := k.GetStringValue(legacyValueName); err == nil && isTrayCommand(legacy) {
		_ = k.DeleteValue(legacyValueName)
	}

	if !enabled {
		if err := k.DeleteValue(valueName); err != nil && !errors.Is(err, registry.ErrNotExist) {
			return fmt.Errorf("delete registry value: %w", err)
		}
		return nil
	}

	if exePath == "" {
		exePath, err = os.Executable()
		if err != nil {
			return err
		}
	}
	cmdLine := fmt.Sprintf(`"%s" --no-open`, exePath)
	if err := k.SetStringValue(valueName, cmdLine); err != nil {
		return fmt.Errorf("set registry value: %w", err)
	}
	return nil
}

// RefreshIfEnabled migrates a legacy tray Run entry or updates a stale install
// path (for example, moving from Programs\Squirmy to Programs\Squirmy Server).
func RefreshIfEnabled() error {
	k, err := registry.OpenKey(registry.CURRENT_USER, runKeyPath, registry.QUERY_VALUE)
	if err != nil {
		if errors.Is(err, registry.ErrNotExist) {
			return nil
		}
		return fmt.Errorf("open registry Run key: %w", err)
	}
	currentVal, _, currentErr := k.GetStringValue(valueName)
	legacyVal, _, legacyErr := k.GetStringValue(legacyValueName)
	k.Close()

	hasCurrent := currentErr == nil
	hasLegacyTray := legacyErr == nil && isTrayCommand(legacyVal)
	if !hasCurrent && !hasLegacyTray {
		return nil
	}

	exePath, err := os.Executable()
	if err != nil {
		return err
	}
	desired := fmt.Sprintf(`"%s" --no-open`, exePath)
	if hasCurrent && currentVal == desired && !hasLegacyTray {
		return nil
	}
	return SetEnabled(true, exePath)
}
