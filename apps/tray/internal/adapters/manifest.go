// Package adapters finds the acquisition adapters that ship in the runtime and runs
// the ones an admin has set up, each as its own child process on loopback.
package adapters

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
)

// ManifestFile is the file that marks an adapter folder as one the tray can run.
const ManifestFile = "adapter.json"

var adapterIDPattern = regexp.MustCompile(`^[a-z][a-z0-9-]{0,39}$`)

// Manifest is one adapter found on disk.
type Manifest struct {
	ID string
	// Dir is the adapter's folder and EntryPath the script Node runs, inside it.
	Dir       string
	EntryPath string
	// Raw is adapter.json as written. The catalog serves it unchanged so the server
	// reads the same settings list the adapter does.
	Raw json.RawMessage
}

// Discover reads every <dir>/*/adapter.json. A manifest that cannot be used is left
// out and described in the returned problems; it never fails the others.
func Discover(dir string) ([]Manifest, []string) {
	if dir == "" {
		return nil, nil
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, nil
		}
		return nil, []string{fmt.Sprintf("read %s: %v", dir, err)}
	}

	var found []Manifest
	var problems []string
	seen := map[string]string{}
	for _, entry := range entries {
		folder := filepath.Join(dir, entry.Name())
		// Stat rather than the entry's own type: in a checkout or an unpacked
		// bundle an adapter folder may be a link.
		if st, err := os.Stat(folder); err != nil || !st.IsDir() {
			continue
		}
		path := filepath.Join(folder, ManifestFile)
		data, err := os.ReadFile(path)
		if err != nil {
			if !errors.Is(err, os.ErrNotExist) {
				problems = append(problems, fmt.Sprintf("%s: %v", path, err))
			}
			continue
		}
		m, err := parseManifest(folder, data)
		if err != nil {
			problems = append(problems, fmt.Sprintf("%s: %v", path, err))
			continue
		}
		if other, dup := seen[m.ID]; dup {
			problems = append(problems, fmt.Sprintf("%s: adapter id %q is already used by %s", path, m.ID, other))
			continue
		}
		seen[m.ID] = path
		found = append(found, m)
	}
	return found, problems
}

func parseManifest(folder string, data []byte) (Manifest, error) {
	var fields struct {
		ID    string `json:"id"`
		Entry string `json:"entry"`
	}
	if err := json.Unmarshal(data, &fields); err != nil {
		return Manifest{}, fmt.Errorf("not a JSON object: %w", err)
	}
	if !adapterIDPattern.MatchString(fields.ID) {
		return Manifest{}, fmt.Errorf("id %q must match %s", fields.ID, adapterIDPattern)
	}
	if fields.Entry == "" {
		return Manifest{}, errors.New("entry is missing")
	}
	rel := filepath.FromSlash(fields.Entry)
	if !filepath.IsLocal(rel) {
		return Manifest{}, fmt.Errorf("entry %q must stay inside the adapter folder", fields.Entry)
	}
	entryPath := filepath.Join(folder, rel)
	if err := insideFolder(folder, entryPath); err != nil {
		return Manifest{}, fmt.Errorf("entry %q: %w", fields.Entry, err)
	}

	var raw bytes.Buffer
	if err := json.Compact(&raw, data); err != nil {
		return Manifest{}, err
	}
	return Manifest{ID: fields.ID, Dir: folder, EntryPath: entryPath, Raw: raw.Bytes()}, nil
}

// insideFolder checks that path is an existing file that is still inside folder once
// links are followed, so a manifest cannot point Node at a script somewhere else.
func insideFolder(folder, path string) error {
	st, err := os.Stat(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return errors.New("file does not exist (is the adapter built?)")
		}
		return err
	}
	if !st.Mode().IsRegular() {
		return errors.New("is not a file")
	}
	realFolder, err := filepath.EvalSymlinks(folder)
	if err != nil {
		return err
	}
	realPath, err := filepath.EvalSymlinks(path)
	if err != nil {
		return err
	}
	rel, err := filepath.Rel(realFolder, realPath)
	if err != nil || !filepath.IsLocal(rel) {
		return errors.New("must stay inside the adapter folder")
	}
	return nil
}
