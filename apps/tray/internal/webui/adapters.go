package webui

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"

	"github.com/IsaacThoman/squirmy/apps/tray/internal/adapters"
)

// The adapter routes manage child processes of their own. None of them stops or
// restarts Node, so they answer when the work is done instead of scheduling it.

func (s *Server) handleAdapters(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeMethodNotAllowed(w)
		return
	}
	mgr := s.sup.Adapters()
	writeJSON(w, http.StatusOK, map[string]any{
		"catalog":   mgr.Catalog(),
		"instances": mgr.List(),
	})
}

// handleAdapterInstance serves PUT and DELETE /api/adapters/instances/{id} and
// POST /api/adapters/instances/{id}/restart.
func (s *Server) handleAdapterInstance(w http.ResponseWriter, r *http.Request) {
	id, action, _ := strings.Cut(strings.TrimPrefix(r.URL.Path, "/api/adapters/instances/"), "/")
	mgr := s.sup.Adapters()

	switch {
	case action == "restart":
		if r.Method != http.MethodPost {
			writeMethodNotAllowed(w)
			return
		}
		inst, err := mgr.Restart(r.Context(), id)
		if err != nil {
			writeAdapterError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, inst)

	case action != "":
		writeJSONError(w, http.StatusNotFound, "not_found", "Not found")

	case r.Method == http.MethodPut:
		var req struct {
			AdapterID string `json:"adapterId"`
		}
		if err := json.NewDecoder(io.LimitReader(r.Body, 64*1024)).Decode(&req); err != nil {
			writeJSONError(w, http.StatusBadRequest, "invalid_json", err.Error())
			return
		}
		inst, err := mgr.Ensure(r.Context(), id, req.AdapterID)
		if err != nil {
			writeAdapterError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, inst)

	case r.Method == http.MethodDelete:
		if err := mgr.Delete(id); err != nil {
			writeAdapterError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})

	default:
		writeMethodNotAllowed(w)
	}
}

func writeAdapterError(w http.ResponseWriter, err error) {
	var startErr *adapters.StartError
	switch {
	case errors.Is(err, adapters.ErrAdapterNotFound):
		writeJSONError(w, http.StatusNotFound, "adapter_not_found", err.Error())
	case errors.Is(err, adapters.ErrInstanceNotFound):
		writeJSONError(w, http.StatusNotFound, "instance_not_found", err.Error())
	case errors.Is(err, adapters.ErrAdapterMismatch):
		writeJSONError(w, http.StatusConflict, "adapter_mismatch", err.Error())
	case errors.Is(err, adapters.ErrInvalidInstanceID):
		writeJSONError(w, http.StatusBadRequest, "invalid_instance_id", err.Error())
	case errors.As(err, &startErr):
		writeJSONError(w, http.StatusBadGateway, "adapter_start_failed", startErr.Reason)
	case errors.Is(err, adapters.ErrClosed):
		writeJSONError(w, http.StatusServiceUnavailable, "shutting_down", err.Error())
	default:
		writeJSONError(w, http.StatusInternalServerError, "adapter_failed", err.Error())
	}
}
