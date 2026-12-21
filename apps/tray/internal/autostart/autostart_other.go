//go:build !darwin && !windows && !linux

package autostart

import "errors"

func IsEnabled() bool { return false }

func SetEnabled(_ bool, _ string) error {
	return errors.New("autostart is not supported on this platform")
}

func RefreshIfEnabled() error { return nil }
