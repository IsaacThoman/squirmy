package updater

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/IsaacThoman/squirmy/apps/tray/internal/runtime"
)

func buildTestTarGz(t *testing.T, files map[string]string) ([]byte, string) {
	t.Helper()
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	for name, content := range files {
		hdr := &tar.Header{
			Name: name,
			Mode: 0o644,
			Size: int64(len(content)),
		}
		if err := tw.WriteHeader(hdr); err != nil {
			t.Fatalf("tar header: %v", err)
		}
		if _, err := tw.Write([]byte(content)); err != nil {
			t.Fatalf("tar write: %v", err)
		}
	}
	if err := tw.Close(); err != nil {
		t.Fatalf("tar close: %v", err)
	}
	if err := gz.Close(); err != nil {
		t.Fatalf("gzip close: %v", err)
	}
	sum := sha256.Sum256(buf.Bytes())
	return buf.Bytes(), hex.EncodeToString(sum[:])
}

func TestVerifyManifestSignatures(t *testing.T) {
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("GenerateKey: %v", err)
	}
	otherPub, _, _ := ed25519.GenerateKey(rand.Reader)

	m := Manifest{
		Version:    "1.2.0",
		ReleasedAt: time.Now().UTC().Truncate(time.Second),
		Changelog:  "- Faster scanning",
		Platforms: map[string]PlatformAsset{
			"darwin-arm64": {URL: "https://example.com/bundle.tar.gz", SHA256: strings.Repeat("a", 64)},
		},
	}

	signed, err := SignManifest(m, priv)
	if err != nil {
		t.Fatalf("SignManifest: %v", err)
	}

	got, err := VerifyManifest(signed, pub)
	if err != nil {
		t.Fatalf("VerifyManifest valid failed: %v", err)
	}
	if got.Version != "1.2.0" {
		t.Fatalf("version = %q, want 1.2.0", got.Version)
	}

	// Wrong public key must fail.
	if _, err := VerifyManifest(signed, otherPub); err == nil {
		t.Fatal("expected failure with wrong public key")
	}

	// Tampered payload must fail.
	tampered := bytes.ReplaceAll(signed, []byte("1.2.0"), []byte("1.2.9"))
	if _, err := VerifyManifest(tampered, pub); err == nil {
		t.Fatal("expected failure on tampered payload")
	}

	// Bad signature must fail.
	var env SignedEnvelope
	_ = json.Unmarshal(signed, &env)
	env.Signature = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=="
	badSigBytes, _ := json.Marshal(env)
	if _, err := VerifyManifest(badSigBytes, pub); err == nil {
		t.Fatal("expected failure on bad signature")
	}
}

func TestInstallSHA256MismatchRejected(t *testing.T) {
	pub, priv, _ := ed25519.GenerateKey(rand.Reader)
	archiveBytes, _ := buildTestTarGz(t, map[string]string{"server/dist/index.js": "console.log('ok')"})

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write(archiveBytes)
	}))
	defer srv.Close()

	rtDir := t.TempDir()
	_ = runtime.WriteActiveVersion(rtDir, "1.0.0")

	m := Manifest{
		Version: "1.1.0",
		Platforms: map[string]PlatformAsset{
			"test-arch": {
				URL:    srv.URL + "/bundle.tar.gz",
				SHA256: strings.Repeat("0", 64), // wrong digest
			},
		},
	}
	raw, _ := SignManifest(m, priv)
	verified, err := VerifyManifest(raw, pub)
	if err != nil {
		t.Fatalf("verify: %v", err)
	}

	u := New("", rtDir, "1.0.0", pub)
	u.PlatformKey = "test-arch"
	err = u.Install(context.Background(), verified, nil)
	if err == nil || !strings.Contains(err.Error(), "SHA-256 mismatch") {
		t.Fatalf("expected SHA-256 mismatch error, got %v", err)
	}
	if got := runtime.ReadActiveVersion(rtDir); got != "1.0.0" {
		t.Fatalf("active-version changed on bad hash: got %q", got)
	}
}

