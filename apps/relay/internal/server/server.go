package server

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/IsaacThoman/squirmy/apps/relay/internal/limits"
	"github.com/IsaacThoman/squirmy/apps/relay/internal/store"
	relay "github.com/IsaacThoman/squirmy/packages/relay-go"
	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"github.com/hashicorp/yamux"
)

// Server is the Squirmy relay HTTP/WebSocket control plane and reverse proxy.
type Server struct {
	cfg         Config
	store       *store.Store
	regLimiter  *limits.SlidingWindowLimiter
	startedAt   time.Time
	shutdownCtx context.Context
	shutdownFn  context.CancelFunc
	reaperDone  chan struct{}
	connWG      sync.WaitGroup

	mu      sync.RWMutex
	tunnels map[string]*activeTunnel

	activeStreams atomic.Int64
	totalBytesIn  atomic.Int64
	totalBytesOut atomic.Int64
}

// New opens the durable store and initializes a relay Server.
func New(cfg Config) (*Server, error) {
	if err := cfg.Validate(); err != nil {
		return nil, err
	}

	st, err := store.Open(cfg.DataDir)
	if err != nil {
		return nil, err
	}

	shutdownCtx, shutdownFn := context.WithCancel(context.Background())

	s := &Server{
		cfg:         cfg,
		store:       st,
		regLimiter:  limits.NewSlidingWindowLimiter(cfg.RegisterRatePerHour, time.Hour),
		startedAt:   cfg.Now(),
		shutdownCtx: shutdownCtx,
		shutdownFn:  shutdownFn,
		reaperDone:  make(chan struct{}),
		tunnels:     make(map[string]*activeTunnel),
	}

	go s.runIdleReaper()
	return s, nil
}

// Close disconnects all active tunnels, stops background tasks, and closes the store.
func (s *Server) Close() error {
	s.shutdownFn()
	<-s.reaperDone

	s.mu.Lock()
	active := make([]*activeTunnel, 0, len(s.tunnels))
	for _, t := range s.tunnels {
		active = append(active, t)
	}
	s.tunnels = make(map[string]*activeTunnel)
	s.mu.Unlock()

	for _, t := range active {
		t.Close()
	}

	s.connWG.Wait()
	return s.store.Close()
}

// Handler returns the root http.Handler routing control requests and public tunnel subdomains.
func (s *Server) Handler() http.Handler {
	return http.HandlerFunc(s.serveHTTP)
}

// ReapIdleNow runs an idle-slug sweep immediately using the configured clock and IdleTTLDays.
func (s *Server) ReapIdleNow() ([]string, error) {
	if s.cfg.IdleTTLDays <= 0 || s.cfg.RegistrationMode != RegistrationModeOpen {
		return nil, nil
	}
	cutoff := s.cfg.Now().Add(-time.Duration(s.cfg.IdleTTLDays) * 24 * time.Hour)
	s.mu.RLock()
	active := make(map[string]bool, len(s.tunnels))
	for slug := range s.tunnels {
		active[slug] = true
	}
	s.mu.RUnlock()

	reaped, err := s.store.ReapIdle(cutoff, active)
	if err != nil {
		return nil, err
	}
	if len(reaped) > 0 {
		var closeTunnels []*activeTunnel
		s.mu.Lock()
		for _, slug := range reaped {
			if tun, ok := s.tunnels[slug]; ok {
				delete(s.tunnels, slug)
				closeTunnels = append(closeTunnels, tun)
			}
		}
		s.mu.Unlock()
		for _, tun := range closeTunnels {
			tun.Close()
		}
		s.cfg.Logger.Info("reaped idle relay slugs", "count", len(reaped))
	}
	return reaped, nil
}

func (s *Server) runIdleReaper() {
	defer close(s.reaperDone)
	if s.cfg.IdleTTLDays <= 0 || s.cfg.RegistrationMode != RegistrationModeOpen {
		<-s.shutdownCtx.Done()
		return
	}

	ticker := time.NewTicker(time.Hour)
	defer ticker.Stop()

	for {
		select {
		case <-s.shutdownCtx.Done():
			return
		case <-ticker.C:
			if _, err := s.ReapIdleNow(); err != nil {
				s.cfg.Logger.Error("idle slug reap failed", "error", err)
			}
		}
	}
}

