package webui

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/rand"
	"crypto/subtle"
	"embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/http"
	"net/url"
	"os"
	goruntime "runtime"
	"strconv"
	"strings"
	"time"

	"github.com/IsaacThoman/squirmy/apps/tray/internal/adapters"
	"github.com/IsaacThoman/squirmy/apps/tray/internal/backup"
	"github.com/IsaacThoman/squirmy/apps/tray/internal/browser"
	"github.com/IsaacThoman/squirmy/apps/tray/internal/config"
	"github.com/IsaacThoman/squirmy/apps/tray/internal/dialog"
	"github.com/IsaacThoman/squirmy/apps/tray/internal/lan"
	"github.com/IsaacThoman/squirmy/apps/tray/internal/supervisor"
	relay "github.com/IsaacThoman/squirmy/packages/relay-go"
)

//go:embed static/*
var staticFS embed.FS

const cookieName = "squirmy_tray_token"

// Server serves the local-only control UI and authenticated JSON/SSE API.
type Server struct {
	sup        *supervisor.Supervisor
	token      string
	listener   net.Listener
	httpServer *http.Server
	port       int

	// Hooks overridable in tests.
	PickFolder func(ctx context.Context, title string) (string, error)
	OpenURL    func(target string) error
	OpenFolder func(dir string) error
}

// New creates a local-only control HTTP server bound strictly to 127.0.0.1.
func New(sup *supervisor.Supervisor, listenAddr string) (*Server, error) {
	if listenAddr == "" {
		listenAddr = "127.0.0.1:0"
	}
	host, portStr, err := net.SplitHostPort(listenAddr)
	if err != nil {
		return nil, fmt.Errorf("invalid control-addr %q: %w", listenAddr, err)
	}
	if host != "127.0.0.1" && host != "localhost" {
		return nil, fmt.Errorf("control server must bind strictly to 127.0.0.1, refusing %q", host)
	}
	bindAddr := net.JoinHostPort("127.0.0.1", portStr)

	ln, err := net.Listen("tcp", bindAddr)
	if err != nil {
		return nil, fmt.Errorf("listen control server on %s: %w", bindAddr, err)
	}

	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		_ = ln.Close()
		return nil, fmt.Errorf("generate control token: %w", err)
	}

	s := &Server{
		sup:        sup,
		token:      hex.EncodeToString(raw),
		listener:   ln,
		port:       ln.Addr().(*net.TCPAddr).Port,
		PickFolder: dialog.PickFolder,
		OpenURL:    browser.OpenURL,
		OpenFolder: browser.OpenFolder,
	}

	mux := http.NewServeMux()
	s.registerRoutes(mux)

	s.httpServer = &http.Server{
		Handler:           s.securityMiddleware(mux),
		ReadHeaderTimeout: 10 * time.Second,
	}
	return s, nil
}

// BaseURL returns the base loopback URL without token.
func (s *Server) BaseURL() string {
	return fmt.Sprintf("http://127.0.0.1:%d", s.port)
}

// AuthURL returns the tokenized URL that sets the HttpOnly session cookie and redirects to /.
// When next is a safe relative path (e.g. "/admin/host"), it is preserved via ?next=... so the
// boot page can redirect directly to that path once Squirmy is ready.
func (s *Server) AuthURL(next string) string {
	u := fmt.Sprintf("http://127.0.0.1:%d/?token=%s", s.port, s.token)
	if safe := sanitizeNextPath(next); safe != "" {
		return u + "&next=" + url.QueryEscape(safe)
	}
	if strings.HasPrefix(next, "#") {
		return u + next
	}
	return u
}

