package server

import (
	"encoding/json"
	"fmt"
	"html"
	"net/http"
	"strings"
)

type apiErrorBody struct {
	Error apiErrorDetail `json:"error"`
}

type apiErrorDetail struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func wantsJSON(r *http.Request) bool {
	p := r.URL.Path
	if strings.HasPrefix(p, "/api/") || p == "/api" || strings.HasPrefix(p, "/rest/") || p == "/rest" || strings.HasPrefix(p, "/v1/") {
		return true
	}
	accept := strings.ToLower(r.Header.Get("Accept"))
	if strings.Contains(accept, "application/json") && !strings.Contains(accept, "text/html") {
		return true
	}
	return false
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func writeAPIError(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, apiErrorBody{
		Error: apiErrorDetail{
			Code:    code,
			Message: message,
		},
	})
}

func writeProxyError(w http.ResponseWriter, r *http.Request, status int, code, title, message string) {
	if wantsJSON(r) {
		writeAPIError(w, status, code, message)
		return
	}

	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)

	page := fmt.Sprintf(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>%s — Squirmy</title>
<style>
  :root { color-scheme: light dark; }
  body {
    margin: 0; min-height: 100vh; display: grid; place-items: center;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    background: #0d0f12; color: #f3f4f6; padding: 24px;
  }
  @media (prefers-color-scheme: light) {
    body { background: #f8fafc; color: #0f172a; }
    .card { background: #ffffff; border-color: #e2e8f0; }
    .muted { color: #475569; }
  }
  .card {
    max-width: 440px; width: 100%%; padding: 32px; border-radius: 16px;
    background: #161a20; border: 1px solid #262c36;
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.2);
  }
  .badge {
    display: inline-block; font-size: 12px; font-weight: 600; letter-spacing: 0.04em;
    text-transform: uppercase; padding: 4px 10px; border-radius: 999px;
    background: rgba(124, 92, 255, 0.16); color: #a78bfa; margin-bottom: 16px;
  }
  h1 { margin: 0 0 10px; font-size: 22px; line-height: 1.25; }
  p { margin: 0 0 18px; line-height: 1.55; }
  .muted { color: #9ca3af; font-size: 14px; }
</style>
</head>
<body>
  <main class="card">
    <div class="badge">Squirmy Relay · %d</div>
    <h1>%s</h1>
    <p>%s</p>
    <p class="muted">If you run this server, make sure Squirmy is running and connected to the relay, then refresh this page.</p>
  </main>
</body>
</html>
`, html.EscapeString(title), status, html.EscapeString(title), html.EscapeString(message))

	_, _ = w.Write([]byte(page))
}
