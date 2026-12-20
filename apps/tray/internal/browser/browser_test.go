package browser

import (
	"os"
	"path/filepath"
	"testing"
)

func TestValidateHTTPURL(t *testing.T) {
	valid := []string{
		"http://localhost:4747",
		"http://127.0.0.1:51234/?token=abc",
		"https://music.example.com/admin/connect",
	}
	for _, u := range valid {
		if _, err := validateHTTPURL(u); err != nil {
			t.Errorf("validateHTTPURL(%q) unexpected error: %v", u, err)
		}
	}

	invalid := []string{
		"",
		"   ",
		"calc.exe",
		"file:///etc/passwd",
		"javascript:alert(1)",
		"\\\\server\\share\\run.bat",
		"http://",
		"ftp://example.com",
	}
	for _, u := range invalid {
		if _, err := validateHTTPURL(u); err == nil {
			t.Errorf("validateHTTPURL(%q) expected error, got nil", u)
		}
	}
}

func TestValidateExistingDir(t *testing.T) {
	dir := t.TempDir()
	got, err := validateExistingDir(dir)
	if err != nil {
		t.Fatalf("validateExistingDir(%q) unexpected error: %v", dir, err)
	}
	if got != filepath.Clean(dir) {
		t.Fatalf("validateExistingDir(%q) = %q, want %q", dir, got, filepath.Clean(dir))
	}

	filePath := filepath.Join(dir, "not-a-dir.txt")
	if err := os.WriteFile(filePath, []byte("hi"), 0o600); err != nil {
		t.Fatal(err)
	}

	for _, bad := range []string{"", "   ", filePath, filepath.Join(dir, "missing")} {
		if _, err := validateExistingDir(bad); err == nil {
			t.Errorf("validateExistingDir(%q) expected error, got nil", bad)
		}
	}
}