func (s *Server) serveHTTP(w http.ResponseWriter, r *http.Request) {
	host := extractHost(r.Host)
	if s.isControlHost(host) {
		s.serveControl(w, r)
		return
	}

	suffix := "." + s.cfg.BaseDomain
	if strings.HasSuffix(host, suffix) {
		slug := strings.TrimSuffix(host, suffix)
		if strings.Contains(slug, ".") || relay.ValidateSlug(slug) != nil {
			writeProxyError(w, r, http.StatusNotFound, "tunnel_not_found",
				"Not Found",
				"No Squirmy server is registered at this address.")
			return
		}
		s.serveTunnelProxy(w, r, slug)
		return
	}

	writeProxyError(w, r, http.StatusNotFound, "unknown_host",
		"Not Found",
		"This host is not served by this Squirmy relay.")
}

func (s *Server) isControlHost(host string) bool {
	return host == s.cfg.BaseDomain || host == "localhost" || host == "127.0.0.1" || host == "::1"
}

func (s *Server) serveControl(w http.ResponseWriter, r *http.Request) {
	path := r.URL.Path
	switch {
	case path == "/v1/health" && (r.Method == http.MethodGet || r.Method == http.MethodHead):
		s.handleHealth(w, r)
	case path == "/v1/register" && r.Method == http.MethodPost:
		s.handleRegister(w, r)
	case path == "/v1/tunnel" && r.Method == http.MethodGet:
		s.handleTunnelWS(w, r)
	case strings.HasPrefix(path, "/v1/admin/"):
		s.handleAdmin(w, r)
	default:
		writeAPIError(w, http.StatusNotFound, "not_found", "Endpoint not found.")
	}
}

func (s *Server) handleHealth(w http.ResponseWriter, _ *http.Request) {
	s.mu.RLock()
	active := len(s.tunnels)
	s.mu.RUnlock()

	writeJSON(w, http.StatusOK, map[string]any{
		"status":        "ok",
		"activeTunnels": active,
	})
}

func (s *Server) handleRegister(w http.ResponseWriter, r *http.Request) {
	clientIP := s.realClientIP(r)
	if allowed, retryAfter := s.regLimiter.Allow(clientIP); !allowed {
		w.Header().Set("Retry-After", strconv.Itoa(int(retryAfter.Seconds())))
		writeAPIError(w, http.StatusTooManyRequests, "rate_limited", "Too many registration requests. Try again later.")
		return
	}

	body, err := io.ReadAll(io.LimitReader(r.Body, 16*1024))
	if err != nil {
		writeAPIError(w, http.StatusBadRequest, "invalid_request", "Failed to read request body.")
		return
	}

	var req relay.RegisterRequest
	if err := json.Unmarshal(body, &req); err != nil {
		writeAPIError(w, http.StatusBadRequest, "invalid_request", "Request body must be valid JSON.")
		return
	}

	pub, err := relay.ParsePublicKeyBase64(req.PublicKey)
	if err != nil {
		writeAPIError(w, http.StatusBadRequest, "invalid_public_key", "A valid base64 Ed25519 public key is required.")
		return
	}
	canonicalPub := (&relay.Identity{PublicKey: pub}).PublicKeyBase64()

	switch s.cfg.RegistrationMode {
	case RegistrationModeToken:
		if !constantTimeEqual(req.Token, s.cfg.RegistrationToken) {
			writeAPIError(w, http.StatusUnauthorized, "invalid_token", "Invalid registration token.")
			return
		}
	case RegistrationModeAllowlist:
		if _, ok := s.cfg.normalizedAllowlist[canonicalPub]; !ok {
			writeAPIError(w, http.StatusForbidden, "key_not_allowed", "This public key is not authorized to register on this relay.")
			return
		}
	case RegistrationModeOpen:
		// Open registration.
	}

	now := s.cfg.Now()
	var rec *store.TunnelRecord

	if strings.TrimSpace(req.Slug) != "" {
		slug := strings.TrimSpace(req.Slug)
		if err := relay.ValidateSlug(slug); err != nil {
			code := "invalid_slug"
			if errors.Is(err, relay.ErrReservedSlug) {
				code = "reserved_slug"
			}
			writeAPIError(w, http.StatusBadRequest, code, err.Error())
			return
		}
		rec, _, err = s.store.Register(slug, canonicalPub, strings.TrimSpace(req.RequestedDomain), s.cfg.MaxTunnels, now)
	} else {
		rec, err = s.store.RegisterAuto(canonicalPub, strings.TrimSpace(req.RequestedDomain), s.cfg.MaxTunnels, now, relay.GenerateSlug)
	}

	if err != nil {
		switch {
		case errors.Is(err, store.ErrBanned):
			writeAPIError(w, http.StatusForbidden, "tunnel_banned", "This slug has been disabled.")
		case errors.Is(err, store.ErrSlugTaken):
			writeAPIError(w, http.StatusConflict, "slug_taken", "This slug is already registered to another server.")
		case errors.Is(err, store.ErrMaxTunnelsReached):
			writeAPIError(w, http.StatusServiceUnavailable, "relay_full", "This relay has reached its maximum tunnel capacity.")
		default:
			s.cfg.Logger.Error("register slug failed", "error", err)
			writeAPIError(w, http.StatusInternalServerError, "internal_error", "Failed to register slug.")
		}
		return
	}

	writeJSON(w, http.StatusOK, relay.RegisterResponse{
		Slug:       rec.Slug,
		PublicURL:  s.publicURL(rec.Slug),
		BaseDomain: s.cfg.BaseDomain,
	})
}

