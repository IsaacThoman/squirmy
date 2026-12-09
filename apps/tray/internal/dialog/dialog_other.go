//go:build !darwin && !windows && !linux

package dialog

import (
	"context"
	"errors"
)

func pickFolderPlatform(_ context.Context, _ string) (string, error) {
	return "", errors.New("native folder picker not supported on this platform")
}
