//go:build darwin

package autostart

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestRefreshPlistUpdatesStaleBundlePath(t *testing.T) {
	dir := t.TempDir()
	plistFile := filepath.Join(dir, plistName)
	staleExe := "/Applications/Squirmy.app/Contents/MacOS/squirmy-tray"
	newExe := "/Applications/Squirmy Server.app/Contents/MacOS/squirmy-tray"

	if err := writePlist(plistFile, staleExe); err != nil {
		t.Fatalf("writePlist: %v", err)
	}

	updated, err := refreshPlist(plistFile, newExe)
	if err != nil {
		t.Fatalf("refreshPlist: %v", err)
	}
	if !updated {
		t.Fatal("expected refreshPlist to update stale plist")
	}

	raw, err := os.ReadFile(plistFile)
	if err != nil {
		t.Fatalf("read updated plist: %v", err)
	}
	content := string(raw)
	if !strings.Contains(content, "<string>"+newExe+"</string>") {
		t.Fatalf("updated plist missing new executable %q:\n%s", newExe, content)
	}
	if strings.Contains(content, staleExe) {
		t.Fatalf("updated plist still references stale executable %q:\n%s", staleExe, content)
	}
	if !strings.Contains(content, "<string>--no-open</string>") {
		t.Fatalf("updated plist missing --no-open argument:\n%s", content)
	}

	// Second call with the same path should be a no-op.
	updated, err = refreshPlist(plistFile, newExe)
	if err != nil {
		t.Fatalf("second refreshPlist: %v", err)
	}
	if updated {
		t.Fatal("expected second refreshPlist with matching executable to be a no-op")
	}
}

func TestRefreshPlistNoopWhenDisabled(t *testing.T) {
	dir := t.TempDir()
	plistFile := filepath.Join(dir, plistName)

	updated, err := refreshPlist(plistFile, "/Applications/Squirmy Server.app/Contents/MacOS/squirmy-tray")
	if err != nil {
		t.Fatalf("refreshPlist: %v", err)
	}
	if updated {
		t.Fatal("expected refreshPlist to return updated=false when plist does not exist")
	}
	if _, err := os.Stat(plistFile); !os.IsNotExist(err) {
		t.Fatalf("expected plist not to be created when disabled, stat err=%v", err)
	}
}

func TestRefreshPlistHandlesXMLEscapedPaths(t *testing.T) {
	dir := t.TempDir()
	plistFile := filepath.Join(dir, plistName)
	exeWithAmp := "/Users/alice & bob/Applications/Squirmy Server.app/Contents/MacOS/squirmy-tray"

	if err := writePlist(plistFile, exeWithAmp); err != nil {
		t.Fatalf("writePlist: %v", err)
	}

	updated, err := refreshPlist(plistFile, exeWithAmp)
	if err != nil {
		t.Fatalf("refreshPlist: %v", err)
	}
	if updated {
		t.Fatal("expected refreshPlist to recognize XML-escaped executable path as already current")
	}
}
