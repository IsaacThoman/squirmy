//go:build darwin

package autostart

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

const plistName = "app.squirmy.tray.plist"

func plistPath() (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(home, "Library", "LaunchAgents", plistName), nil
}

// IsEnabled reports whether Start at Login is currently configured.
func IsEnabled() bool {
	p, err := plistPath()
	if err != nil {
		return false
	}
	_, err = os.Stat(p)
	return err == nil
}

// SetEnabled enables or disables launching Squirmy Server at macOS login.
func SetEnabled(enabled bool, exePath string) error {
	p, err := plistPath()
	if err != nil {
		return err
	}
	if !enabled {
		if err := os.Remove(p); err != nil && !os.IsNotExist(err) {
			return fmt.Errorf("remove LaunchAgent: %w", err)
		}
		return nil
	}
	if exePath == "" {
		exePath, err = os.Executable()
		if err != nil {
			return err
		}
	}
	return writePlist(p, exePath)
}

// RefreshIfEnabled updates an existing LaunchAgent plist when the running binary
// has moved (for example, upgrading from Squirmy.app to Squirmy Server.app).
func RefreshIfEnabled() error {
	p, err := plistPath()
	if err != nil {
		return err
	}
	exePath, err := os.Executable()
	if err != nil {
		return err
	}
	_, err = refreshPlist(p, exePath)
	return err
}

func refreshPlist(p, currentExe string) (bool, error) {
	data, err := os.ReadFile(p)
	if err != nil {
		if os.IsNotExist(err) {
			return false, nil
		}
		return false, fmt.Errorf("read LaunchAgent: %w", err)
	}
	existingExe := extractProgramExecutable(string(data))
	if existingExe == currentExe {
		return false, nil
	}
	if err := writePlist(p, currentExe); err != nil {
		return false, err
	}
	return true, nil
}

func extractProgramExecutable(plistContent string) string {
	keyIdx := strings.Index(plistContent, "<key>ProgramArguments</key>")
	if keyIdx < 0 {
		return ""
	}
	rest := plistContent[keyIdx:]
	arrayIdx := strings.Index(rest, "<array>")
	if arrayIdx < 0 {
		return ""
	}
	rest = rest[arrayIdx:]
	openIdx := strings.Index(rest, "<string>")
	if openIdx < 0 {
		return ""
	}
	rest = rest[openIdx+len("<string>"):]
	closeIdx := strings.Index(rest, "</string>")
	if closeIdx < 0 {
		return ""
	}
	return xmlUnescape(rest[:closeIdx])
}

func writePlist(p, exePath string) error {
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		return err
	}
	plist := fmt.Sprintf(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>app.squirmy.tray</string>
	<key>ProgramArguments</key>
	<array>
		<string>%s</string>
		<string>--no-open</string>
	</array>
	<key>RunAtLoad</key>
	<true/>
	<key>KeepAlive</key>
	<false/>
</dict>
</plist>
`, xmlEscape(exePath))

	return os.WriteFile(p, []byte(plist), 0o644)
}

func xmlEscape(s string) string {
	out := make([]byte, 0, len(s))
	for i := 0; i < len(s); i++ {
		switch s[i] {
		case '&':
			out = append(out, "&amp;"...)
		case '<':
			out = append(out, "&lt;"...)
		case '>':
			out = append(out, "&gt;"...)
		case '"':
			out = append(out, "&quot;"...)
		case '\'':
			out = append(out, "&apos;"...)
		default:
			out = append(out, s[i])
		}
	}
	return string(out)
}

func xmlUnescape(s string) string {
	replacer := strings.NewReplacer(
		"&lt;", "<",
		"&gt;", ">",
		"&quot;", `"`,
		"&apos;", "'",
		"&amp;", "&",
	)
	return replacer.Replace(s)
}
