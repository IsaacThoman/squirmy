package dialog

import (
	"context"
	"errors"
)

// ErrCancelled is returned when the user dismisses the folder picker without choosing a folder.
var ErrCancelled = errors.New("folder selection cancelled")

// PickFolder opens the native OS folder chooser and returns the selected directory path.
func PickFolder(ctx context.Context, title string) (string, error) {
	if title == "" {
		title = "Choose a music folder"
	}
	return pickFolderPlatform(ctx, title)
}