func sanitizeNextPath(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" || raw == "/" {
		return ""
	}
	if !strings.HasPrefix(raw, "/") || strings.HasPrefix(raw, "//") || strings.HasPrefix(raw, `/\`) {
		return ""
	}
	if strings.ContainsAny(raw, "\r\n") {
		return ""
	}
	return raw
}

// Token returns the per-launch secret token.
func (s *Server) Token() string { return s.token }

// Port returns the bound TCP port.
func (s *Server) Port() int { return s.port }

// Serve begins accepting HTTP requests on the loopback listener.
func (s *Server) Serve() error {
	err := s.httpServer.Serve(s.listener)
	if errors.Is(err, http.ErrServerClosed) {
		return nil
	}
	return err
}

// Close gracefully shuts down the control HTTP server.
func (s *Server) Close(ctx context.Context) error {
	return s.httpServer.Shutdown(ctx)
}

func (s *Server) registerRoutes(mux *http.ServeMux) {
	sub, _ := fs.Sub(staticFS, "static")
	fileServer := http.FileServer(http.FS(sub))

	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/" {
			if tok := r.URL.Query().Get("token"); tok != "" {
				if s.validToken(tok) {
					http.SetCookie(w, &http.Cookie{
						Name:     cookieName,
						Value:    s.token,
						Path:     "/",
						HttpOnly: true,
						SameSite: http.SameSiteStrictMode,
					})
					target := "/"
					if next := sanitizeNextPath(r.URL.Query().Get("next")); next != "" {
						target = "/?next=" + url.QueryEscape(next)
					}
					http.Redirect(w, r, target, http.StatusSeeOther)
					return
				}
				http.Error(w, "Invalid authentication token", http.StatusUnauthorized)
				return
			}
		}
		fileServer.ServeHTTP(w, r)
	})

	// Authenticated API endpoints.
	mux.Handle("/api/status", s.requireAuth(http.HandlerFunc(s.handleStatus)))
	mux.Handle("/api/events", s.requireAuth(http.HandlerFunc(s.handleEvents)))
	mux.Handle("/api/config", s.requireAuth(http.HandlerFunc(s.handleConfig)))
	mux.Handle("/api/onboard", s.requireAuth(http.HandlerFunc(s.handleOnboard)))
	mux.Handle("/api/server/start", s.requireAuth(http.HandlerFunc(s.handleServerStart)))
	mux.Handle("/api/server/stop", s.requireAuth(http.HandlerFunc(s.handleServerStop)))
	mux.Handle("/api/server/restart", s.requireAuth(http.HandlerFunc(s.handleServerRestart)))
	mux.Handle("/api/dialog/folder", s.requireAuth(http.HandlerFunc(s.handlePickFolder)))
	mux.Handle("/api/lan", s.requireAuth(http.HandlerFunc(s.handleLAN)))
	mux.Handle("/api/qr", s.requireAuth(http.HandlerFunc(s.handleQR)))
	mux.Handle("/api/relay/register", s.requireAuth(http.HandlerFunc(s.handleRelayRegister)))
	mux.Handle("/api/relay/toggle", s.requireAuth(http.HandlerFunc(s.handleRelayToggle)))
	mux.Handle("/api/relay/reconnect", s.requireAuth(http.HandlerFunc(s.handleRelayReconnect)))
	mux.Handle("/api/relay/rotate-key", s.requireAuth(http.HandlerFunc(s.handleRelayRotateKey)))
	mux.Handle("/api/backup", s.requireAuth(http.HandlerFunc(s.handleBackup)))
	mux.Handle("/api/backups", s.requireAuth(http.HandlerFunc(s.handleBackupsList)))
	mux.Handle("/api/backups/", s.requireAuth(http.HandlerFunc(s.handleSavedBackup)))
	mux.Handle("/api/restore", s.requireAuth(http.HandlerFunc(s.handleRestore)))
	mux.Handle("/api/updates/check", s.requireAuth(http.HandlerFunc(s.handleUpdatesCheck)))
	mux.Handle("/api/updates/install", s.requireAuth(http.HandlerFunc(s.handleUpdatesInstall)))
	mux.Handle("/api/logs", s.requireAuth(http.HandlerFunc(s.handleLogs)))
	mux.Handle("/api/diagnostics", s.requireAuth(http.HandlerFunc(s.handleDiagnostics)))
	mux.Handle("/api/open/app", s.requireAuth(http.HandlerFunc(s.handleOpenApp)))
	mux.Handle("/api/open/logs", s.requireAuth(http.HandlerFunc(s.handleOpenLogs)))
	mux.Handle("/api/open/data", s.requireAuth(http.HandlerFunc(s.handleOpenData)))
	mux.Handle("/api/adapters", s.requireAuth(http.HandlerFunc(s.handleAdapters)))
	mux.Handle("/api/adapters/instances/", s.requireAuth(http.HandlerFunc(s.handleAdapterInstance)))
}

func (s *Server) securityMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !s.validHost(r.Host) {
			http.Error(w, "Forbidden host", http.StatusForbidden)
			return
		}
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Frame-Options", "DENY")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Content-Security-Policy", "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'")
		next.ServeHTTP(w, r)
	})
}

func (s *Server) requireAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !s.isAuthenticated(r) {
			writeJSONError(w, http.StatusUnauthorized, "unauthorized", "Missing or invalid control token")
			return
		}
		if isStateChanging(r.Method) {
			if !s.validCSRF(r) {
				writeJSONError(w, http.StatusForbidden, "csrf_rejected", "Cross-origin state-changing request rejected")
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

func (s *Server) validToken(candidate string) bool {
	if len(candidate) != len(s.token) {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(candidate), []byte(s.token)) == 1
}

func (s *Server) hasValidHeaderToken(r *http.Request) bool {
	hdr := r.Header.Get("X-Tray-Token")
	return hdr != "" && s.validToken(hdr)
}

func (s *Server) isAuthenticated(r *http.Request) bool {
	if s.hasValidHeaderToken(r) {
		return true
	}
	if c, err := r.Cookie(cookieName); err == nil && s.validToken(c.Value) {
		return true
	}
	return false
}

func (s *Server) validHost(host string) bool {
	if host == "" {
		return false
	}
	h, p, err := net.SplitHostPort(host)
	if err != nil {
		h = host
		p = ""
	}
	if h != "127.0.0.1" && h != "localhost" {
		return false
	}
	if p != "" && p != strconv.Itoa(s.port) {
		return false
	}
	return true
}

func (s *Server) validCSRF(r *http.Request) bool {
	// Server-to-server calls authenticated via the secret X-Tray-Token header
	// (e.g. proxied from Squirmy's Admin UI) are immune to cookie-based CSRF.
	if s.hasValidHeaderToken(r) {
		return true
	}
	if sfs := strings.ToLower(strings.TrimSpace(r.Header.Get("Sec-Fetch-Site"))); sfs != "" {
		if sfs != "same-origin" && sfs != "none" {
			return false
		}
	}
	if origin := strings.TrimSpace(r.Header.Get("Origin")); origin != "" {
		u, err := url.Parse(origin)
		if err != nil || u.Scheme != "http" || !s.validHost(u.Host) {
			return false
		}
	}
	return true
}

func (s *Server) scheduleRestart() {
	go func() {
		time.Sleep(150 * time.Millisecond)
		if err := s.sup.Restart(context.Background()); err != nil {
			s.sup.Logs().Append("tray", fmt.Sprintf("restart error: %v", err))
		}
	}()
}

func isStateChanging(method string) bool {
	switch method {
	case http.MethodGet, http.MethodHead, http.MethodOptions:
		return false
	default:
		return true
	}
}

func (s *Server) handleStatus(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeMethodNotAllowed(w)
		return
	}
	if r.URL.Query().Get("refresh") == "1" {
		writeJSON(w, http.StatusOK, s.sup.SnapshotWithDisk())
		return
	}
	writeJSON(w, http.StatusOK, s.sup.Snapshot())
}

func (s *Server) handleEvents(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeMethodNotAllowed(w)
		return
	}
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeJSONError(w, http.StatusInternalServerError, "sse_unsupported", "Streaming unsupported")
		return
	}

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")

	statusCh := s.sup.Subscribe()
	defer s.sup.Unsubscribe(statusCh)

	logCh := s.sup.Logs().Subscribe()
	defer s.sup.Logs().Unsubscribe(logCh)

	// Immediately emit current snapshot.
	writeSSE(w, "status", s.sup.Snapshot())
	flusher.Flush()

	keepalive := time.NewTicker(15 * time.Second)
	defer keepalive.Stop()

	for {
		select {
		case <-r.Context().Done():
			return
		case snap, ok := <-statusCh:
			if !ok {
				return
			}
			writeSSE(w, "status", snap)
			flusher.Flush()
		case entry, ok := <-logCh:
			if !ok {
				return
			}
			writeSSE(w, "log", entry)
			flusher.Flush()
		case <-keepalive.C:
			_, _ = fmt.Fprint(w, ": keepalive\n\n")
			flusher.Flush()
		}
	}
}

func (s *Server) handleConfig(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		writeJSON(w, http.StatusOK, s.sup.Config())
	case http.MethodPut, http.MethodPatch, http.MethodPost:
		next := s.sup.Config()
		if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&next); err != nil {
			writeJSONError(w, http.StatusBadRequest, "invalid_json", err.Error())
			return
		}
		needsRestart, err := s.sup.ApplyConfig(r.Context(), next)
		if err != nil {
			writeJSONError(w, http.StatusInternalServerError, "config_save_failed", err.Error())
			return
		}
		writeJSON(w, http.StatusOK, s.sup.Config())
		if needsRestart {
			s.scheduleRestart()
		}
	default:
		writeMethodNotAllowed(w)
	}
}

func (s *Server) handleOnboard(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeMethodNotAllowed(w)
		return
	}
	var req struct {
		MusicFolders []config.MusicFolder `json:"musicFolders"`
		BindLAN      bool                 `json:"bindLan"`
		LANDiscovery bool                 `json:"lanDiscovery"`
		StartAtLogin bool                 `json:"startAtLogin"`
		RelayEnabled bool                 `json:"relayEnabled"`
		RelayURL     string               `json:"relayUrl"`
		RelaySlug    string               `json:"relaySlug"`
		RelayToken   string               `json:"relayToken"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&req); err != nil {
		writeJSONError(w, http.StatusBadRequest, "invalid_json", err.Error())
		return
	}

	cfg := s.sup.Config()
	cfg.Onboarded = true
	cfg.MusicFolders = req.MusicFolders
	cfg.BindLAN = req.BindLAN
	cfg.LANDiscovery = req.LANDiscovery
	cfg.StartAtLogin = req.StartAtLogin
	if req.RelayURL != "" {
		cfg.Relay.URL = req.RelayURL
	}

	if err := s.sup.UpdateConfig(r.Context(), cfg, false); err != nil {
		writeJSONError(w, http.StatusInternalServerError, "onboard_save_failed", err.Error())
		return
	}

	if req.RelayEnabled {
		if _, _, err := s.sup.RegisterRelay(r.Context(), req.RelayURL, req.RelaySlug, req.RelayToken); err != nil {
			writeRelayRegisterError(w, err)
			return
		}
	}

	// Start Squirmy asynchronously so the UI can stream live boot progress over SSE.
	go func() {
		_ = s.sup.Start(context.Background())
	}()

	writeJSON(w, http.StatusAccepted, map[string]any{
		"ok":     true,
		"status": s.sup.Snapshot(),
	})
}

