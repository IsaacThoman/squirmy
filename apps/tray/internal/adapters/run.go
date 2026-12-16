package adapters

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/IsaacThoman/squirmy/apps/tray/internal/proc"
)

// child is one running adapter process.
type child struct {
	p       *proc.Process
	stdin   io.WriteCloser
	port    int
	outDone chan struct{} // closed when its output has been read to the end

	mu       sync.Mutex
	lastLine string
}

func (c *child) setLastLine(line string) {
	c.mu.Lock()
	c.lastLine = line
	c.mu.Unlock()
}

// exitReason describes an exit, with the last thing the adapter printed: that line
// is usually the adapter saying what was wrong. An adapter ended by a signal said
// nothing about it, so its last line (often its start-up line) would read as a cause.
func (c *child) exitReason(when string) string {
	// The output reader may be a moment behind the exit.
	select {
	case <-c.outDone:
	case <-time.After(500 * time.Millisecond):
	}
	status := "exit status 0"
	signalled := false
	if err := c.p.Wait(); err != nil {
		status = err.Error()
		var exit *exec.ExitError
		signalled = errors.As(err, &exit) && exit.ExitCode() == -1
	}
	c.mu.Lock()
	last := c.lastLine
	c.mu.Unlock()
	if last == "" || signalled {
		return fmt.Sprintf("The adapter exited %s (%s)", when, status)
	}
	return fmt.Sprintf("The adapter exited %s (%s): %s", when, status, last)
}

// permanentError is a start failure that trying again cannot fix.
type permanentError struct{ reason string }

func (e *permanentError) Error() string { return e.reason }

// run keeps one instance alive until ctx is cancelled: start, wait for readiness,
// watch for a crash, back off, start again. After too many crashes in a row it
// leaves the instance in error and returns.
func (m *Manager) run(ctx context.Context, inst *instance, done chan struct{}) {
	defer func() {
		m.mu.Lock()
		if inst.done == done {
			inst.cancel, inst.done = nil, nil
			if ctx.Err() != nil {
				m.setLocked(inst, StateStopped, "", "")
			}
		}
		m.mu.Unlock()
		close(done)
	}()

	label := fmt.Sprintf("adapter %s (instance %s)", inst.adapterID, inst.id)
	crashes := 0
	for {
		var reason string
		c, err := m.spawn(ctx, inst)
		if err == nil {
			m.mu.Lock()
			m.setLocked(inst, StateRunning, fmt.Sprintf("http://127.0.0.1:%d", c.port), "")
			m.mu.Unlock()
			m.logf("%s is running on port %d", label, c.port)
			startedAt := time.Now()

			select {
			case <-ctx.Done():
				m.stopChild(label, c)
				m.logf("%s stopped", label)
				return
			case <-c.p.Done():
			}
			if time.Since(startedAt) >= m.opts.HealthyAfter {
				crashes = 0
			}
			reason = c.exitReason("unexpectedly")
		} else {
			if ctx.Err() != nil {
				return
			}
			reason = err.Error()
		}

		crashes++
		var permanent *permanentError
		giveUp := errors.As(err, &permanent) || crashes > m.opts.MaxRestarts
		backoff := m.opts.Backoff(crashes)

		m.mu.Lock()
		inst.failures++
		inst.lastFailure = reason
		if giveUp {
			m.setLocked(inst, StateError, "", reason)
		} else {
			m.setLocked(inst, StateStarting, "", fmt.Sprintf("%s; restarting in %s", reason, backoff))
		}
		m.mu.Unlock()

		if giveUp {
			m.logf("%s is stopped until it is restarted by hand: %s", label, reason)
			return
		}
		m.logf("%s failed (attempt %d), restarting in %s: %s", label, crashes, backoff, reason)

		timer := time.NewTimer(backoff)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}
	}
}

