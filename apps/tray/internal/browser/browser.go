package browser

import (
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
)

func validateHTTPURL(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", fmt.Errorf("empty url")
	}
	u, err := url.Parse(trimmed)
	if err != nil {
		return "", fmt.Errorf("invalid url %q: %w", trimmed, err)
	}
	scheme := strings.ToLower(u.Scheme)
	if (scheme != "http" && scheme != "https") || u.Host == "" {
		return "", fmt.Errorf("unsupported url %q: must be http or https with a host", trimmed)
	}
	return u.String(), nil
}

func validateExistingDir(dir string) (string, error) {
	trimmed := strings.TrimSpace(dir)
	if trimmed == "" {
		return "", fmt.Errorf("empty folder path")
	}
	clean := filepath.Clean(trimmed)
	info, err := os.Stat(clean)
	if err != nil {
		return "", fmt.Errorf("stat folder %q: %w", clean, err)
	}
	if !info.IsDir() {
		return "", fmt.Errorf("path %q is not a directory", clean)
	}
	return clean, nil
}

// OpenURL opens an HTTP(S) URL in the user's default web browser.
func OpenURL(target string) error {
	clean, err := validateHTTPURL(target)
	if err != nil {
		return fmt.Errorf("open url: %w", err)
	}
	return openURLPlatform(clean)
}

// OpenFolder reveals an existing directory in the native OS file manager.
func OpenFolder(dir string) error {
	clean, err := validateExistingDir(dir)
	if err != nil {
		return fmt.Errorf("open folder: %w", err)
	}
	return openFolderPlatform(clean)
}