func (s *Server) handleServerStart(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeMethodNotAllowed(w)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	go func() {
		_ = s.sup.Start(context.Background())
	}()
}

func (s *Server) handleServerStop(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeMethodNotAllowed(w)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	go func() {
		time.Sleep(150 * time.Millisecond)
		if err := s.sup.Stop(context.Background()); err != nil {
			s.sup.Logs().Append("tray", fmt.Sprintf("stop error: %v", err))
		}
	}()
}

func (s *Server) handleServerRestart(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeMethodNotAllowed(w)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	s.scheduleRestart()
}

func (s *Server) handlePickFolder(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeMethodNotAllowed(w)
		return
	}
	var req struct {
		Title string `json:"title"`
	}
	_ = json.NewDecoder(io.LimitReader(r.Body, 64*1024)).Decode(&req)

	chosen, err := s.PickFolder(r.Context(), req.Title)
	if err != nil {
		if errors.Is(err, dialog.ErrCancelled) {
			writeJSON(w, http.StatusOK, map[string]any{"cancelled": true, "path": ""})
			return
		}
		writeJSONError(w, http.StatusBadRequest, "picker_unavailable", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"cancelled": false, "path": chosen})
}

func (s *Server) handleLAN(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeMethodNotAllowed(w)
		return
	}
	snap := s.sup.Snapshot()
	writeJSON(w, http.StatusOK, map[string]any{
		"addresses":    snap.LANAddresses,
		"localUrl":     snap.LocalURL,
		"lanUrl":       snap.LANURL,
		"publicUrl":    snap.PublicURL,
		"bindLan":      snap.BindLAN,
		"lanDiscovery": snap.LANDiscovery,
	})
}

