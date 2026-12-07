//go:build windows

package dialog

import (
	"context"
	"fmt"
	"os/exec"
	"strings"

	"github.com/IsaacThoman/squirmy/apps/tray/internal/proc"
)

func pickFolderPlatform(ctx context.Context, title string) (string, error) {
	escaped := strings.ReplaceAll(title, `'`, `''`)
	psScript := fmt.Sprintf(`
Add-Type -AssemblyName System.Windows.Forms
$dlg = New-Object System.Windows.Forms.FolderBrowserDialog
$dlg.Description = '%s'
$dlg.UseDescriptionForTitle = $true
$dlg.ShowNewFolderButton = $true
if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
    [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
    Write-Output $dlg.SelectedPath
}
`, escaped)

	cmd := exec.CommandContext(ctx, "powershell.exe",
		"-NoProfile",
		"-NonInteractive",
		"-STA",
		"-WindowStyle", "Hidden",
		"-Command", psScript,
	)
	proc.ConfigureHidden(cmd)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return "", fmt.Errorf("folder picker failed: %w: %s", err, strings.TrimSpace(string(out)))
	}
	chosen := strings.TrimSpace(string(out))
	if chosen == "" {
		return "", ErrCancelled
	}
	return chosen, nil
}