func TestInstallAndRollbackOnFailedHealthcheck(t *testing.T) {
	pub, priv, _ := ed25519.GenerateKey(rand.Reader)
	archiveBytes, digest := buildTestTarGz(t, map[string]string{
		"server/dist/index.js": "console.log('v2')",
	})

	var manifestBytes []byte
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/manifest.json":
			_, _ = w.Write(manifestBytes)
		case "/bundle.tar.gz":
			_, _ = w.Write(archiveBytes)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	m := Manifest{
		Version:    "2.0.0",
		ReleasedAt: time.Now().UTC(),
		Changelog:  "Big release",
		Platforms: map[string]PlatformAsset{
			"test-arch": {
				URL:    srv.URL + "/bundle.tar.gz",
				SHA256: digest,
			},
		},
	}
	var err error
	manifestBytes, err = SignManifest(m, priv)
	if err != nil {
		t.Fatalf("SignManifest: %v", err)
	}

	rtDir := t.TempDir()
	_ = runtime.WriteActiveVersion(rtDir, "1.0.0")

	u := New(srv.URL+"/manifest.json", rtDir, "1.0.0", pub)
	u.PlatformKey = "test-arch"
	u.VerifyTimeout = 2 * time.Second

	checkRes, err := u.Check(context.Background())
	if err != nil {
		t.Fatalf("Check failed: %v", err)
	}
	if !checkRes.UpdateAvailable || !checkRes.SignatureValid || checkRes.LatestVersion != "2.0.0" {
		t.Fatalf("unexpected CheckResult: %+v", checkRes)
	}

	// Simulate /ready failure on 2.0.0 -> must roll back to 1.0.0!
	var switched []string
	err = u.Install(context.Background(), checkRes.Manifest, func(_ context.Context, ver string) error {
		switched = append(switched, ver)
		if ver == "2.0.0" {
			return errors.New("/ready timed out")
		}
		return nil
	})
	if err == nil || !strings.Contains(err.Error(), "rolled back") {
		t.Fatalf("expected rollback error, got %v", err)
	}
	if len(switched) != 2 || switched[0] != "2.0.0" || switched[1] != "1.0.0" {
		t.Fatalf("unexpected switch sequence: %v", switched)
	}
	if got := runtime.ReadActiveVersion(rtDir); got != "1.0.0" {
		t.Fatalf("active-version after rollback = %q, want 1.0.0", got)
	}

	// Now succeed on install and verify extracted files + active-version swap.
	err = u.Install(context.Background(), checkRes.Manifest, func(_ context.Context, ver string) error {
		return nil
	})
	if err != nil {
		t.Fatalf("successful Install failed: %v", err)
	}
	if got := runtime.ReadActiveVersion(rtDir); got != "2.0.0" {
		t.Fatalf("active-version = %q, want 2.0.0", got)
	}
	extracted := filepath.Join(rtDir, "2.0.0", "server", "dist", "index.js")
	data, err := os.ReadFile(extracted)
	if err != nil || string(data) != "console.log('v2')" {
		t.Fatalf("extracted file mismatch: data=%q err=%v", string(data), err)
	}
}

func TestPlaceholderKeyRefusesUpdates(t *testing.T) {
	served := false
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		served = true
		_, _ = w.Write([]byte(`{}`))
	}))
	defer srv.Close()

	u := New(srv.URL+"/manifest.json", t.TempDir(), "1.0.0", nil)
	if _, err := u.Check(context.Background()); !errors.Is(err, ErrNoSigningKey) {
		t.Fatalf("Check with the placeholder key: err = %v, want ErrNoSigningKey", err)
	}
	if served {
		t.Fatal("a build without a signing key should not fetch the manifest")
	}
	if _, err := VerifyManifest([]byte(`{}`), make(ed25519.PublicKey, ed25519.PublicKeySize)); !errors.Is(err, ErrNoSigningKey) {
		t.Fatalf("VerifyManifest with an all-zero key: err = %v, want ErrNoSigningKey", err)
	}
}

func TestOlderSignedManifestIsNotAnUpdate(t *testing.T) {
	pub, priv, _ := ed25519.GenerateKey(rand.Reader)
	manifest, err := SignManifest(Manifest{
		Version:   "1.4.0",
		Platforms: map[string]PlatformAsset{"test-arch": {URL: "https://example.test/b.tar.gz", SHA256: strings.Repeat("a", 64)}},
	}, priv)
	if err != nil {
		t.Fatalf("SignManifest: %v", err)
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write(manifest)
	}))
	defer srv.Close()

	for _, tc := range []struct {
		current string
		want    bool
	}{
		{"1.5.0", false},
		{"1.4.0", false},
		{"1.4.0-beta.1", true},
		{"1.3.9", true},
		{"dev", true},
	} {
		u := New(srv.URL, t.TempDir(), tc.current, pub)
		u.PlatformKey = "test-arch"
		res, err := u.Check(context.Background())
		if err != nil {
			t.Fatalf("Check from %s: %v", tc.current, err)
		}
		if res.UpdateAvailable != tc.want {
			t.Errorf("1.4.0 offered over %s = %v, want %v", tc.current, res.UpdateAvailable, tc.want)
		}
	}
}