func (s *Server) handleQR(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeMethodNotAllowed(w)
		return
	}
	target := strings.TrimSpace(r.URL.Query().Get("url"))
	if target == "" {
		writeJSONError(w, http.StatusBadRequest, "missing_url", "Query parameter 'url' is required")
		return
	}
	format := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("format")))
	if format == "png" {
		pngBytes, err := lan.QRCodePNG(target, 256)
		if err != nil {
			writeJSONError(w, http.StatusInternalServerError, "qr_failed", err.Error())
			return
		}
		w.Header().Set("Content-Type", "image/png")
		w.Header().Set("Cache-Control", "no-store")
		_, _ = w.Write(pngBytes)
		return
	}

	svg, err := lan.QRCodeSVG(target)
	if err != nil {
		writeJSONError(w, http.StatusInternalServerError, "qr_failed", err.Error())
		return
	}
	w.Header().Set("Content-Type", "image/svg+xml; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	_, _ = io.WriteString(w, svg)
}

func (s *Server) handleRelayRegister(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeMethodNotAllowed(w)
		return
	}
	var req struct {
		RelayURL string `json:"relayUrl"`
		Slug     string `json:"slug"`
		Token    string `json:"token"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 64*1024)).Decode(&req); err != nil {
		writeJSONError(w, http.StatusBadRequest, "invalid_json", err.Error())
		return
	}
	if strings.TrimSpace(req.RelayURL) == "" {
		writeJSONError(w, http.StatusBadRequest, "relay_url_required", "Enter the address of a relay server you run or trust")
		return
	}
	resp, needsRestart, err := s.sup.RegisterRelay(r.Context(), req.RelayURL, req.Slug, req.Token)
	if err != nil {
		writeRelayRegisterError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"registration": resp,
		"status":       s.sup.Snapshot(),
		"restarting":   needsRestart,
	})
	if needsRestart {
		s.scheduleRestart()
	}
}

func writeRelayRegisterError(w http.ResponseWriter, err error) {
	status := http.StatusBadGateway
	var relayErr *relay.APIError
	if errors.As(err, &relayErr) &&
		(relayErr.StatusCode == http.StatusUnauthorized || relayErr.StatusCode == http.StatusForbidden) {
		// The desktop proxy reserves 401 and 403 for supervisor authentication.
		status = http.StatusBadRequest
	}
	writeJSONError(w, status, "relay_register_failed", err.Error())
}

func (s *Server) handleRelayToggle(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeMethodNotAllowed(w)
		return
	}
	var req struct {
		Enabled bool `json:"enabled"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 64*1024)).Decode(&req); err != nil {
		writeJSONError(w, http.StatusBadRequest, "invalid_json", err.Error())
		return
	}
	needsRestart, err := s.sup.ToggleRelay(r.Context(), req.Enabled)
	if err != nil {
		writeJSONError(w, http.StatusBadRequest, "relay_toggle_failed", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, s.sup.Snapshot())
	if needsRestart {
		s.scheduleRestart()
	}
}

