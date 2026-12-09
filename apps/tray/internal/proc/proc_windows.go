//go:build windows

package proc

import (
	"errors"
	"fmt"
	"os/exec"
	"sync"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

const createNoWindow = 0x08000000

// Process wraps a started child process attached to a Win32 Job Object with
// JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE so child trees cannot outlive the daemon.
type Process struct {
	cmd    *exec.Cmd
	job    windows.Handle
	doneCh chan error
	mu     sync.Mutex
	err    error
}

func configureCmd(cmd *exec.Cmd) {
	if cmd.SysProcAttr == nil {
		cmd.SysProcAttr = &syscall.SysProcAttr{}
	}
	cmd.SysProcAttr.HideWindow = true
	cmd.SysProcAttr.CreationFlags |= createNoWindow | windows.CREATE_NEW_PROCESS_GROUP
}

func startManaged(cmd *exec.Cmd) (*Process, error) {
	job, err := createKillOnCloseJob()
	if err != nil {
		// Fall back to starting without a job object if restricted environment disallows nested jobs.
		job = 0
	}

	if err := cmd.Start(); err != nil {
		if job != 0 {
			_ = windows.CloseHandle(job)
		}
		return nil, err
	}

	if job != 0 && cmd.Process != nil {
		if h, err := windows.OpenProcess(windows.PROCESS_SET_QUOTA|windows.PROCESS_TERMINATE, false, uint32(cmd.Process.Pid)); err == nil {
			_ = windows.AssignProcessToJobObject(job, h)
			_ = windows.CloseHandle(h)
		}
	}

	p := &Process{
		cmd:    cmd,
		job:    job,
		doneCh: make(chan error, 1),
	}
	go func() {
		err := cmd.Wait()
		p.mu.Lock()
		p.err = err
		j := p.job
		p.job = 0
		p.mu.Unlock()
		if j != 0 {
			_ = windows.CloseHandle(j)
		}
		p.doneCh <- err
		close(p.doneCh)
	}()
	return p, nil
}

func createKillOnCloseJob() (windows.Handle, error) {
	job, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return 0, fmt.Errorf("create job object: %w", err)
	}
	var info windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION
	info.BasicLimitInformation.LimitFlags = windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
	_, err = windows.SetInformationJobObject(
		job,
		windows.JobObjectExtendedLimitInformation,
		uintptr(unsafe.Pointer(&info)),
		uint32(unsafe.Sizeof(info)),
	)
	if err != nil {
		_ = windows.CloseHandle(job)
		return 0, fmt.Errorf("set job object limits: %w", err)
	}
	return job, nil
}

// Wait blocks until the process exits and returns its exit error.
func (p *Process) Wait() error {
	if p == nil {
		return nil
	}
	<-p.doneCh
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.err
}

// Done returns a channel closed when the process exits.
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

// Kill forcefully terminates the entire job object / process tree.
func (p *Process) Kill() error {
	if p == nil {
		return nil
	}
	p.mu.Lock()
	job := p.job
	p.mu.Unlock()
	if job != 0 {
		if err := windows.TerminateJobObject(job, 1); err == nil {
			return nil
		}
	}
	if p.cmd != nil && p.cmd.Process != nil {
		return p.cmd.Process.Kill()
	}
	return nil
}

func (p *Process) terminate(timeout time.Duration) error {
	if p == nil {
		return nil
	}
	// On Windows, callers using stdin shutdown already sent the graceful shutdown
	// message; wait for timeout then forcefully terminate the job tree.
	timer := time.NewTimer(timeout)
	defer timer.Stop()

	select {
	case <-p.doneCh:
		return p.Wait()
	case <-timer.C:
		_ = p.Kill()
		<-p.doneCh
		return p.Wait()
	}
}

// Alive reports whether a process with this PID is still running.
func Alive(pid int) bool {
	if pid <= 0 {
		return false
	}
	h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(pid))
	if err != nil {
		// Access denied means the process exists.
		return errors.Is(err, windows.ERROR_ACCESS_DENIED)
	}
	defer windows.CloseHandle(h)
	var code uint32
	if err := windows.GetExitCodeProcess(h, &code); err != nil {
		return true
	}
	const stillActive = 259
	return code == stillActive
}
