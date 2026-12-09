package supervisor

import (
	"context"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
)

const (
	defaultRingCapacity = 2000
	maxLogFileSize      = 10 * 1024 * 1024 // 10 MiB
)

// LogEntry represents a single structured log line emitted by any managed component.
type LogEntry struct {
	Seq       uint64    `json:"seq"`
	Timestamp time.Time `json:"timestamp"`
	Source    string    `json:"source"`
	Message   string    `json:"message"`
}

// LogStore maintains a rolling in-memory ring buffer, a rotating log file, and live subscribers.
type LogStore struct {
	mu       sync.Mutex
	entries  []LogEntry
	capacity int
	nextSeq  uint64
	logsDir  string
	file     *os.File
	fileSize int64
	subs     map[chan LogEntry]struct{}
}

// NewLogStore creates a rolling LogStore backed by logsDir (if non-empty).
func NewLogStore(logsDir string, capacity int) *LogStore {
	if capacity <= 0 {
		capacity = defaultRingCapacity
	}
	ls := &LogStore{
		entries:  make([]LogEntry, 0, capacity),
		capacity: capacity,
		logsDir:  logsDir,
		subs:     make(map[chan LogEntry]struct{}),
	}
	if logsDir != "" {
		_ = os.MkdirAll(logsDir, 0o700)
		ls.openLogFileLocked()
	}
	return ls
}

// Append records a log message under source ("tray", "server", "postgres", "relay").
func (l *LogStore) Append(source, message string) {
	msg := strings.TrimRight(message, "\r\n")
	if msg == "" {
		return
	}
	l.mu.Lock()
	l.nextSeq++
	entry := LogEntry{
		Seq:       l.nextSeq,
		Timestamp: time.Now().UTC(),
		Source:    source,
		Message:   msg,
	}
	if len(l.entries) >= l.capacity {
		copy(l.entries, l.entries[1:])
		l.entries[len(l.entries)-1] = entry
	} else {
		l.entries = append(l.entries, entry)
	}
	l.writeFileLocked(entry)

	for ch := range l.subs {
		select {
		case ch <- entry:
		default:
			// Drop if a slow SSE subscriber falls behind so logging never blocks.
		}
	}
	l.mu.Unlock()
}

// List returns recent log entries, optionally filtered by source ("all" or "" returns all).
func (l *LogStore) List(source string, limit int) []LogEntry {
	l.mu.Lock()
	defer l.mu.Unlock()

	filter := strings.TrimSpace(strings.ToLower(source))
	if filter == "all" {
		filter = ""
	}
	out := make([]LogEntry, 0, len(l.entries))
	for _, e := range l.entries {
		if filter != "" && e.Source != filter {
			continue
		}
		out = append(out, e)
	}
	if limit > 0 && len(out) > limit {
		out = out[len(out)-limit:]
	}
	return out
}

// Subscribe registers a channel for live log entries.
func (l *LogStore) Subscribe() chan LogEntry {
	ch := make(chan LogEntry, 128)
	l.mu.Lock()
	l.subs[ch] = struct{}{}
	l.mu.Unlock()
	return ch
}

// Unsubscribe removes a live log subscriber channel.
func (l *LogStore) Unsubscribe(ch chan LogEntry) {
	l.mu.Lock()
	if _, ok := l.subs[ch]; ok {
		delete(l.subs, ch)
		close(ch)
	}
	l.mu.Unlock()
}

// Close closes the underlying log file.
func (l *LogStore) Close() {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.file != nil {
		_ = l.file.Close()
		l.file = nil
	}
}

// SlogLogger returns an *slog.Logger that routes entries to this LogStore under source.
func (l *LogStore) SlogLogger(source string) *slog.Logger {
	return slog.New(&logStoreHandler{store: l, source: source})
}

func (l *LogStore) openLogFileLocked() {
	if l.logsDir == "" {
		return
	}
	p := filepath.Join(l.logsDir, "squirmy-tray.log")
	f, err := os.OpenFile(p, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return
	}
	if st, err := f.Stat(); err == nil {
		l.fileSize = st.Size()
	}
	l.file = f
}

func (l *LogStore) writeFileLocked(e LogEntry) {
	if l.file == nil {
		return
	}
	line := fmt.Sprintf("%s [%s] %s\n", e.Timestamp.Format(time.RFC3339), e.Source, e.Message)
	n, err := l.file.WriteString(line)
	if err != nil {
		return
	}
	l.fileSize += int64(n)
	if l.fileSize >= maxLogFileSize {
		_ = l.file.Close()
		l.file = nil
		cur := filepath.Join(l.logsDir, "squirmy-tray.log")
		prev := filepath.Join(l.logsDir, "squirmy-tray.log.1")
		_ = os.Remove(prev)
		_ = os.Rename(cur, prev)
		l.fileSize = 0
		l.openLogFileLocked()
	}
}

type logStoreHandler struct {
	store  *LogStore
	source string
	attrs  []slog.Attr
}

func (h *logStoreHandler) Enabled(_ context.Context, _ slog.Level) bool { return true }

func (h *logStoreHandler) Handle(_ context.Context, r slog.Record) error {
	var b strings.Builder
	b.WriteString(r.Level.String())
	b.WriteString(": ")
	b.WriteString(r.Message)
	for _, a := range h.attrs {
		fmt.Fprintf(&b, " %s=%v", a.Key, a.Value.Any())
	}
	r.Attrs(func(a slog.Attr) bool {
		fmt.Fprintf(&b, " %s=%v", a.Key, a.Value.Any())
		return true
	})
	h.store.Append(h.source, b.String())
	return nil
}

func (h *logStoreHandler) WithAttrs(attrs []slog.Attr) slog.Handler {
	merged := make([]slog.Attr, 0, len(h.attrs)+len(attrs))
	merged = append(merged, h.attrs...)
	merged = append(merged, attrs...)
	return &logStoreHandler{store: h.store, source: h.source, attrs: merged}
}

func (h *logStoreHandler) WithGroup(_ string) slog.Handler { return h }

var redactPatterns = []*regexp.Regexp{
	regexp.MustCompile(`(?i)(postgres(?:ql)?://[^:/\s]+:)([^@\s]+)(@)`),
	regexp.MustCompile(`(?i)(bearer\s+)[a-z0-9._\-+/=]+`),
	regexp.MustCompile(`(?i)((?:token|secret|password|pgpassword|api_?key|authorization)[=:]\s*["']?)([^\s"',&;]+)`),
}

// Redact removes sensitive credentials and tokens from text before exporting diagnostics.
func Redact(text string) string {
	out := redactPatterns[0].ReplaceAllString(text, "${1}[REDACTED]${3}")
	out = redactPatterns[1].ReplaceAllString(out, "${1}[REDACTED]")
	out = redactPatterns[2].ReplaceAllString(out, "${1}[REDACTED]")
	return out
}
