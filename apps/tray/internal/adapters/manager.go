package adapters

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/IsaacThoman/squirmy/apps/tray/internal/config"
)

// State is where an instance is in its life.
type State string

const (
	StateStarting State = "starting"
	StateRunning  State = "running"
	StateStopped  State = "stopped"
	StateError    State = "error"
)

// Instance is what the control API answers for one running (or wanted) adapter.
type Instance struct {
	InstanceID string `json:"instanceId"`
	AdapterID  string `json:"adapterId"`
	State      State  `json:"state"`
	// BaseURL is empty until the adapter listens.
	BaseURL string `json:"baseUrl"`
	Secret  string `json:"secret"`
	Error   string `json:"error"`
}

var (
	ErrAdapterNotFound   = errors.New("no adapter with that id ships in this runtime")
	ErrAdapterMismatch   = errors.New("the instance already exists with a different adapter")
	ErrInstanceNotFound  = errors.New("no adapter instance with that id")
	ErrInvalidInstanceID = errors.New("instance id must be 1 to 64 letters, digits or hyphens")
	ErrClosed            = errors.New("the adapter manager is shut down")
)

// StartError says why an instance did not become ready.
type StartError struct{ Reason string }

func (e *StartError) Error() string { return e.Reason }

var instanceIDPattern = regexp.MustCompile(`^[A-Za-z0-9-]{1,64}$`)

// Options configures a Manager. Only StateFile is required.
type Options struct {
	// StateFile holds each instance's id, adapter, secret and preferred port.
	StateFile string
	// Log receives adapter output under "adapter:<adapterId>" and the manager's own
	// lines under "tray".
	Log func(source, line string)

	ReadyTimeout time.Duration // how long one start may take, and how long a caller waits
	StopTimeout  time.Duration // grace after stdin closes, before terminating
	KillTimeout  time.Duration // grace after the terminate signal, before killing
	HealthyAfter time.Duration // uptime that clears the crash count
	MaxRestarts  int           // automatic restarts before the instance is left in error
	Backoff      func(attempt int) time.Duration

	// Command builds the child command in place of "<node> <entry>". The manager
	// still sets the adapter environment on it. Tests use it.
	Command func(node string, m Manifest) *exec.Cmd
}

// Manager owns the adapter child processes. They are independent of the server's
// state machine: nothing here blocks or fails a server start.
type Manager struct {
	opts Options

	mu        sync.Mutex
	node      string
	dir       string
	instances map[string]*instance
	closed    bool
	// epoch changes whenever everything is started or stopped, so a restart that
	// was queued before does not bring an instance back afterwards.
	epoch    uint64
	problems string
}

type instance struct {
	id        string
	adapterID string
	secret    string
	port      int

	// opMu serializes stop-then-start sequences on this instance.
	opMu sync.Mutex

	// Guarded by Manager.mu.
	state       State
	errMsg      string
	baseURL     string
	failures    uint64
	lastFailure string
	changed     chan struct{} // closed and replaced on every change
	cancel      context.CancelFunc
	done        chan struct{} // non-nil while a run loop owns the instance
	runtimeKey  string
}

type storedInstance struct {
	InstanceID string `json:"instanceId"`
	AdapterID  string `json:"adapterId"`
	Secret     string `json:"secret"`
	Port       int    `json:"port"`
}

type storedFile struct {
	Instances []storedInstance `json:"instances"`
}

// New loads the saved instances. Nothing starts until StartAll.
func New(opts Options) *Manager {
	if opts.ReadyTimeout <= 0 {
		opts.ReadyTimeout = 20 * time.Second
	}
	if opts.StopTimeout <= 0 {
		opts.StopTimeout = 5 * time.Second
	}
	if opts.KillTimeout <= 0 {
		opts.KillTimeout = 3 * time.Second
	}
	if opts.HealthyAfter <= 0 {
		opts.HealthyAfter = time.Minute
	}
	if opts.MaxRestarts <= 0 {
		opts.MaxRestarts = 5
	}
	if opts.Backoff == nil {
		opts.Backoff = func(attempt int) time.Duration { return time.Second << (attempt - 1) }
	}
	if opts.Log == nil {
		opts.Log = func(string, string) {}
	}
	m := &Manager{opts: opts}
	m.instances = m.load()
	return m
}

func (m *Manager) logf(format string, args ...any) {
	m.opts.Log("tray", fmt.Sprintf(format, args...))
}

func (m *Manager) load() map[string]*instance {
	out := map[string]*instance{}
	data, err := os.ReadFile(m.opts.StateFile)
	if err != nil {
		if !errors.Is(err, os.ErrNotExist) {
			m.logf("warning: could not read adapter instances: %v", err)
		}
		return out
	}
	var file storedFile
	if err := json.Unmarshal(data, &file); err != nil {
		m.logf("warning: adapter instances file is not valid JSON and was ignored: %v", err)
		return out
	}
	for _, s := range file.Instances {
		if !instanceIDPattern.MatchString(s.InstanceID) || !adapterIDPattern.MatchString(s.AdapterID) || s.Secret == "" {
			m.logf("warning: ignored a saved adapter instance with invalid fields (%q)", s.InstanceID)
			continue
		}
		port := s.Port
		if port < 1 || port > 65535 {
			port = 0
		}
		out[s.InstanceID] = &instance{
			id: s.InstanceID, adapterID: s.AdapterID, secret: s.Secret, port: port,
			state: StateStopped, changed: make(chan struct{}),
		}
	}
	return out
}