func (s *Server) handleRelayReconnect(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeMethodNotAllowed(w)
		return
	}
	s.sup.ReconnectRelay()
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleRelayRotateKey(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeMethodNotAllowed(w)
		return
	}
	fp, err := s.sup.RotateRelayIdentity(r.Context())
	if err != nil {
		writeJSONError(w, http.StatusInternalServerError, "relay_rotate_failed", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"fingerprint": fp,
		"status":      s.sup.Snapshot(),
	})
}

func (s *Server) handleBackup(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeMethodNotAllowed(w)
		return
	}
	opts := s.sup.BackupOptions()
	if r.URL.Query().Get("download") == "1" {
		var buf bytes.Buffer
		if _, err := backup.WriteArchive(r.Context(), &buf, opts); err != nil {
			writeJSONError(w, http.StatusInternalServerError, "backup_failed", err.Error())
			return
		}
		filename := fmt.Sprintf("squirmy-backup-%s.tar.gz", time.Now().UTC().Format("20060102-150405"))
		w.Header().Set("Content-Type", "application/gzip")
		w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`, filename))
		_, _ = w.Write(buf.Bytes())
		return
	}

	entry, meta, err := backup.Create(r.Context(), opts)
	if err != nil {
		writeJSONError(w, http.StatusInternalServerError, "backup_failed", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"entry":       entry,
		"metadata":    meta,
		"downloadUrl": "/api/backups/" + url.PathEscape(entry.Name),
	})
}

func (s *Server) handleBackupsList(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeMethodNotAllowed(w)
		return
	}
	entries, err := backup.List(s.sup.Paths().BackupsDir)
	if err != nil {
		writeJSONError(w, http.StatusInternalServerError, "backups_list_failed", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": entries})
}

func (s *Server) handleSavedBackup(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodDelete {
		writeMethodNotAllowed(w)
		return
	}
	name := strings.TrimPrefix(r.URL.Path, "/api/backups/")
	dir := s.sup.Paths().BackupsDir
	if r.Method == http.MethodDelete {
		if err := backup.Delete(dir, name); err != nil {
			writeSavedBackupError(w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
		return
	}

	f, err := backup.Open(dir, name)
	if err != nil {
		writeSavedBackupError(w, err)
		return
	}
	defer f.Close()

	w.Header().Set("Content-Type", "application/gzip")
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`, name))
	_, _ = io.Copy(w, f)
}

