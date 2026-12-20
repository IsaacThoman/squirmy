package webui

import (
	"io"
	"net/http"
	"strings"
	"testing"
)

func TestBootPageScriptCopyAndRecoveryRefresh(t *testing.T) {
	srv, _ := newTestServer(t)

	resp, err := http.Get(srv.BaseURL() + "/app.js")
	if err != nil {
		t.Fatalf("GET /app.js: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("GET /app.js status = %d, want %d", resp.StatusCode, http.StatusOK)
	}
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("read /app.js: %v", err)
	}
	src := string(body)
	if !strings.Contains(src, "Starting database…") {
		t.Errorf("/app.js missing friendly booting badge copy %q", "Starting database…")
	}
	if strings.Contains(src, "Starting embedded PostgreSQL") {
		t.Errorf("/app.js still contains old copy %q", "Starting embedded PostgreSQL")
	}
	if !strings.Contains(src, "Initializing local database…") {
		t.Errorf("/app.js missing booting subtitle %q", "Initializing local database…")
	}
	for _, snippet := range []string{"function mergeLogs", "function appendLog", "logsFetchSeq++"} {
		if !strings.Contains(src, snippet) {
			t.Errorf("/app.js missing recovery log merge/invalidation logic %q", snippet)
		}
	}
}
