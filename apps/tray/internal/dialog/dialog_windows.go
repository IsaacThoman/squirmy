//go:build windows

package dialog

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"os/exec"
	"strings"

	"github.com/IsaacThoman/squirmy/apps/tray/internal/proc"
)

// psPickFolderScript opens FolderBrowserDialog owned by an invisible TopMost
// WinForms Form so Windows places the dialog in front of the browser instead
// of behind it when launched from a hidden background PowerShell process.
const psPickFolderScript = `
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.Application]::EnableVisualStyles()
$owner = New-Object System.Windows.Forms.Form
$owner.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::None
$owner.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen
$owner.ShowInTaskbar = $false
$owner.TopMost = $true
$owner.Opacity = 0
$owner.Width = 1
$owner.Height = 1
$dlg = New-Object System.Windows.Forms.FolderBrowserDialog
$dlg.Description = $env:SQUIRMY_DIALOG_TITLE
if ($null -ne $dlg.PSObject.Properties['UseDescriptionForTitle']) {
    $dlg.UseDescriptionForTitle = $true
}
$dlg.ShowNewFolderButton = $true
try {
    $owner.Show()
    $owner.BringToFront()
    $owner.Activate()
    if ($dlg.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) {
        [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
        Write-Output $dlg.SelectedPath
    }
} finally {
    $dlg.Dispose()
    $owner.Close()
    $owner.Dispose()
}
`

func pickFolderPlatform(ctx context.Context, title string) (string, error) {
	// The title reaches PowerShell as data in an environment variable, never as part
	// of the script's source.
	cmd := exec.CommandContext(ctx, "powershell.exe",
		"-NoProfile",
		"-NonInteractive",
		"-STA",
		"-WindowStyle", "Hidden",
		"-Command", psPickFolderScript,
	)
	cmd.Env = append(os.Environ(), "SQUIRMY_DIALOG_TITLE="+sanitizeDialogTitle(title))
	proc.ConfigureHidden(cmd)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		msg := strings.TrimSpace(stderr.String())
		if msg == "" {
			msg = strings.TrimSpace(string(out))
		}
		return "", fmt.Errorf("folder picker failed: %w: %s", err, msg)
	}
	chosen := normalizeChosenPath(string(out))
	if chosen == "" {
		return "", ErrCancelled
	}
	return chosen, nil
}
