//go:build windows

package power

import (
	"sync"

	"golang.org/x/sys/windows"
)

const (
	esContinuous     = 0x80000000
	esSystemRequired = 0x00000001
)

var (
	kernel32                = windows.NewLazySystemDLL("kernel32.dll")
	setThreadExecutionState = kernel32.NewProc("SetThreadExecutionState")
)

// SleepInhibitor uses SetThreadExecutionState on Windows to prevent idle sleep.
type SleepInhibitor struct {
	mu      sync.Mutex
	enabled bool
}

func NewSleepInhibitor() *SleepInhibitor {
	return &SleepInhibitor{}
}

func (s *SleepInhibitor) Enabled() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.enabled
}

func (s *SleepInhibitor) SetEnabled(enabled bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.enabled == enabled {
		return nil
	}
	var flags uintptr = esContinuous
	if enabled {
		flags |= esSystemRequired
	}
	r, _, err := setThreadExecutionState.Call(flags)
	if r == 0 {
		return err
	}
	s.enabled = enabled
	return nil
}

func (s *SleepInhibitor) Close() {
	_ = s.SetEnabled(false)
}