func (s *Server) handleTunnelWS(w http.ResponseWriter, r *http.Request) {
	s.connWG.Add(1)
	defer s.connWG.Done()

	slug := strings.TrimSpace(r.URL.Query().Get("slug"))
	if err := relay.ValidateSlug(slug); err != nil {
		writeAPIError(w, http.StatusBadRequest, "invalid_slug", err.Error())
		return
	}

	wsConn, err := websocket.Accept(w, r, &websocket.AcceptOptions{
		InsecureSkipVerify: true,
		CompressionMode:    websocket.CompressionDisabled,
	})
	if err != nil {
		s.cfg.Logger.Debug("websocket upgrade failed", "slug", slug, "error", err)
		return
	}

	handshakeCtx, handshakeCancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer handshakeCancel()

	nonceBytes := make([]byte, 32)
	if _, err := rand.Read(nonceBytes); err != nil {
		_ = wsConn.Close(websocket.StatusInternalError, "nonce generation failed")
		return
	}
	nonce := base64.RawURLEncoding.EncodeToString(nonceBytes)
	ts := s.cfg.Now().Unix()
	publicURL := s.publicURL(slug)

	challenge := relay.TunnelChallenge{
		Nonce:     nonce,
		Timestamp: ts,
		PublicURL: publicURL,
	}
	if err := wsjson.Write(handshakeCtx, wsConn, challenge); err != nil {
		_ = wsConn.Close(websocket.StatusInternalError, "challenge send failed")
		return
	}

	var authResp relay.TunnelAuthResponse
	if err := wsjson.Read(handshakeCtx, wsConn, &authResp); err != nil {
		_ = wsConn.Close(websocket.StatusPolicyViolation, "invalid auth response")
		return
	}

	rec, err := s.store.Get(slug)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			s.rejectTunnelAuth(handshakeCtx, wsConn, "unknown_slug", "Slug is not registered.")
			return
		}
		s.rejectTunnelAuth(handshakeCtx, wsConn, "internal_error", "Failed to verify slug.")
		return
	}
	if rec.Banned {
		s.rejectTunnelAuth(handshakeCtx, wsConn, "tunnel_banned", "This relay address has been disabled.")
		return
	}

	pub, err := relay.ParsePublicKeyBase64(authResp.PublicKey)
	if err != nil {
		s.rejectTunnelAuth(handshakeCtx, wsConn, "invalid_signature", "Invalid public key.")
		return
	}
	canonicalPub := (&relay.Identity{PublicKey: pub}).PublicKeyBase64()
	if !constantTimeEqual(canonicalPub, rec.PublicKey) {
		s.rejectTunnelAuth(handshakeCtx, wsConn, "invalid_signature", "Public key does not match slug owner.")
		return
	}
	if err := relay.VerifyAuth(pub, slug, nonce, ts, authResp.Signature); err != nil {
		s.rejectTunnelAuth(handshakeCtx, wsConn, "invalid_signature", "Signature verification failed.")
		return
	}

	if err := wsjson.Write(handshakeCtx, wsConn, relay.TunnelAuthResult{
		OK:        true,
		PublicURL: publicURL,
	}); err != nil {
		_ = wsConn.Close(websocket.StatusInternalError, "auth ack failed")
		return
	}

	wsConn.SetReadLimit(-1)
	sessionCtx, sessionCancel := context.WithCancel(s.shutdownCtx)
	defer sessionCancel()

	netConn := websocket.NetConn(sessionCtx, wsConn, websocket.MessageBinary)
	ymSession, err := yamux.Client(netConn, relay.DefaultYamuxConfig())
	if err != nil {
		_ = netConn.Close()
		s.cfg.Logger.Warn("failed to initialize yamux client", "slug", slug, "error", err)
		return
	}

	publicHost := slug + "." + s.cfg.BaseDomain
	tun := newActiveTunnel(
		sessionCtx,
		slug,
		publicHost,
		publicURL,
		s.cfg.PublicScheme,
		ymSession,
		s.cfg.MaxStreamsPerTunnel,
		s.cfg.MaxBytesPerSecond,
		s.realClientIP,
		&s.activeStreams,
		&s.totalBytesIn,
		&s.totalBytesOut,
	)

	now := s.cfg.Now()
	// Revalidate the registration while holding the lock used by ban, delete and
	// expiry. Authentication and the WebSocket upgrade happen outside the lock.
	s.mu.Lock()
	current, err := s.store.Get(slug)
	if err != nil || current.Banned || !constantTimeEqual(canonicalPub, current.PublicKey) ||
		s.shutdownCtx.Err() != nil {
		s.mu.Unlock()
		tun.Close()
		return
	}
	prev := s.tunnels[slug]
	s.tunnels[slug] = tun
	s.mu.Unlock()

	if prev != nil {
		s.cfg.Logger.Info("replacing existing tunnel session", "slug", slug)
		prev.Close()
	}

	_ = s.store.Touch(slug, now)
	s.cfg.Logger.Info("tunnel connected", "slug", slug, "remote", s.realClientIP(r))

	defer func() {
		tun.Close()
		s.mu.Lock()
		if s.tunnels[slug] == tun {
			delete(s.tunnels, slug)
		}
		s.mu.Unlock()

		_ = s.store.AddBytes(slug, tun.bytesIn.Load(), tun.bytesOut.Load(), s.cfg.Now())
		s.cfg.Logger.Info("tunnel disconnected",
			"slug", slug,
			"bytesIn", tun.bytesIn.Load(),
			"bytesOut", tun.bytesOut.Load(),
		)
	}()

	select {
	case <-ymSession.CloseChan():
	case <-tun.ctx.Done():
	case <-s.shutdownCtx.Done():
	}
}

