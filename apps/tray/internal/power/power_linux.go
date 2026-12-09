//go:build linux

package power

import (
	"io"
	"os/exec"
	"sync"
)

// SleepInhibitor prevents idle sleep on Linux via systemd-inhibit when available,
// falling back cleanly to a no-op if systemd-inhibit is absent.
type SleepInhibitor struct {
	mu      sync.Mutex
	enabled bool
	cmd     *exec.Cmd
	stdin   io.WriteCloser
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
	bin, err := exec.LookPath("systemd-inhibit")
	if err != nil {
		// Graceful no-op on systems without systemd-inhibit.
		s.enabled = true
		return nil
	}
	cmd := exec.Command(bin,
		"--what=idle:sleep",
		"--who=Squirmy",
		"--why=Serving music library",
		"--mode=block",
		"cat",
	)
	stdin, err := cmd.StdinPipe()
	if err != nil {
		s.enabled = true
		return nil
	}
	if err := cmd.Start(); err != nil {
		_ = stdin.Close()
		s.enabled = true
		return nil
	}
	s.cmd = cmd
	s.stdin = stdin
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
	if s.stdin != nil {
		_ = s.stdin.Close()
		s.stdin = nil
	}
	if s.cmd != nil && s.cmd.Process != nil {
		_ = s.cmd.Process.Kill()
	}
	s.cmd = nil
}
