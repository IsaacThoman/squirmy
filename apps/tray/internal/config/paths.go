package config

import (
	"os"
	"path/filepath"
	"runtime"
)

// Paths holds all resolved filesystem locations for the tray daemon.
type Paths struct {
	DataDir      string
	ConfigFile   string
	LogsDir      string
	PGDataDir    string
	PGPassFile   string
	ServerData   string
	BackupsDir   string
	RuntimeDir   string
	LockFile     string
	RelayKeyFile string
	ControlInfo  string
	AdaptersFile string
}

// ResolvePaths computes OS-standard paths, honoring explicit overrides.
func ResolvePaths(dataDirOverride, runtimeDirOverride string) (Paths, error) {
	dataDir := dataDirOverride
	if dataDir == "" {
		var err error
		dataDir, err = defaultDataDir()
		if err != nil {
			return Paths{}, err
		}
	}
	dataDir, err := filepath.Abs(dataDir)
	if err != nil {
		return Paths{}, err
	}

	logsDir := filepath.Join(dataDir, "logs")
	if dataDirOverride == "" {
		if d, err := defaultLogsDir(); err == nil && d != "" {
			logsDir = d
		}
	}

	runtimeDir := runtimeDirOverride
	if runtimeDir == "" {
		runtimeDir = filepath.Join(dataDir, "runtime")
	} else {
		runtimeDir, err = filepath.Abs(runtimeDir)
		if err != nil {
			return Paths{}, err
		}
	}

	return Paths{
		DataDir:      dataDir,
		ConfigFile:   filepath.Join(dataDir, "config.json"),
		LogsDir:      logsDir,
		PGDataDir:    filepath.Join(dataDir, "pgdata"),
		PGPassFile:   filepath.Join(dataDir, "pg.pass"),
		ServerData:   filepath.Join(dataDir, "server-data"),
		BackupsDir:   filepath.Join(dataDir, "backups"),
		RuntimeDir:   runtimeDir,
		LockFile:     filepath.Join(dataDir, "squirmy-tray.lock"),
		RelayKeyFile: filepath.Join(dataDir, "relay-identity.pem"),
		ControlInfo:  filepath.Join(dataDir, "control.json"),
		AdaptersFile: filepath.Join(dataDir, "adapters.json"),
	}, nil
}

// EnsureDirs creates all required directories with restricted permissions.
func (p Paths) EnsureDirs() error {
	dirs := []string{
		p.DataDir,
		p.LogsDir,
		p.ServerData,
		p.BackupsDir,
		p.RuntimeDir,
	}
	for _, dir := range dirs {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return err
		}
	}
	return nil
}

func defaultDataDir() (string, error) {
	switch runtime.GOOS {
	case "darwin":
		home, err := os.UserHomeDir()
		if err != nil {
			return "", err
		}
		return filepath.Join(home, "Library", "Application Support", "Squirmy"), nil
	case "windows":
		if local := os.Getenv("LOCALAPPDATA"); local != "" {
			return filepath.Join(local, "Squirmy"), nil
		}
		cfg, err := os.UserConfigDir()
		if err != nil {
			return "", err
		}
		return filepath.Join(cfg, "Squirmy"), nil
	default:
		if xdg := os.Getenv("XDG_DATA_HOME"); xdg != "" {
			return filepath.Join(xdg, "squirmy"), nil
		}
		home, err := os.UserHomeDir()
		if err != nil {
			return "", err
		}
		return filepath.Join(home, ".local", "share", "squirmy"), nil
	}
}

func defaultLogsDir() (string, error) {
	switch runtime.GOOS {
	case "darwin":
		home, err := os.UserHomeDir()
		if err != nil {
			return "", err
		}
		return filepath.Join(home, "Library", "Logs", "Squirmy"), nil
	case "windows":
		if local := os.Getenv("LOCALAPPDATA"); local != "" {
			return filepath.Join(local, "Squirmy", "Logs"), nil
		}
		return "", nil
	default:
		if xdg := os.Getenv("XDG_STATE_HOME"); xdg != "" {
			return filepath.Join(xdg, "squirmy", "logs"), nil
		}
		home, err := os.UserHomeDir()
		if err != nil {
			return "", err
		}
		return filepath.Join(home, ".local", "state", "squirmy", "logs"), nil
	}
}