func (s *Server) rejectTunnelAuth(ctx context.Context, wsConn *websocket.Conn, code, msg string) {
	_ = wsjson.Write(ctx, wsConn, relay.TunnelAuthResult{
		OK:    false,
		Code:  code,
		Error: msg,
	})
	_ = wsConn.Close(websocket.StatusPolicyViolation, msg)
}

func (s *Server) serveTunnelProxy(w http.ResponseWriter, r *http.Request, slug string) {
	s.mu.RLock()
	tun := s.tunnels[slug]
	s.mu.RUnlock()

	if tun != nil && !tun.session.IsClosed() {
		tun.proxy.ServeHTTP(w, r)
		return
	}

	rec, err := s.store.Get(slug)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeProxyError(w, r, http.StatusNotFound, "tunnel_not_found",
				"Server Not Found",
				"No Squirmy server is registered at this address.")
			return
		}
		writeProxyError(w, r, http.StatusInternalServerError, "internal_error",
			"Relay Error",
			"Unable to look up this Squirmy server right now.")
		return
	}

	if rec.Banned {
		writeProxyError(w, r, http.StatusForbidden, "tunnel_banned",
			"Server Disabled",
			"This Squirmy relay address has been disabled.")
		return
	}

	writeProxyError(w, r, http.StatusServiceUnavailable, "server_offline",
		"Server Offline",
		"This Squirmy server is currently offline.")
}

func (s *Server) handleAdmin(w http.ResponseWriter, r *http.Request) {
	if s.cfg.AdminToken == "" {
		writeAPIError(w, http.StatusNotFound, "not_found", "Admin API is disabled.")
		return
	}

	auth := r.Header.Get("Authorization")
	const prefix = "Bearer "
	if !strings.HasPrefix(auth, prefix) || !constantTimeEqual(strings.TrimPrefix(auth, prefix), s.cfg.AdminToken) {
		writeAPIError(w, http.StatusUnauthorized, "unauthorized", "Invalid or missing admin token.")
		return
	}

	sub := strings.TrimPrefix(r.URL.Path, "/v1/admin/")
	switch {
	case sub == "tunnels" && r.Method == http.MethodGet:
		s.handleAdminListTunnels(w)
	case sub == "metrics" && r.Method == http.MethodGet:
		s.handleAdminMetrics(w)
	case strings.HasPrefix(sub, "tunnels/"):
		s.handleAdminTunnelAction(w, r, strings.TrimPrefix(sub, "tunnels/"))
	default:
		writeAPIError(w, http.StatusNotFound, "not_found", "Admin endpoint not found.")
	}
}

