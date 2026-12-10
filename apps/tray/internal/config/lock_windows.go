//go:build windows

package config

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"

	"golang.org/x/sys/windows"
)

// ErrAlreadyRunning indicates another instance already holds the single-instance lock.
var ErrAlreadyRunning = errors.New("another squirmy-tray instance is already running")

// InstanceLock represents an exclusive file lock preventing duplicate tray instances.
type InstanceLock struct {
	handle windows.Handle
}

// AcquireLock obtains an exclusive non-shared handle on lockPath on Windows.
func AcquireLock(lockPath string) (*InstanceLock, error) {
	if err := os.MkdirAll(filepath.Dir(lockPath), 0o700); err != nil {
		return nil, fmt.Errorf("create lock dir: %w", err)
	}
	p, err := windows.UTF16PtrFromString(lockPath)
	if err != nil {
		return nil, err
	}
	// ShareMode = 0 prevents any other process from opening the lock file simultaneously.
	h, err := windows.CreateFile(
		p,
		windows.GENERIC_READ|windows.GENERIC_WRITE,
		0,
		nil,
		windows.OPEN_ALWAYS,
		windows.FILE_ATTRIBUTE_NORMAL,
		0,
	)
	if err != nil {
		if errors.Is(err, windows.ERROR_SHARING_VIOLATION) || errors.Is(err, windows.ERROR_LOCK_VIOLATION) {
			return nil, ErrAlreadyRunning
		}
		return nil, fmt.Errorf("open lock file: %w", err)
	}
	pid := []byte(fmt.Sprintf("%d\n", os.Getpid()))
	var written uint32
	_ = windows.WriteFile(h, pid, &written, nil)
	return &InstanceLock{handle: h}, nil
}

// Release frees the Windows file lock.
func (l *InstanceLock) Release() error {
	if l == nil || l.handle == 0 || l.handle == windows.InvalidHandle {
		return nil
	}
	err := windows.CloseHandle(l.handle)
	l.handle = 0
	return err
}