func (m *Manager) persistLocked() error {
	file := storedFile{Instances: make([]storedInstance, 0, len(m.instances))}
	for _, inst := range m.instances {
		file.Instances = append(file.Instances, storedInstance{
			InstanceID: inst.id, AdapterID: inst.adapterID, Secret: inst.secret, Port: inst.port,
		})
	}
	sort.Slice(file.Instances, func(i, j int) bool { return file.Instances[i].InstanceID < file.Instances[j].InstanceID })
	data, err := json.MarshalIndent(file, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(m.opts.StateFile), 0o700); err != nil {
		return err
	}
	return config.WriteFileAtomic(m.opts.StateFile, append(data, '\n'), 0o600)
}

func (m *Manager) runtimeKeyLocked() string { return m.node + "\x00" + m.dir }

func (i *instance) viewLocked() Instance {
	return Instance{
		InstanceID: i.id, AdapterID: i.adapterID, State: i.state,
		BaseURL: i.baseURL, Secret: i.secret, Error: i.errMsg,
	}
}

func (m *Manager) setLocked(inst *instance, state State, baseURL, errMsg string) {
	inst.state, inst.baseURL, inst.errMsg = state, baseURL, errMsg
	close(inst.changed)
	inst.changed = make(chan struct{})
}

// SetRuntime records where Node and the adapters are without starting anything.
func (m *Manager) SetRuntime(node, adaptersDir string) {
	m.mu.Lock()
	m.node, m.dir = node, adaptersDir
	m.mu.Unlock()
}

// discover reads the manifests and logs what is wrong with them, once per change.
func (m *Manager) discover() []Manifest {
	m.mu.Lock()
	dir := m.dir
	m.mu.Unlock()
	found, problems := Discover(dir)
	joined := strings.Join(problems, "\n")
	m.mu.Lock()
	changed := joined != m.problems
	m.problems = joined
	m.mu.Unlock()
	if changed {
		for _, p := range problems {
			m.logf("skipped adapter manifest %s", p)
		}
	}
	return found
}

func (m *Manager) find(adapterID string) (Manifest, bool) {
	for _, manifest := range m.discover() {
		if manifest.ID == adapterID {
			return manifest, true
		}
	}
	return Manifest{}, false
}

// Catalog returns each usable adapter.json, as written.
func (m *Manager) Catalog() []json.RawMessage {
	found := m.discover()
	out := make([]json.RawMessage, 0, len(found))
	for _, manifest := range found {
		out = append(out, manifest.Raw)
	}
	return out
}

// List returns every instance, ordered by id.
func (m *Manager) List() []Instance {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]Instance, 0, len(m.instances))
	for _, inst := range m.instances {
		out = append(out, inst.viewLocked())
	}
	sort.Slice(out, func(i, j int) bool { return out[i].InstanceID < out[j].InstanceID })
	return out
}

// StartAll starts the saved instances against this runtime and returns at once.
// An instance already running other adapter code (after a runtime update) is
// restarted; one left in error stays there until it is restarted by hand.
func (m *Manager) StartAll(node, adaptersDir string) {
	m.mu.Lock()
	m.node, m.dir = node, adaptersDir
	m.epoch++
	epoch := m.epoch
	key := m.runtimeKeyLocked()
	var stale []*instance
	for _, inst := range m.instances {
		switch {
		case inst.done != nil && inst.runtimeKey != key:
			stale = append(stale, inst)
		case inst.state == StateStopped, inst.state == StateError && inst.runtimeKey != key:
			m.launchLocked(inst)
		}
	}
	m.mu.Unlock()

	for _, inst := range stale {
		go func() {
			inst.opMu.Lock()
			defer inst.opMu.Unlock()
			m.halt(inst)
			m.mu.Lock()
			defer m.mu.Unlock()
			if m.epoch == epoch && m.instances[inst.id] == inst {
				m.launchLocked(inst)
			}
		}()
	}
}

// StopAll stops every instance and waits for the processes to be gone.
func (m *Manager) StopAll() {
	m.mu.Lock()
	m.epoch++
	all := make([]*instance, 0, len(m.instances))
	for _, inst := range m.instances {
		all = append(all, inst)
	}
	m.mu.Unlock()

	var wg sync.WaitGroup
	for _, inst := range all {
		wg.Add(1)
		go func() {
			defer wg.Done()
			inst.opMu.Lock()
			defer inst.opMu.Unlock()
			m.halt(inst)
		}()
	}
	wg.Wait()
}

