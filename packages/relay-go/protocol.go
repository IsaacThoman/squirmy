package relay

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/hashicorp/yamux"
)

// RegisterRequest is sent to POST /v1/register to claim or confirm a slug.
type RegisterRequest struct {
	Slug            string `json:"slug,omitempty"`
	PublicKey       string `json:"publicKey"`
	Token           string `json:"token,omitempty"`
	RequestedDomain string `json:"requestedDomain,omitempty"`
}

// RegisterResponse is returned by POST /v1/register on success.
type RegisterResponse struct {
	Slug       string `json:"slug"`
	PublicURL  string `json:"publicUrl"`
	BaseDomain string `json:"baseDomain"`
}

// TunnelChallenge is sent by the relay as the first message on /v1/tunnel.
type TunnelChallenge struct {
	Nonce     string `json:"nonce"`
	Timestamp int64  `json:"timestamp"`
	PublicURL string `json:"publicUrl"`
}

// TunnelAuthResponse is sent by the client in reply to TunnelChallenge.
type TunnelAuthResponse struct {
	PublicKey string `json:"publicKey"`
	Signature string `json:"signature"`
}

// TunnelAuthResult is sent by the relay after validating TunnelAuthResponse.
type TunnelAuthResult struct {
	OK        bool   `json:"ok"`
	PublicURL string `json:"publicUrl,omitempty"`
	Code      string `json:"code,omitempty"`
	Error     string `json:"error,omitempty"`
}

// APIError represents an error returned by the relay HTTP API.
type APIError struct {
	StatusCode int
	Code       string
	Message    string
}

func (e *APIError) Error() string {
	if e.Code != "" && e.Message != "" {
		return fmt.Sprintf("relay api error (%d %s): %s", e.StatusCode, e.Code, e.Message)
	}
	if e.Message != "" {
		return fmt.Sprintf("relay api error (%d): %s", e.StatusCode, e.Message)
	}
	return fmt.Sprintf("relay api error (%d)", e.StatusCode)
}

type apiErrorEnvelope struct {
	Error struct {
		Code    string `json:"code"`
		Message string `json:"message"`
	} `json:"error"`
}

// DefaultYamuxConfig returns the tuned yamux configuration shared by relay server and client.
func DefaultYamuxConfig() *yamux.Config {
	cfg := yamux.DefaultConfig()
	cfg.MaxStreamWindowSize = 1 << 20 // 1 MiB per stream window for WAN throughput with bounded memory
	cfg.EnableKeepAlive = true
	cfg.KeepAliveInterval = 20 * time.Second
	cfg.ConnectionWriteTimeout = 30 * time.Second
	cfg.StreamOpenTimeout = 30 * time.Second
	cfg.StreamCloseTimeout = 5 * time.Minute
	cfg.LogOutput = io.Discard
	return cfg
}

// Register claims a slug on the relay server for id. If req.PublicKey is empty
// and id is non-nil, req.PublicKey is populated from id.
func Register(ctx context.Context, relayURL string, id *Identity, req RegisterRequest) (*RegisterResponse, error) {
	return registerWithClient(ctx, http.DefaultClient, relayURL, id, req)
}

