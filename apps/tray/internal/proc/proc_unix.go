//go:build !windows

package proc

import (
	"errors"
	"os/exec"
	"sync"
	"syscall"
	"time"
)

// Process wraps a started child process and its Unix process group.
type Process struct {
	cmd    *exec.Cmd
	doneCh chan error
	once   sync.Once
	err    error
}

func configureCmd(cmd *exec.Cmd) {
	if cmd.SysProcAttr == nil {
		cmd.SysProcAttr = &syscall.SysProcAttr{}
	}
	cmd.SysProcAttr.Setpgid = true
	setPlatformSysProcAttr(cmd.SysProcAttr)
}

func startManaged(cmd *exec.Cmd) (*Process, error) {
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	p := &Process{
		cmd:    cmd,
		doneCh: make(chan error, 1),
	}
	go func() {
		err := cmd.Wait()
		p.err = err
		p.doneCh <- err
		close(p.doneCh)
	}()
	return p, nil
}

// Wait blocks until the process exits and returns its exit error.
func (p *Process) Wait() error {
	if p == nil {
		return nil
	}
	<-p.doneCh
	return p.err
}

// Done returns a channel that is closed when the process exits.
func (p *Process) Done() <-chan error {
	return p.doneCh
}

// PID returns the child process ID.
func (p *Process) PID() int {
	if p == nil || p.cmd == nil || p.cmd.Process == nil {
		return 0
	}
	return p.cmd.Process.Pid
}

// Kill forcefully kills the process group.
func (p *Process) Kill() error {
	if p == nil || p.cmd == nil || p.cmd.Process == nil {
		return nil
	}
	pid := p.cmd.Process.Pid
	err := syscall.Kill(-pid, syscall.SIGKILL)
	if errors.Is(err, syscall.ESRCH) {
		return nil
	}
	return err
}

func (p *Process) terminate(timeout time.Duration) error {
	if p == nil || p.cmd == nil || p.cmd.Process == nil {
		return nil
	}
	pid := p.cmd.Process.Pid
	_ = syscall.Kill(-pid, syscall.SIGTERM)

	timer := time.NewTimer(timeout)
	defer timer.Stop()

	select {
	case <-p.doneCh:
		return p.err
	case <-timer.C:
		_ = p.Kill()
		<-p.doneCh
		return p.err
	}
}

// Alive reports whether a process with this PID exists. EPERM means it exists
// but belongs to someone else, which still counts.
func Alive(pid int) bool {
	if pid <= 0 {
		return false
	}
	err := syscall.Kill(pid, 0)
	return err == nil || errors.Is(err, syscall.EPERM)
}
