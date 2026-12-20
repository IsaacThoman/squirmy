//go:build darwin

package dialog

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strings"
)

// jxaCancelExitCode is returned by the JXA picker when the user cancels.
const jxaCancelExitCode = 128

// jxaPickFolderScript opens a native AppKit NSOpenPanel via osascript JXA.
// Using Accessory activation policy + activateIgnoringOtherApps brings the
// panel straight to the front above the browser without showing a Dock icon or
// triggering System Events / Finder Automation prompts.
const jxaPickFolderScript = `
ObjC.import("AppKit");
ObjC.import("stdlib");
var app = $.NSApplication.sharedApplication;
app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
var panel = $.NSOpenPanel.openPanel;
panel.canChooseFiles = false;
panel.canChooseDirectories = true;
panel.allowsMultipleSelection = false;
panel.canCreateDirectories = true;
panel.prompt = "Choose";
var envTitle = $.NSProcessInfo.processInfo.environment.objectForKey("SQUIRMY_DIALOG_TITLE");
if (envTitle && !envTitle.isNil()) {
	panel.message = envTitle;
}
app.activateIgnoringOtherApps(true);
panel.makeKeyAndOrderFront(null);
if (panel.runModal === $.NSModalResponseOK && panel.URL && !panel.URL.isNil()) {
	ObjC.unwrap(panel.URL.path);
} else {
	$.exit(128);
}
`

func pickFolderPlatform(ctx context.Context, title string) (string, error) {
	cmd := exec.CommandContext(ctx, "osascript", "-l", "JavaScript", "-e", jxaPickFolderScript)
	cmd.Env = append(os.Environ(), "SQUIRMY_DIALOG_TITLE="+sanitizeDialogTitle(title))
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		var exitErr *exec.ExitError
		if errors.As(err, &exitErr) && exitErr.ExitCode() == jxaCancelExitCode {
			return "", ErrCancelled
		}
		msg := strings.TrimSpace(stderr.String())
		if strings.Contains(msg, "-128") || strings.Contains(strings.ToLower(msg), "cancel") {
			return "", ErrCancelled
		}
		return "", fmt.Errorf("folder picker failed: %w: %s", err, msg)
	}
	chosen := normalizeChosenPath(string(out))
	if chosen == "" {
		return "", ErrCancelled
	}
	return chosen, nil
}