func registerWithClient(ctx context.Context, httpClient *http.Client, relayURL string, id *Identity, req RegisterRequest) (*RegisterResponse, error) {
	baseHTTPURL, err := normalizeHTTPBaseURL(relayURL)
	if err != nil {
		return nil, err
	}
	if req.PublicKey == "" {
		if id == nil {
			return nil, errors.New("public key or identity is required")
		}
		req.PublicKey = id.PublicKeyBase64()
	}
	if _, err := ParsePublicKeyBase64(req.PublicKey); err != nil {
		return nil, err
	}
	if req.Slug != "" {
		if err := ValidateSlug(req.Slug); err != nil {
			return nil, err
		}
	}

	payload, err := json.Marshal(req)
	if err != nil {
		return nil, fmt.Errorf("marshal register request: %w", err)
	}

	if _, hasDeadline := ctx.Deadline(); !hasDeadline {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, 30*time.Second)
		defer cancel()
	}

	if httpClient == nil {
		httpClient = http.DefaultClient
	}
	httpClient = noDowngrade(httpClient)

	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, baseHTTPURL+"/v1/register", bytes.NewReader(payload))
	if err != nil {
		return nil, fmt.Errorf("build register request: %w", err)
	}
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("Accept", "application/json")

	resp, err := httpClient.Do(httpReq)
	if err != nil {
		return nil, fmt.Errorf("send register request: %w", err)
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil, fmt.Errorf("read register response: %w", err)
	}

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		apiErr := &APIError{StatusCode: resp.StatusCode}
		var env apiErrorEnvelope
		if json.Unmarshal(body, &env) == nil && (env.Error.Code != "" || env.Error.Message != "") {
			apiErr.Code = env.Error.Code
			apiErr.Message = env.Error.Message
		} else {
			apiErr.Message = strings.TrimSpace(string(body))
		}
		return nil, apiErr
	}

	var out RegisterResponse
	if err := json.Unmarshal(body, &out); err != nil {
		return nil, fmt.Errorf("decode register response: %w", err)
	}
	if out.Slug == "" || out.PublicURL == "" {
		return nil, errors.New("relay returned incomplete registration response")
	}
	return &out, nil
}

// errInsecureRelay refuses plain HTTP to a relay on another machine: the registration
// token and every proxied request would cross the network unencrypted.
var errInsecureRelay = errors.New("relay URL must use https unless the relay runs on this computer")

// isLoopbackHost reports whether host names this computer, where plain HTTP is allowed
// for development.
func isLoopbackHost(host string) bool {
	host = strings.ToLower(strings.TrimSuffix(host, "."))
	if host == "localhost" || strings.HasSuffix(host, ".localhost") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

// noDowngrade stops a redirect from an https relay to a plain http address.
func noDowngrade(c *http.Client) *http.Client {
	out := *c
	next := c.CheckRedirect
	out.CheckRedirect = func(req *http.Request, via []*http.Request) error {
		if len(via) > 0 && via[0].URL.Scheme == "https" && req.URL.Scheme != "https" {
			return errInsecureRelay
		}
		if req.URL.Scheme == "http" && !isLoopbackHost(req.URL.Hostname()) {
			return errInsecureRelay
		}
		if next != nil {
			return next(req, via)
		}
		if len(via) >= 10 {
			return errors.New("stopped after 10 redirects")
		}
		return nil
	}
	return &out
}

func normalizeHTTPBaseURL(raw string) (string, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return "", fmt.Errorf("invalid relay URL: %w", err)
	}
	switch strings.ToLower(u.Scheme) {
	case "http", "ws":
		u.Scheme = "http"
	case "https", "wss":
		u.Scheme = "https"
	default:
		return "", fmt.Errorf("invalid relay URL scheme %q", u.Scheme)
	}
	if u.Host == "" {
		return "", errors.New("relay URL must include a host")
	}
	if u.Scheme == "http" && !isLoopbackHost(u.Hostname()) {
		return "", errInsecureRelay
	}
	u.Path = strings.TrimRight(u.Path, "/")
	u.RawQuery = ""
	u.Fragment = ""
	return u.String(), nil
}

func tunnelWSURL(rawRelayURL, slug string) (string, error) {
	u, err := url.Parse(strings.TrimSpace(rawRelayURL))
	if err != nil {
		return "", fmt.Errorf("invalid relay URL: %w", err)
	}
	switch strings.ToLower(u.Scheme) {
	case "http", "ws":
		u.Scheme = "ws"
	case "https", "wss":
		u.Scheme = "wss"
	default:
		return "", fmt.Errorf("invalid relay URL scheme %q", u.Scheme)
	}
	if u.Host == "" {
		return "", errors.New("relay URL must include a host")
	}
	if u.Scheme == "ws" && !isLoopbackHost(u.Hostname()) {
		return "", errInsecureRelay
	}
	u.Path = strings.TrimRight(u.Path, "/") + "/v1/tunnel"
	q := url.Values{}
	q.Set("slug", slug)
	u.RawQuery = q.Encode()
	u.Fragment = ""
	return u.String(), nil
}