type adminTunnelView struct {
	Slug          string     `json:"slug"`
	PublicKey     string     `json:"publicKey"`
	PublicURL     string     `json:"publicUrl"`
	Connected     bool       `json:"connected"`
	ConnectedAt   *time.Time `json:"connectedAt,omitempty"`
	CreatedAt     time.Time  `json:"createdAt"`
	LastSeenAt    time.Time  `json:"lastSeenAt"`
	Banned        bool       `json:"banned"`
	BanReason     string     `json:"banReason,omitempty"`
	ActiveStreams int64      `json:"activeStreams"`
	BytesIn       int64      `json:"bytesIn"`
	BytesOut      int64      `json:"bytesOut"`
}

func (s *Server) handleAdminListTunnels(w http.ResponseWriter) {
	records, err := s.store.List()
	if err != nil {
		writeAPIError(w, http.StatusInternalServerError, "internal_error", "Failed to list tunnels.")
		return
	}

	s.mu.RLock()
	activeSnapshot := make(map[string]*activeTunnel, len(s.tunnels))
	for k, v := range s.tunnels {
		activeSnapshot[k] = v
	}
	s.mu.RUnlock()

	out := make([]adminTunnelView, 0, len(records))
	for _, rec := range records {
		view := adminTunnelView{
			Slug:       rec.Slug,
			PublicKey:  rec.PublicKey,
			PublicURL:  s.publicURL(rec.Slug),
			CreatedAt:  rec.CreatedAt,
			LastSeenAt: rec.LastSeenAt,
			Banned:     rec.Banned,
			BanReason:  rec.BanReason,
			BytesIn:    rec.TotalBytesIn,
			BytesOut:   rec.TotalBytesOut,
		}
		if tun, ok := activeSnapshot[rec.Slug]; ok && !tun.session.IsClosed() {
			t := tun.connectedAt
			view.Connected = true
			view.ConnectedAt = &t
			view.ActiveStreams = tun.activeStreams.Load()
			view.BytesIn += tun.bytesIn.Load()
			view.BytesOut += tun.bytesOut.Load()
		}
		out = append(out, view)
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"tunnels": out,
	})
}

func (s *Server) handleAdminTunnelAction(w http.ResponseWriter, r *http.Request, rest string) {
	parts := strings.Split(strings.Trim(rest, "/"), "/")
	if len(parts) == 0 || parts[0] == "" {
		writeAPIError(w, http.StatusNotFound, "not_found", "Slug is required.")
		return
	}
	slug := parts[0]

	if len(parts) == 1 && r.Method == http.MethodDelete {
		if err := s.deleteSlug(slug); err != nil {
			if errors.Is(err, store.ErrNotFound) {
				writeAPIError(w, http.StatusNotFound, "tunnel_not_found", "Slug not found.")
				return
			}
			writeAPIError(w, http.StatusInternalServerError, "internal_error", "Failed to delete slug.")
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"deleted": true,
			"slug":    slug,
		})
		return
	}

	if len(parts) == 2 && parts[1] == "ban" {
		switch r.Method {
		case http.MethodPost:
			var body struct {
				Reason string `json:"reason"`
			}
			if r.Body != nil {
				_ = json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&body)
			}
			rec, err := s.setSlugBanned(slug, true, strings.TrimSpace(body.Reason), s.cfg.Now())
			if err != nil {
				if errors.Is(err, store.ErrNotFound) {
					writeAPIError(w, http.StatusNotFound, "tunnel_not_found", "Slug not found.")
					return
				}
				writeAPIError(w, http.StatusInternalServerError, "internal_error", "Failed to ban slug.")
				return
			}
			writeJSON(w, http.StatusOK, rec)
			return
		case http.MethodDelete:
			rec, err := s.setSlugBanned(slug, false, "", s.cfg.Now())
			if err != nil {
				if errors.Is(err, store.ErrNotFound) {
					writeAPIError(w, http.StatusNotFound, "tunnel_not_found", "Slug not found.")
					return
				}
				writeAPIError(w, http.StatusInternalServerError, "internal_error", "Failed to unban slug.")
				return
			}
			writeJSON(w, http.StatusOK, rec)
			return
		}
	}

	writeAPIError(w, http.StatusMethodNotAllowed, "method_not_allowed", "Unsupported admin operation.")
}