// Close stops everything for good.
func (m *Manager) Close() {
	m.mu.Lock()
	m.closed = true
	m.mu.Unlock()
	m.StopAll()
}

// Reload stops everything and reads the instances file again. A backup restore
// replaces that file underneath the manager.
func (m *Manager) Reload() {
	m.StopAll()
	loaded := m.load()
	m.mu.Lock()
	m.instances = loaded
	m.mu.Unlock()
}

// Ensure creates the instance if needed, starts it and waits until it is ready.
func (m *Manager) Ensure(ctx context.Context, instanceID, adapterID string) (Instance, error) {
	if !instanceIDPattern.MatchString(instanceID) {
		return Instance{}, ErrInvalidInstanceID
	}
	if _, ok := m.find(adapterID); !ok {
		return Instance{}, ErrAdapterNotFound
	}

	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return Instance{}, ErrClosed
	}
	inst := m.instances[instanceID]
	if inst != nil && inst.adapterID != adapterID {
		m.mu.Unlock()
		return Instance{}, ErrAdapterMismatch
	}
	if inst == nil {
		raw := make([]byte, 32)
		if _, err := rand.Read(raw); err != nil {
			m.mu.Unlock()
			return Instance{}, fmt.Errorf("generate adapter secret: %w", err)
		}
		inst = &instance{
			id: instanceID, adapterID: adapterID, secret: hex.EncodeToString(raw),
			state: StateStopped, changed: make(chan struct{}),
		}
		m.instances[instanceID] = inst
		if err := m.persistLocked(); err != nil {
			delete(m.instances, instanceID)
			m.mu.Unlock()
			return Instance{}, fmt.Errorf("save adapter instance: %w", err)
		}
	}
	failures := inst.failures
	m.launchLocked(inst)
	m.mu.Unlock()

	return m.await(ctx, inst, failures)
}

// Restart stops the instance, starts it again and waits until it is ready.
func (m *Manager) Restart(ctx context.Context, instanceID string) (Instance, error) {
	m.mu.Lock()
	inst := m.instances[instanceID]
	closed := m.closed
	m.mu.Unlock()
	if inst == nil {
		return Instance{}, ErrInstanceNotFound
	}
	if closed {
		return Instance{}, ErrClosed
	}

	inst.opMu.Lock()
	m.halt(inst)
	m.mu.Lock()
	if m.instances[instanceID] != inst {
		m.mu.Unlock()
		inst.opMu.Unlock()
		return Instance{}, ErrInstanceNotFound
	}
	failures := inst.failures
	m.launchLocked(inst)
	m.mu.Unlock()
	inst.opMu.Unlock()

	return m.await(ctx, inst, failures)
}

// Delete stops the instance and forgets its secret and port. Deleting one that does
// not exist is not an error.
func (m *Manager) Delete(instanceID string) error {
	m.mu.Lock()
	inst := m.instances[instanceID]
	if inst == nil {
		m.mu.Unlock()
		return nil
	}
	delete(m.instances, instanceID)
	err := m.persistLocked()
	m.mu.Unlock()

	inst.opMu.Lock()
	m.halt(inst)
	inst.opMu.Unlock()
	if err != nil {
		return fmt.Errorf("save adapter instances: %w", err)
	}
	return nil
}

// launchLocked starts a run loop for the instance unless one already owns it.
func (m *Manager) launchLocked(inst *instance) {
	if m.closed || inst.done != nil {
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	inst.cancel, inst.done = cancel, done
	inst.runtimeKey = m.runtimeKeyLocked()
	m.setLocked(inst, StateStarting, "", "")
	go m.run(ctx, inst, done)
}

// halt ends the instance's run loop, which stops its process, and waits for both.
func (m *Manager) halt(inst *instance) {
	m.mu.Lock()
	cancel, done := inst.cancel, inst.done
	if done == nil && inst.state != StateStopped {
		m.setLocked(inst, StateStopped, "", "")
	}
	m.mu.Unlock()
	if done == nil {
		return
	}
	cancel()
	<-done
}

// await waits until the instance is running, or reports why it is not.
func (m *Manager) await(ctx context.Context, inst *instance, failuresBefore uint64) (Instance, error) {
	timer := time.NewTimer(m.opts.ReadyTimeout)
	defer timer.Stop()
	for {
		m.mu.Lock()
		view := inst.viewLocked()
		failures, reason := inst.failures, inst.lastFailure
		owned := inst.done != nil
		changed := inst.changed
		m.mu.Unlock()

		switch {
		case view.State == StateRunning:
			return view, nil
		case view.State == StateError:
			return view, &StartError{Reason: view.Error}
		case failures != failuresBefore:
			return view, &StartError{Reason: reason}
		case !owned:
			return view, &StartError{Reason: "the adapter was stopped before it was ready"}
		}

		select {
		case <-changed:
		case <-timer.C:
			return view, &StartError{Reason: fmt.Sprintf("the adapter was not ready within %s", m.opts.ReadyTimeout)}
		case <-ctx.Done():
			return view, ctx.Err()
		}
	}
}
