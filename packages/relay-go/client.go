package relay

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/tls"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"github.com/hashicorp/yamux"
)

const streamCopyBufferSize = 32 * 1024

var streamCopyBufPool = sync.Pool{
	New: func() any {
		return new([streamCopyBufferSize]byte)
	},
}

// State represents the connection lifecycle state of a relay client.
type State string

const (
	StateDisconnected State = "disconnected"
	StateConnecting   State = "connecting"
	StateConnected    State = "connected"
	StateError        State = "error"
)

// Status describes the current runtime state and traffic counters of a relay client.
type Status struct {
	State       State     `json:"state"`
	Slug        string    `json:"slug,omitempty"`
	PublicURL   string    `json:"publicUrl,omitempty"`
	RelayURL    string    `json:"relayUrl,omitempty"`
	ConnectedAt time.Time `json:"connectedAt,omitempty"`
	LastError   string    `json:"lastError,omitempty"`
	ActiveConns int64     `json:"activeConns"`
	BytesIn     int64     `json:"bytesIn"`
	BytesOut    int64     `json:"bytesOut"`
}

// ClientConfig configures a relay Client.
type ClientConfig struct {
	RelayURL   string
	Slug       string
	Identity   *Identity
	TargetURL  string
	Logger     *slog.Logger
	OnStatus   func(Status)
	HTTPClient *http.Client
}

// Client maintains a persistent outbound tunnel to a Squirmy relay server and
// splices incoming streams to a local Squirmy server.
type Client struct {
	cfg              ClientConfig
	wsURL            string
	targetAddr       string
	targetTLS        bool
	targetServerName string
	logger           *slog.Logger
	httpClient       *http.Client

	activeConns atomic.Int64
	bytesIn     atomic.Int64
	bytesOut    atomic.Int64

	reconnectCh chan struct{}

	mu            sync.Mutex
	running       bool
	runCancel     context.CancelFunc
	doneCh        chan struct{}
	attemptCancel context.CancelFunc
	session       *yamux.Session
	status        Status
}

type authRejectedError struct {
	Code    string
	Message string
}

func (e *authRejectedError) Error() string {
	if e.Code != "" {
		return fmt.Sprintf("relay auth rejected (%s): %s", e.Code, e.Message)
	}
	return fmt.Sprintf("relay auth rejected: %s", e.Message)
}

// NewClient validates cfg and creates a new disconnected relay Client.
func NewClient(cfg ClientConfig) (*Client, error) {
	if err := ValidateSlug(cfg.Slug); err != nil {
		return nil, err
	}
	wsURL, err := tunnelWSURL(cfg.RelayURL, cfg.Slug)
	if err != nil {
		return nil, err
	}
	if cfg.Identity == nil || len(cfg.Identity.PrivateKey) != ed25519.PrivateKeySize || len(cfg.Identity.PublicKey) != ed25519.PublicKeySize {
		return nil, errors.New("valid Ed25519 identity is required")
	}

	targetAddr, targetTLS, targetServerName, err := parseTargetURL(cfg.TargetURL)
	if err != nil {
		return nil, err
	}

	logger := cfg.Logger
	if logger == nil {
		logger = slog.Default()
	}

	httpClient := cfg.HTTPClient
	if httpClient == nil {
		httpClient = &http.Client{}
	}
	httpClient = noDowngrade(httpClient)

	return &Client{
		cfg:              cfg,
		wsURL:            wsURL,
		targetAddr:       targetAddr,
		targetTLS:        targetTLS,
		targetServerName: targetServerName,
		logger:           logger,
		httpClient:       httpClient,
		reconnectCh:      make(chan struct{}, 1),
		status: Status{
			State:    StateDisconnected,
			Slug:     cfg.Slug,
			RelayURL: cfg.RelayURL,
		},
	}, nil
}

// Start launches the background connection loop and returns immediately.
// Canceling ctx or calling Stop terminates the client cleanly.
func (c *Client) Start(ctx context.Context) error {
	if ctx == nil {
		ctx = context.Background()
	}

	c.mu.Lock()
	if c.running {
		c.mu.Unlock()
		return nil
	}
	runCtx, runCancel := context.WithCancel(ctx)
	doneCh := make(chan struct{})
	c.running = true
	c.runCancel = runCancel
	c.doneCh = doneCh
	c.mu.Unlock()

	go c.runLoop(runCtx, doneCh)
	return nil
}