// spawn starts the adapter process and returns once it answers. On any failure the
// process is gone by the time it returns.
func (m *Manager) spawn(ctx context.Context, inst *instance) (*child, error) {
	manifest, ok := m.find(inst.adapterID)
	if !ok {
		return nil, &permanentError{reason: fmt.Sprintf("adapter %q is not part of this Squirmy runtime", inst.adapterID)}
	}

	m.mu.Lock()
	node := m.node
	secret, preferred := inst.secret, inst.port
	m.mu.Unlock()

	port, err := pickPort(preferred)
	if err != nil {
		return nil, fmt.Errorf("no free loopback port: %w", err)
	}
	if port != preferred {
		m.mu.Lock()
		inst.port = port
		// Only an instance that still exists is written back: a deleted one must
		// stay forgotten.
		if m.instances[inst.id] == inst {
			if err := m.persistLocked(); err != nil {
				m.logf("warning: could not save the port of adapter instance %s: %v", inst.id, err)
			}
		}
		m.mu.Unlock()
	}

	var cmd *exec.Cmd
	if m.opts.Command != nil {
		cmd = m.opts.Command(node, manifest)
	} else {
		if node == "" {
			return nil, errors.New("node binary not found in runtime or PATH")
		}
		cmd = exec.Command(node, manifest.EntryPath)
		cmd.Dir = manifest.Dir
	}
	env := cmd.Env
	if env == nil {
		env = os.Environ()
	}
	env = append([]string{}, env...)
	env = setEnv(env, "PORT", strconv.Itoa(port))
	env = setEnv(env, "HOST", "127.0.0.1")
	env = setEnv(env, "SQUIRMY_ADAPTER_SECRET", secret)
	env = setEnv(env, "SQUIRMY_ADAPTER_MANAGED", "1")
	env = setEnv(env, "NODE_ENV", "production")
	cmd.Env = env

	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, fmt.Errorf("adapter stdin pipe: %w", err)
	}
	// One pipe of our own for stdout and stderr: unlike the pipes exec makes, it is
	// not closed when the process exits, so the adapter's last words are not lost.
	outR, outW, err := os.Pipe()
	if err != nil {
		_ = stdin.Close()
		return nil, fmt.Errorf("adapter output pipe: %w", err)
	}
	cmd.Stdout, cmd.Stderr = outW, outW

	p, err := proc.Start(cmd)
	_ = outW.Close()
	if err != nil {
		_ = outR.Close()
		_ = stdin.Close()
		return nil, fmt.Errorf("start adapter process: %w", err)
	}
	c := &child{p: p, stdin: stdin, port: port, outDone: make(chan struct{})}
	go m.streamOutput(outR, c, "adapter:"+inst.adapterID, secret)

	if err := m.waitReady(ctx, c, secret); err != nil {
		m.stopChild("", c)
		return nil, err
	}
	return c, nil
}

// streamOutput sends the adapter's output to the log, with its secret taken out.
func (m *Manager) streamOutput(r *os.File, c *child, source, secret string) {
	defer close(c.outDone)
	defer r.Close()
	scanner := bufio.NewScanner(r)
	scanner.Buffer(make([]byte, 0, 64*1024), 1024*1024)
	for scanner.Scan() {
		line := strings.TrimRight(strings.ReplaceAll(scanner.Text(), secret, "[REDACTED]"), "\r")
		if strings.TrimSpace(line) == "" {
			continue
		}
		c.setLastLine(line)
		m.opts.Log(source, line)
	}
	// A line too long for the scanner ends the loop. Keep reading so the adapter
	// never blocks on a full pipe.
	_, _ = io.Copy(io.Discard, r)
}

// waitReady polls GET /capabilities with the bearer secret until it answers 200.
func (m *Manager) waitReady(ctx context.Context, c *child, secret string) error {
	client := &http.Client{
		Timeout: 2 * time.Second,
		// No proxy, and no connection kept open that the adapter would have to wait
		// on when it shuts down.
		Transport:     &http.Transport{Proxy: nil, DisableKeepAlives: true},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	url := fmt.Sprintf("http://127.0.0.1:%d/capabilities", c.port)
	deadline := time.NewTimer(m.opts.ReadyTimeout)
	defer deadline.Stop()
	ticker := time.NewTicker(100 * time.Millisecond)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-c.p.Done():
			return errors.New(c.exitReason("before it was ready"))
		case <-deadline.C:
			return fmt.Errorf("the adapter did not answer on port %d within %s", c.port, m.opts.ReadyTimeout)
		case <-ticker.C:
		}
		if !probe(ctx, client, url, secret) {
			continue
		}
		// Something answered. Make sure it was this process and not another one
		// that took the port after ours died.
		select {
		case <-c.p.Done():
			return errors.New(c.exitReason("before it was ready"))
		default:
			return nil
		}
	}
}

func probe(ctx context.Context, client *http.Client, url, secret string) bool {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return false
	}
	req.Header.Set("Authorization", "Bearer "+secret)
	resp, err := client.Do(req)
	if err != nil {
		return false
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 1<<20))
	_ = resp.Body.Close()
	return resp.StatusCode == http.StatusOK
}

// stopChild asks the adapter to shut down the way the server is asked: a "shutdown"
// line and then end of input on stdin. It terminates the process tree if that is
// ignored.
func (m *Manager) stopChild(label string, c *child) {
	_, _ = io.WriteString(c.stdin, "shutdown\n")
	_ = c.stdin.Close()

	timer := time.NewTimer(m.opts.StopTimeout)
	defer timer.Stop()
	select {
	case <-c.p.Done():
		return
	case <-timer.C:
	}
	if label != "" {
		m.logf("%s did not exit within %s; terminating it", label, m.opts.StopTimeout)
	}
	_ = c.p.TerminateGracefully(m.opts.KillTimeout)
}

// pickPort returns the preferred port when it is free on loopback, otherwise a free
// one the system chooses.
func pickPort(preferred int) (int, error) {
	if preferred > 0 {
		if ln, err := net.Listen("tcp4", net.JoinHostPort("127.0.0.1", strconv.Itoa(preferred))); err == nil {
			_ = ln.Close()
			return preferred, nil
		}
	}
	ln, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return 0, err
	}
	port := ln.Addr().(*net.TCPAddr).Port
	_ = ln.Close()
	return port, nil
}

func setEnv(env []string, key, value string) []string {
	prefix := key + "="
	for i, kv := range env {
		if strings.HasPrefix(kv, prefix) {
			env[i] = prefix + value
			return env
		}
	}
	return append(env, prefix+value)
}