func (s *Server) handleAdminMetrics(w http.ResponseWriter) {
	records, err := s.store.List()
	if err != nil {
		writeAPIError(w, http.StatusInternalServerError, "internal_error", "Failed to collect metrics.")
		return
	}

	var banned int
	var persistedIn, persistedOut int64
	for _, rec := range records {
		if rec.Banned {
			banned++
		}
		persistedIn += rec.TotalBytesIn
		persistedOut += rec.TotalBytesOut
	}

	s.mu.RLock()
	activeCount := len(s.tunnels)
	var liveIn, liveOut int64
	for _, tun := range s.tunnels {
		liveIn += tun.bytesIn.Load()
		liveOut += tun.bytesOut.Load()
	}
	s.mu.RUnlock()

	writeJSON(w, http.StatusOK, map[string]any{
		"activeTunnels":   activeCount,
		"registeredSlugs": len(records),
		"bannedSlugs":     banned,
		"activeStreams":   s.activeStreams.Load(),
		"totalBytesIn":    persistedIn + liveIn,
		"totalBytesOut":   persistedOut + liveOut,
		"uptimeSeconds":   int64(s.cfg.Now().Sub(s.startedAt).Seconds()),
	})
}

func (s *Server) deleteSlug(slug string) error {
	s.mu.Lock()
	err := s.store.Delete(slug)
	var tun *activeTunnel
	if err == nil {
		tun = s.tunnels[slug]
		delete(s.tunnels, slug)
	}
	s.mu.Unlock()
	if tun != nil {
		tun.Close()
	}
	return err
}

func (s *Server) setSlugBanned(slug string, banned bool, reason string, now time.Time) (*store.TunnelRecord, error) {
	s.mu.Lock()
	rec, err := s.store.SetBanned(slug, banned, reason, now)
	var tun *activeTunnel
	if err == nil && banned {
		tun = s.tunnels[slug]
		delete(s.tunnels, slug)
	}
	s.mu.Unlock()
	if tun != nil {
		tun.Close()
	}
	return rec, err
}

func (s *Server) publicURL(slug string) string {
	return fmt.Sprintf("%s://%s.%s", s.cfg.PublicScheme, slug, s.cfg.BaseDomain)
}

func (s *Server) realClientIP(r *http.Request) string {
	peer := stripPort(r.RemoteAddr)
	if !s.cfg.BehindProxy {
		return peer
	}

	if s.cfg.ClientIPHeader != "" {
		if ip := parseFirstIP(r.Header.Get(s.cfg.ClientIPHeader)); ip != "" {
			return ip
		}
	}
	if ip := parseFirstIP(r.Header.Get("X-Forwarded-For")); ip != "" {
		return ip
	}
	if ip := parseFirstIP(r.Header.Get("X-Real-IP")); ip != "" {
		return ip
	}
	return peer
}

func parseFirstIP(headerVal string) string {
	for _, part := range strings.Split(headerVal, ",") {
		candidate := strings.TrimSpace(part)
		if candidate == "" {
			continue
		}
		if addr, err := netip.ParseAddr(candidate); err == nil {
			return addr.Unmap().String()
		}
	}
	return ""
}

func stripPort(addr string) string {
	if host, _, err := net.SplitHostPort(addr); err == nil {
		if ip, err := netip.ParseAddr(host); err == nil {
			return ip.Unmap().String()
		}
		return host
	}
	if ip, err := netip.ParseAddr(strings.TrimSpace(addr)); err == nil {
		return ip.Unmap().String()
	}
	return addr
}

func extractHost(rawHost string) string {
	h := strings.TrimSpace(rawHost)
	if host, _, err := net.SplitHostPort(h); err == nil {
		h = host
	}
	h = strings.TrimPrefix(h, "[")
	h = strings.TrimSuffix(h, "]")
	h = strings.TrimSuffix(h, ".")
	return strings.ToLower(h)
}

func constantTimeEqual(a, b string) bool {
	if len(a) != len(b) {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(a), []byte(b)) == 1
}