// Stop gracefully disconnects the tunnel and waits for background goroutines to
// exit, bounded by ctx.
func (c *Client) Stop(ctx context.Context) error {
	if ctx == nil {
		ctx = context.Background()
	}

	c.mu.Lock()
	if !c.running {
		c.mu.Unlock()
		return nil
	}
	runCancel := c.runCancel
	attemptCancel := c.attemptCancel
	session := c.session
	doneCh := c.doneCh
	c.mu.Unlock()

	if runCancel != nil {
		runCancel()
	}
	if attemptCancel != nil {
		attemptCancel()
	}
	if session != nil {
		_ = session.Close()
	}

	select {
	case <-doneCh:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// ReconnectNow interrupts any active backoff or current session and triggers an
// immediate reconnect attempt.
func (c *Client) ReconnectNow() {
	select {
	case c.reconnectCh <- struct{}{}:
	default:
	}

	c.mu.Lock()
	attemptCancel := c.attemptCancel
	session := c.session
	c.mu.Unlock()

	if attemptCancel != nil {
		attemptCancel()
	}
	if session != nil {
		_ = session.Close()
	}
}

// Status returns a snapshot of the client's current status and traffic counters.
func (c *Client) Status() Status {
	c.mu.Lock()
	st := c.status
	c.mu.Unlock()

	st.ActiveConns = c.activeConns.Load()
	st.BytesIn = c.bytesIn.Load()
	st.BytesOut = c.bytesOut.Load()
	return st
}

func (c *Client) updateStatus(fn func(*Status)) {
	c.mu.Lock()
	fn(&c.status)
	snap := c.status
	c.mu.Unlock()

	snap.ActiveConns = c.activeConns.Load()
	snap.BytesIn = c.bytesIn.Load()
	snap.BytesOut = c.bytesOut.Load()

	if c.cfg.OnStatus != nil {
		c.cfg.OnStatus(snap)
	}
}

func (c *Client) runLoop(runCtx context.Context, doneCh chan struct{}) {
	defer func() {
		c.mu.Lock()
		c.running = false
		c.runCancel = nil
		c.attemptCancel = nil
		c.session = nil
		c.mu.Unlock()

		c.updateStatus(func(s *Status) {
			s.State = StateDisconnected
			s.ConnectedAt = time.Time{}
		})
		close(doneCh)
	}()

	const (
		initialBackoff = 500 * time.Millisecond
		maxBackoff     = 30 * time.Second
		rejectedDelay  = 15 * time.Second
	)
	backoff := initialBackoff

	for {
		if runCtx.Err() != nil {
			return
		}

		// Drain any stale reconnect triggers before starting an attempt.
		select {
		case <-c.reconnectCh:
		default:
		}

		connected, err := c.connectAndServe(runCtx)
		if runCtx.Err() != nil {
			return
		}

		if connected {
			backoff = initialBackoff
		}

		// If ReconnectNow() was triggered, reconnect immediately without sleeping.
		select {
		case <-c.reconnectCh:
			backoff = initialBackoff
			continue
		default:
		}

		delay := jitterDuration(backoff)
		var authErr *authRejectedError
		if errors.As(err, &authErr) {
			if delay < rejectedDelay {
				delay = rejectedDelay
			}
		}

		if err != nil {
			c.logger.Warn("relay connection ended, scheduling reconnect",
				"slug", c.cfg.Slug,
				"error", err,
				"retryIn", delay.Round(time.Millisecond),
			)
		}

		timer := time.NewTimer(delay)
		select {
		case <-runCtx.Done():
			timer.Stop()
			return
		case <-c.reconnectCh:
			timer.Stop()
			backoff = initialBackoff
		case <-timer.C:
			backoff *= 2
			if backoff > maxBackoff {
				backoff = maxBackoff
			}
		}
	}
}

func (c *Client) connectAndServe(runCtx context.Context) (bool, error) {
	attemptCtx, attemptCancel := context.WithCancel(runCtx)
	c.mu.Lock()
	c.attemptCancel = attemptCancel
	c.mu.Unlock()
	defer func() {
		attemptCancel()
		c.mu.Lock()
		c.attemptCancel = nil
		c.session = nil
		c.mu.Unlock()
	}()

	c.updateStatus(func(s *Status) {
		s.State = StateConnecting
	})

	handshakeCtx, handshakeCancel := context.WithTimeout(attemptCtx, 15*time.Second)
	defer handshakeCancel()

	wsConn, _, err := websocket.Dial(handshakeCtx, c.wsURL, &websocket.DialOptions{
		HTTPClient:      c.httpClient,
		CompressionMode: websocket.CompressionDisabled,
	})
	if err != nil {
		if runCtx.Err() != nil {
			return false, runCtx.Err()
		}
		c.setError(err)
		return false, fmt.Errorf("dial relay websocket: %w", err)
	}

	var challenge TunnelChallenge
	if err := wsjson.Read(handshakeCtx, wsConn, &challenge); err != nil {
		_ = wsConn.Close(websocket.StatusInternalError, "challenge read failed")
		if runCtx.Err() != nil {
			return false, runCtx.Err()
		}
		c.setError(err)
		return false, fmt.Errorf("read challenge: %w", err)
	}
	if challenge.Nonce == "" {
		_ = wsConn.Close(websocket.StatusPolicyViolation, "missing nonce")
		err := errors.New("relay sent empty challenge nonce")
		c.setError(err)
		return false, err
	}

	sig, err := c.cfg.Identity.SignAuth(c.cfg.Slug, challenge.Nonce, challenge.Timestamp)
	if err != nil {
		_ = wsConn.Close(websocket.StatusInternalError, "sign failed")
		c.setError(err)
		return false, err
	}

	authResp := TunnelAuthResponse{
		PublicKey: c.cfg.Identity.PublicKeyBase64(),
		Signature: sig,
	}
	if err := wsjson.Write(handshakeCtx, wsConn, authResp); err != nil {
		_ = wsConn.Close(websocket.StatusInternalError, "auth write failed")
		if runCtx.Err() != nil {
			return false, runCtx.Err()
		}
		c.setError(err)
		return false, fmt.Errorf("write auth response: %w", err)
	}

	var authResult TunnelAuthResult
	if err := wsjson.Read(handshakeCtx, wsConn, &authResult); err != nil {
		_ = wsConn.Close(websocket.StatusInternalError, "auth result read failed")
		if runCtx.Err() != nil {
			return false, runCtx.Err()
		}
		c.setError(err)
		return false, fmt.Errorf("read auth result: %w", err)
	}
	if !authResult.OK {
		_ = wsConn.Close(websocket.StatusNormalClosure, "auth rejected")
		rejErr := &authRejectedError{
			Code:    authResult.Code,
			Message: authResult.Error,
		}
		c.setError(rejErr)
		return false, rejErr
	}

	publicURL := authResult.PublicURL
	if publicURL == "" {
		publicURL = challenge.PublicURL
	}

	wsConn.SetReadLimit(-1)
	netConn := websocket.NetConn(attemptCtx, wsConn, websocket.MessageBinary)
	session, err := yamux.Server(netConn, DefaultYamuxConfig())
	if err != nil {
		_ = netConn.Close()
		c.setError(err)
		return false, fmt.Errorf("start yamux server: %w", err)
	}

	c.mu.Lock()
	c.session = session
	c.mu.Unlock()

	now := time.Now().UTC()
	c.updateStatus(func(s *Status) {
		s.State = StateConnected
		s.PublicURL = publicURL
		s.ConnectedAt = now
		s.LastError = ""
	})
	c.logger.Info("relay tunnel connected",
		"slug", c.cfg.Slug,
		"publicUrl", publicURL,
		"target", c.cfg.TargetURL,
	)

	var streamWG sync.WaitGroup
	defer func() {
		_ = session.Close()
		attemptCancel()
		streamWG.Wait()
	}()

	for {
		stream, err := session.AcceptStream()
		if err != nil {
			if runCtx.Err() != nil {
				return true, runCtx.Err()
			}
			// If ReconnectNow closed the session, return cleanly.
			if attemptCtx.Err() != nil {
				return true, attemptCtx.Err()
			}
			c.setError(err)
			return true, fmt.Errorf("accept yamux stream: %w", err)
		}

		streamWG.Add(1)
		go func(st *yamux.Stream) {
			defer streamWG.Done()
			c.handleStream(attemptCtx, st)
		}(stream)
	}
}

func (c *Client) setError(err error) {
	c.updateStatus(func(s *Status) {
		s.State = StateError
		s.ConnectedAt = time.Time{}
		s.LastError = err.Error()
	})
}

func (c *Client) handleStream(ctx context.Context, stream *yamux.Stream) {
	c.activeConns.Add(1)
	defer func() {
		c.activeConns.Add(-1)
		_ = stream.Close()
	}()

	dialer := &net.Dialer{
		Timeout:   10 * time.Second,
		KeepAlive: 30 * time.Second,
	}

	var (
		localConn net.Conn
		err       error
	)
	if c.targetTLS {
		tlsDialer := &tls.Dialer{
			NetDialer: dialer,
			Config: &tls.Config{
				ServerName: c.targetServerName,
			},
		}
		localConn, err = tlsDialer.DialContext(ctx, "tcp", c.targetAddr)
	} else {
		localConn, err = dialer.DialContext(ctx, "tcp", c.targetAddr)
	}
	if err != nil {
		c.logger.Warn("failed to dial local target",
			"target", c.targetAddr,
			"error", err,
		)
		return
	}
	defer localConn.Close()

	// Cancel active splice if the tunnel session shuts down.
	stopWatch := context.AfterFunc(ctx, func() {
		_ = stream.Close()
		_ = localConn.Close()
	})
	defer stopWatch()

	var wg sync.WaitGroup
	wg.Add(2)

	// Relay -> Local target (bytes in)
	go func() {
		defer wg.Done()
		buf := streamCopyBufPool.Get().(*[streamCopyBufferSize]byte)
		defer streamCopyBufPool.Put(buf)
		_, _ = io.CopyBuffer(&countingWriter{w: localConn, counter: &c.bytesIn}, stream, buf[:])
		// The relay closes the yamux stream when the connection or WebSocket
		// session finishes or aborts; closing localConn ensures streaming
		// responses (e.g. live transcodes) abort immediately.
		_ = localConn.Close()
	}()

	// Local target -> Relay (bytes out)
	go func() {
		defer wg.Done()
		buf := streamCopyBufPool.Get().(*[streamCopyBufferSize]byte)
		defer streamCopyBufPool.Put(buf)
		_, _ = io.CopyBuffer(&countingWriter{w: stream, counter: &c.bytesOut}, localConn, buf[:])
		// Signal FIN on the yamux stream so the relay finishes reading cleanly.
		_ = stream.Close()
	}()

	wg.Wait()
}

type countingWriter struct {
	w       io.Writer
	counter *atomic.Int64
}

func (cw *countingWriter) Write(p []byte) (int, error) {
	n, err := cw.w.Write(p)
	if n > 0 {
		cw.counter.Add(int64(n))
	}
	return n, err
}

func parseTargetURL(raw string) (addr string, useTLS bool, serverName string, err error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return "", false, "", fmt.Errorf("invalid target URL: %w", err)
	}
	switch strings.ToLower(u.Scheme) {
	case "http":
		useTLS = false
	case "https":
		useTLS = true
	default:
		return "", false, "", fmt.Errorf("invalid target URL scheme %q (expected http or https)", u.Scheme)
	}
	host := u.Hostname()
	if host == "" {
		return "", false, "", errors.New("target URL must include a host")
	}
	port := u.Port()
	if port == "" {
		if useTLS {
			port = "443"
		} else {
			port = "80"
		}
	}
	return net.JoinHostPort(host, port), useTLS, host, nil
}

func jitterDuration(d time.Duration) time.Duration {
	var b [8]byte
	if _, err := rand.Read(b[:]); err != nil {
		return d
	}
	// Uniform jitter in [0.8, 1.2)
	frac := float64(binary.BigEndian.Uint64(b[:])%(1<<20)) / float64(1<<20)
	multiplier := 0.8 + 0.4*frac
	return time.Duration(float64(d) * multiplier)
}
