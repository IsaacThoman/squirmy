package config

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

const (
	DefaultServerPort   = 4747
	DefaultPGPort       = 54329
	DefaultRelayURL     = "https://relay.squirmy.app"
	DefaultUpdateURL    = "https://github.com/IsaacThoman/squirmy/releases/latest/download/manifest-envelope.json"
)

// MusicFolder represents a configured library root.
type MusicFolder struct {
	Path    string `json:"path"`
	Managed bool   `json:"managed"`
}

// RelayConfig stores remote relay tunnel settings.
type RelayConfig struct {
	Enabled   bool   `json:"enabled"`
	URL       string `json:"url"`
	Slug      string `json:"slug"`
	PublicURL string `json:"publicUrl"`
}

// Config is the persisted tray daemon configuration.
type Config struct {
	Onboarded      bool          `json:"onboarded"`
	MusicFolders   []MusicFolder `json:"musicFolders"`
	InboxPath      string        `json:"inboxPath,omitempty"`
	ServerPort     int           `json:"serverPort"`
	BindLAN        bool          `json:"bindLan"`
	LANDiscovery   bool          `json:"lanDiscovery"`
	StartAtLogin   bool          `json:"startAtLogin"`
	PreventSleep   bool          `json:"preventSleep"`
	DatabaseURL    string        `json:"databaseUrl,omitempty"`
	PublicURL      string        `json:"publicUrl,omitempty"`
	PGPort         int           `json:"pgPort"`
	Relay          RelayConfig   `json:"relay"`
	ActiveVersion  string        `json:"activeVersion,omitempty"`
	UpdateManifest string        `json:"updateManifest,omitempty"`
	LogLevel       string        `json:"logLevel,omitempty"`
}

// DefaultConfig returns sensible initial settings for a new installation.
func DefaultConfig() Config {
	return Config{
		Onboarded:      false,
		MusicFolders:   []MusicFolder{},
		ServerPort:     DefaultServerPort,
		BindLAN:        true,
		LANDiscovery:   true,
		StartAtLogin:   false,
		PreventSleep:   false,
		PGPort:         DefaultPGPort,
		UpdateManifest: DefaultUpdateURL,
		LogLevel:       "info",
		Relay: RelayConfig{
			Enabled: false,
			URL:     DefaultRelayURL,
		},
	}
}

// Normalize fills in missing defaults and cleans folder paths.
func (c *Config) Normalize() {
	if c.ServerPort < 1 || c.ServerPort > 65535 {
		c.ServerPort = DefaultServerPort
	}
	if c.PGPort < 1 || c.PGPort > 65535 {
		c.PGPort = DefaultPGPort
	}
	if strings.TrimSpace(c.Relay.URL) == "" {
		c.Relay.URL = DefaultRelayURL
	}
	if strings.TrimSpace(c.UpdateManifest) == "" {
		c.UpdateManifest = DefaultUpdateURL
	}
	if strings.TrimSpace(c.LogLevel) == "" {
		c.LogLevel = "info"
	}
	if c.MusicFolders == nil {
		c.MusicFolders = []MusicFolder{}
	}
	seen := make(map[string]struct{}, len(c.MusicFolders))
	cleaned := make([]MusicFolder, 0, len(c.MusicFolders))
	for _, f := range c.MusicFolders {
		p := strings.TrimSpace(f.Path)
		if p == "" {
			continue
		}
		p = filepath.Clean(p)
		if _, dup := seen[p]; dup {
			continue
		}
		seen[p] = struct{}{}
		cleaned = append(cleaned, MusicFolder{Path: p, Managed: f.Managed})
	}
	c.MusicFolders = cleaned
}

// ReadOnlyPaths returns paths of read-only music folders.
func (c Config) ReadOnlyPaths() []string {
	var out []string
	for _, f := range c.MusicFolders {
		if !f.Managed && f.Path != "" {
			out = append(out, f.Path)
		}
	}
	return out
}

// ManagedPaths returns paths of managed music folders.
func (c Config) ManagedPaths() []string {
	var out []string
	for _, f := range c.MusicFolders {
		if f.Managed && f.Path != "" {
			out = append(out, f.Path)
		}
	}
	return out
}

// Load reads config from disk, returning DefaultConfig if the file does not exist.
func Load(path string) (Config, error) {
	cfg := DefaultConfig()
	data, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return cfg, nil
		}
		return cfg, fmt.Errorf("read config %s: %w", path, err)
	}
	if err := json.Unmarshal(data, &cfg); err != nil {
		return DefaultConfig(), fmt.Errorf("parse config %s: %w", path, err)
	}
	cfg.Normalize()
	return cfg, nil
}

// Save atomically writes config JSON with 0600 permissions.
func Save(path string, cfg Config) error {
	cfg.Normalize()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return fmt.Errorf("create config dir: %w", err)
	}
	data, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal config: %w", err)
	}
	data = append(data, '\n')
	return WriteFileAtomic(path, data, 0o600)
}

// WriteFileAtomic writes data to a temporary file in the same directory and renames it into place.
func WriteFileAtomic(path string, data []byte, perm os.FileMode) error {
	dir := filepath.Dir(path)
	tmp, err := os.CreateTemp(dir, ".tmp-*")
	if err != nil {
		return fmt.Errorf("create temp file in %s: %w", dir, err)
	}
	tmpName := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpName)
		}
	}()

	if err := tmp.Chmod(perm); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("chmod temp file: %w", err)
	}
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("write temp file: %w", err)
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("sync temp file: %w", err)
	}
	if err := tmp.Close(); err != nil {
		return fmt.Errorf("close temp file: %w", err)
	}
	if err := os.Rename(tmpName, path); err != nil {
		return fmt.Errorf("rename temp file to %s: %w", path, err)
	}
	cleanup = false
	return nil
}

// ControlInfo stores the running control server URL for secondary launches.
type ControlInfo struct {
	URL   string `json:"url"`
	Token string `json:"token"`
	PID   int    `json:"pid"`
}

// SaveControlInfo persists the local control URL with 0600 permissions.
func SaveControlInfo(path string, info ControlInfo) error {
	data, err := json.Marshal(info)
	if err != nil {
		return err
	}
	return WriteFileAtomic(path, data, 0o600)
}

// LoadControlInfo reads the active control info if present.
func LoadControlInfo(path string) (ControlInfo, error) {
	var info ControlInfo
	data, err := os.ReadFile(path)
	if err != nil {
		return info, err
	}
	if err := json.Unmarshal(data, &info); err != nil {
		return info, err
	}
	return info, nil
}