func writeSavedBackupError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, backup.ErrInvalidArchiveName):
		writeJSONError(w, http.StatusBadRequest, "invalid_backup_name", "Invalid backup filename")
	case errors.Is(err, os.ErrNotExist):
		writeJSONError(w, http.StatusNotFound, "not_found", "Backup not found")
	default:
		writeJSONError(w, http.StatusInternalServerError, "backup_access_failed", err.Error())
	}
}

func (s *Server) handleRestore(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeMethodNotAllowed(w)
		return
	}
	if err := s.sup.BeginRestore(); err != nil {
		writeJSONError(w, http.StatusConflict, "restore_in_progress", err.Error())
		return
	}
	started := false
	defer func() {
		if !started {
			s.sup.EndRestore()
		}
	}()

	var src io.Reader
	ct := r.Header.Get("Content-Type")
	if strings.HasPrefix(ct, "multipart/form-data") {
		if err := r.ParseMultipartForm(64 << 20); err != nil {
			writeJSONError(w, http.StatusBadRequest, "invalid_multipart", err.Error())
			return
		}
		file, _, err := r.FormFile("file")
		if err != nil {
			writeJSONError(w, http.StatusBadRequest, "missing_file", "Form field 'file' is required")
			return
		}
		defer file.Close()
		src = file
	} else {
		src = r.Body
	}

	stageDir, meta, err := backup.StageRestore(src)
	if err != nil {
		writeJSONError(w, http.StatusBadRequest, "restore_failed", err.Error())
		return
	}
	started = true
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":       true,
		"metadata": meta,
		"status":   s.sup.Snapshot(),
	})
	go func() {
		time.Sleep(150 * time.Millisecond)
		s.sup.Logs().Append("tray", "starting backup restore")
		if err := s.sup.RunRestore(context.Background(), stageDir); err != nil {
			s.sup.Logs().Append("tray", fmt.Sprintf("backup restore failed: %v", err))
		} else {
			s.sup.Logs().Append("tray", "backup restore completed successfully")
		}
	}()
}

