//go:build windows

package autostart

import (
	"errors"
	"fmt"
	"os"

	"golang.org/x/sys/windows/registry"
)

const (
	runKeyPath = `Software\Microsoft\Windows\CurrentVersion\Run`
	valueName  = "Squirmy"
)

// IsEnabled reports whether the Windows Run registry entry is present.
func IsEnabled() bool {
	k, err := registry.OpenKey(registry.CURRENT_USER, runKeyPath, registry.QUERY_VALUE)
	if err != nil {
		return false
	}
	defer k.Close()
	_, _, err = k.GetStringValue(valueName)
	return err == nil
}

// SetEnabled configures or removes the Windows HKCU Run entry.
func SetEnabled(enabled bool, exePath string) error {
	k, _, err := registry.CreateKey(registry.CURRENT_USER, runKeyPath, registry.SET_VALUE)
	if err != nil {
		return fmt.Errorf("open registry Run key: %w", err)
	}
	defer k.Close()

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
