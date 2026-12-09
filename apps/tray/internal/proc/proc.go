package proc

import (
	"os/exec"
	"time"
)

// ConfigureHidden prepares a command so it never creates a visible console window
// (critical on Windows) and runs cleanly as a background child process.
func ConfigureHidden(cmd *exec.Cmd) {
	configureCmd(cmd)
}

// Start starts cmd with platform-specific lifecycle management (Job Object on
// Windows, process group + Pdeathsig on Unix) so child processes cannot orphan.
func Start(cmd *exec.Cmd) (*Process, error) {
	configureCmd(cmd)
	return startManaged(cmd)
}

// Done is closed when the process exits. A nil process has no exit notification.
func (p *Process) Done() <-chan struct{} {
	if p == nil {
		return nil
	}
	return p.doneCh
}

// TerminateGracefully attempts a polite termination signal and falls back to a
// forceful kill after timeout if the process has not exited.
func (p *Process) TerminateGracefully(timeout time.Duration) error {
	if p == nil {
		return nil
	}
	return p.terminate(timeout)
}
