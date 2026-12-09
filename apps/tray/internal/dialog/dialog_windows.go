//go:build windows

package dialog

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"strings"

	"github.com/IsaacThoman/squirmy/apps/tray/internal/proc"
)

func pickFolderPlatform(ctx context.Context, title string) (string, error) {
	// The title reaches PowerShell as data in an environment variable, never as part
	// of the script's source.
	const psScript = `
Add-Type -AssemblyName System.Windows.Forms
$dlg = New-Object System.Windows.Forms.FolderBrowserDialog
$dlg.Description = $env:SQUIRMY_DIALOG_TITLE
$dlg.UseDescriptionForTitle = $true
$dlg.ShowNewFolderButton = $true
if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
    [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
    Write-Output $dlg.SelectedPath
}
`

	cmd := exec.CommandContext(ctx, "powershell.exe",
		"-NoProfile",
		"-NonInteractive",
		"-STA",
		"-WindowStyle", "Hidden",
		"-Command", psScript,
	)
	cmd.Env = append(os.Environ(), "SQUIRMY_DIALOG_TITLE="+strings.ReplaceAll(title, "\x00", ""))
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
