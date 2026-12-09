//go:build darwin

package power

import (
	"os"
	"os/exec"
	"strconv"
	"sync"
)

// SleepInhibitor prevents system idle sleep on macOS via caffeinate.
type SleepInhibitor struct {
	mu      sync.Mutex
	enabled bool
	cmd     *exec.Cmd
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
	if !enabled {
		s.stopLocked()
		s.enabled = false
		return nil
	}
	cmd := exec.Command("caffeinate", "-i", "-w", strconv.Itoa(os.Getpid()))
	if err := cmd.Start(); err != nil {
		return err
	}
	s.cmd = cmd
	s.enabled = true
	go func(c *exec.Cmd) {
		_ = c.Wait()
	}(cmd)
	return nil
}

func (s *SleepInhibitor) Close() {
	_ = s.SetEnabled(false)
}

func (s *SleepInhibitor) stopLocked() {
	if s.cmd != nil && s.cmd.Process != nil {
		_ = s.cmd.Process.Kill()
	}
	s.cmd = nil
}