func (s *Server) handleUpdatesCheck(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost && r.Method != http.MethodGet {
		writeMethodNotAllowed(w)
		return
	}
	res, err := s.sup.CheckUpdates(r.Context())
	if err != nil {
		writeJSONError(w, http.StatusBadGateway, "update_check_failed", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleUpdatesInstall(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeMethodNotAllowed(w)
		return
	}
	checked, err := s.sup.PrepareUpdateInstall(r.Context())
	if err != nil {
		writeJSONError(w, http.StatusBadGateway, "update_install_failed", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"version": checked.LatestVersion,
		"status":  s.sup.Snapshot(),
	})
	go func() {
		time.Sleep(150 * time.Millisecond)
		if err := s.sup.InstallUpdate(context.Background()); err != nil {
			s.sup.Logs().Append("tray", fmt.Sprintf("update install failed: %v", err))
		}
	}()
}

func (s *Server) handleLogs(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeMethodNotAllowed(w)
		return
	}
	source := r.URL.Query().Get("source")
	limit := 500
	if raw := r.URL.Query().Get("limit"); raw != "" {
		if v, err := strconv.Atoi(raw); err == nil && v > 0 && v <= 5000 {
			limit = v
		}
	}
	// The Admin → Logs page is reachable by any admin, including through the relay,
	// so lines leave the machine with the same redaction as a diagnostics bundle.
	items := s.sup.Logs().List(source, limit)
	for i := range items {
		items[i].Message = supervisor.Redact(items[i].Message)
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (s *Server) handleDiagnostics(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeMethodNotAllowed(w)
		return
	}
	s.sup.Logs().Flush()
	cfg := s.sup.Config()
	if cfg.DatabaseURL != "" {
		cfg.DatabaseURL = supervisor.Redact(cfg.DatabaseURL)
	}
	// Adapter instances without their secrets.
	type adapterStatus struct {
		InstanceID string         `json:"instanceId"`
		AdapterID  string         `json:"adapterId"`
		State      adapters.State `json:"state"`
		BaseURL    string         `json:"baseUrl"`
		Error      string         `json:"error"`
	}
	adapterStatuses := []adapterStatus{}
	for _, inst := range s.sup.Adapters().List() {
		adapterStatuses = append(adapterStatuses, adapterStatus{inst.InstanceID, inst.AdapterID, inst.State, inst.BaseURL, inst.Error})
	}
	diagInfo := map[string]any{
		"adapters":    adapterStatuses,
		"generatedAt": time.Now().UTC(),
		"os":          goruntime.GOOS,
		"arch":        goruntime.GOARCH,
		"goVersion":   goruntime.Version(),
		"status":      s.sup.Snapshot(),
		"config":      cfg,
	}
	infoBytes, _ := json.MarshalIndent(diagInfo, "", "  ")

	var logBuf bytes.Buffer
	for _, entry := range s.sup.Logs().List("all", 2000) {
		fmt.Fprintf(&logBuf, "%s [%s] %s\n",
			entry.Timestamp.Format(time.RFC3339),
			entry.Source,
			supervisor.Redact(entry.Message),
		)
	}

	var out bytes.Buffer
	gz := gzip.NewWriter(&out)
	tw := tar.NewWriter(gz)
	now := time.Now().UTC()

	writeTarEntry := func(name string, data []byte) error {
		if err := tw.WriteHeader(&tar.Header{
			Name:    name,
			Mode:    0o600,
			Size:    int64(len(data)),
			ModTime: now,
		}); err != nil {
			return err
		}
		_, err := tw.Write(data)
		return err
	}
	_ = writeTarEntry("diagnostics.json", infoBytes)
	_ = writeTarEntry("logs.txt", logBuf.Bytes())
	_ = tw.Close()
	_ = gz.Close()

	filename := fmt.Sprintf("squirmy-diagnostics-%s.tar.gz", now.Format("20060102-150405"))
	w.Header().Set("Content-Type", "application/gzip")
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`, filename))
	_, _ = w.Write(out.Bytes())
}

func (s *Server) handleOpenApp(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeMethodNotAllowed(w)
		return
	}
	snap := s.sup.Snapshot()
	if err := s.OpenURL(snap.LocalURL); err != nil {
		writeJSONError(w, http.StatusInternalServerError, "open_failed", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "url": snap.LocalURL})
}

func (s *Server) handleOpenLogs(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeMethodNotAllowed(w)
		return
	}
	s.sup.Logs().Flush()
	if err := s.OpenFolder(s.sup.Paths().LogsDir); err != nil {
		writeJSONError(w, http.StatusInternalServerError, "open_failed", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleOpenData(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeMethodNotAllowed(w)
		return
	}
	if err := s.OpenFolder(s.sup.Paths().DataDir); err != nil {
		writeJSONError(w, http.StatusInternalServerError, "open_failed", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func writeSSE(w io.Writer, event string, payload any) {
	data, err := json.Marshal(payload)
	if err != nil {
		return
	}
	_, _ = fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event, data)
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func writeJSONError(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, map[string]any{
		"error": map[string]string{
			"code":    code,
			"message": message,
		},
	})
}

func writeMethodNotAllowed(w http.ResponseWriter) {
	writeJSONError(w, http.StatusMethodNotAllowed, "method_not_allowed", "Method not allowed")
}
