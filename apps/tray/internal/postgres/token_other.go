//go:build !windows

package postgres

import "os/exec"

// configureRestrictedToken is a no-op on non-Windows platforms.
func configureRestrictedToken(_ *exec.Cmd, _ Logger) (func(), error) {
	return func() {}, nil
}
