package updater

import (
	"archive/tar"
	"archive/zip"
	"compress/gzip"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	goruntime "runtime"
	"strconv"
	"strings"
	"time"

	"github.com/IsaacThoman/squirmy/apps/tray/internal/runtime"
)

// DefaultPublicKeyBase64 is the placeholder Ed25519 release signing public key.
// Release builds override this at link time via -ldflags "-X .../updater.DefaultPublicKeyBase64=...".
var DefaultPublicKeyBase64 = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="

// ErrNoSigningKey is returned by builds that were not given a release signing key.
var ErrNoSigningKey = errors.New("this build has no update signing key; install updates from a release build")

func allZero(b []byte) bool {
	for _, v := range b {
		if v != 0 {
			return false
		}
	}
	return true
}

// SignedEnvelope binds the exact raw JSON manifest bytes to a detached Ed25519 signature.
type SignedEnvelope struct {
	Payload   json.RawMessage `json:"payload"`
	Signature string          `json:"signature"`
}

// PlatformAsset describes a downloadable runtime archive for one OS/architecture.
type PlatformAsset struct {
	URL    string `json:"url"`
	SHA256 string `json:"sha256"`
	Size   int64  `json:"size,omitempty"`
}

// Manifest describes a signed Squirmy runtime update release.
type Manifest struct {
	Version    string                   `json:"version"`
	ReleasedAt time.Time                `json:"releasedAt"`
	Changelog  string                   `json:"changelog"`
	Platforms  map[string]PlatformAsset `json:"platforms"`
}

// CheckResult is returned by Check and exposed to the local control UI.
type CheckResult struct {
	CurrentVersion  string    `json:"currentVersion"`
	LatestVersion   string    `json:"latestVersion"`
	UpdateAvailable bool      `json:"updateAvailable"`
	Changelog       string    `json:"changelog,omitempty"`
	ReleasedAt      time.Time `json:"releasedAt,omitempty"`
	Platform        string    `json:"platform"`
	AssetAvailable  bool      `json:"assetAvailable"`
	SignatureValid  bool      `json:"signatureValid"`
	Manifest        *Manifest `json:"-"`
}

// SwitchAndVerifyFunc switches the running server to targetVersion and waits until /ready passes.
type SwitchAndVerifyFunc func(ctx context.Context, targetVersion string) error

// Updater manages signed manifest checks, verified downloads, atomic swaps, and rollbacks.
type Updater struct {
	ManifestURL    string
	RuntimeDir     string
	CurrentVersion string
	PlatformKey    string
	PublicKey      ed25519.PublicKey
	HTTPClient     *http.Client
	VerifyTimeout  time.Duration
}

// New creates an Updater with sensible defaults.
func New(manifestURL, runtimeDir, currentVersion string, pubKey ed25519.PublicKey) *Updater {
	if len(pubKey) == 0 {
		// The all-zero placeholder is a small-order point that signatures can be forged
		// against, so a build without a real release key gets no key and refuses updates.
		if decoded, err := base64.StdEncoding.DecodeString(DefaultPublicKeyBase64); err == nil && len(decoded) == ed25519.PublicKeySize && !allZero(decoded) {
			pubKey = ed25519.PublicKey(decoded)
		}
	}
	return &Updater{
		ManifestURL:    manifestURL,
		RuntimeDir:     runtimeDir,
		CurrentVersion: currentVersion,
		PlatformKey:    goruntime.GOOS + "-" + goruntime.GOARCH,
		PublicKey:      pubKey,
		HTTPClient:     &http.Client{Timeout: 60 * time.Second},
		VerifyTimeout:  45 * time.Second,
	}
}

// SignManifest creates a SignedEnvelope JSON document for manifest using privKey.
func SignManifest(manifest Manifest, privKey ed25519.PrivateKey) ([]byte, error) {
	if len(privKey) != ed25519.PrivateKeySize {
		return nil, errors.New("invalid Ed25519 private key size")
	}
	payload, err := json.Marshal(manifest)
	if err != nil {
		return nil, err
	}
	sig := ed25519.Sign(privKey, payload)
	env := SignedEnvelope{
		Payload:   json.RawMessage(payload),
		Signature: base64.StdEncoding.EncodeToString(sig),
	}
	return json.Marshal(env)
}

// VerifyManifest validates the Ed25519 signature over the exact payload bytes before unmarshaling.
func VerifyManifest(raw []byte, pubKey ed25519.PublicKey) (*Manifest, error) {
	if len(pubKey) != ed25519.PublicKeySize || allZero(pubKey) {
		return nil, ErrNoSigningKey
	}
	var env SignedEnvelope
	if err := json.Unmarshal(raw, &env); err != nil {
		return nil, fmt.Errorf("parse signed manifest envelope: %w", err)
	}
	if len(env.Payload) == 0 || strings.TrimSpace(env.Signature) == "" {
		return nil, errors.New("manifest missing payload or signature")
	}
	sig, err := base64.StdEncoding.DecodeString(strings.TrimSpace(env.Signature))
	if err != nil {
		return nil, fmt.Errorf("decode manifest signature: %w", err)
	}
	if len(sig) != ed25519.SignatureSize {
		return nil, errors.New("invalid Ed25519 signature length")
	}
	if !ed25519.Verify(pubKey, env.Payload, sig) {
		return nil, errors.New("manifest Ed25519 signature verification failed")
	}
	var m Manifest
	if err := json.Unmarshal(env.Payload, &m); err != nil {
		return nil, fmt.Errorf("parse manifest payload: %w", err)
	}
	if strings.TrimSpace(m.Version) == "" {
		return nil, errors.New("manifest missing version")
	}
	return &m, nil
}

// Check downloads and verifies the signed update manifest.
func (u *Updater) Check(ctx context.Context) (*CheckResult, error) {
	if strings.TrimSpace(u.ManifestURL) == "" {
		return nil, errors.New("update manifest URL is not configured")
	}
	if len(u.PublicKey) != ed25519.PublicKeySize || allZero(u.PublicKey) {
		return nil, ErrNoSigningKey
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.ManifestURL, nil)
	if err != nil {
		return nil, err
	}
	client := u.HTTPClient
	if client == nil {
		client = http.DefaultClient
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("fetch update manifest: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("fetch update manifest: HTTP %d", resp.StatusCode)
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 2*1024*1024))
	if err != nil {
		return nil, fmt.Errorf("read update manifest: %w", err)
	}

	m, err := VerifyManifest(raw, u.PublicKey)
	if err != nil {
		return nil, err
	}

	platform := u.PlatformKey
	if platform == "" {
		platform = goruntime.GOOS + "-" + goruntime.GOARCH
	}
	_, hasAsset := m.Platforms[platform]
	// An old signed manifest is still validly signed, so a release only counts as an
	// update when it is newer; that stops a replayed manifest from downgrading the app.
	updateAvail := m.Version != "" && m.Version != u.CurrentVersion && hasAsset
	if cmp, ok := compareVersions(m.Version, u.CurrentVersion); ok {
		updateAvail = updateAvail && cmp > 0
	}

	return &CheckResult{
		CurrentVersion:  u.CurrentVersion,
		LatestVersion:   m.Version,
		UpdateAvailable: updateAvail,
		Changelog:       m.Changelog,
		ReleasedAt:      m.ReleasedAt,
		Platform:        platform,
		AssetAvailable:  hasAsset,
		SignatureValid:  true,
		Manifest:        m,
	}, nil
}

// Install downloads, SHA-256 verifies, unpacks into runtime/<version>/, updates the
// active-version pointer, and invokes switchFn to restart and verify /ready. If switchFn
// fails, active-version is rolled back automatically to the previous version.
func (u *Updater) Install(ctx context.Context, m *Manifest, switchFn SwitchAndVerifyFunc) error {
	if m == nil {
		return errors.New("nil manifest")
	}
	if err := validateVersionName(m.Version); err != nil {
		return err
	}
	platform := u.PlatformKey
	if platform == "" {
		platform = goruntime.GOOS + "-" + goruntime.GOARCH
	}
	asset, ok := m.Platforms[platform]
	if !ok || strings.TrimSpace(asset.URL) == "" {
		return fmt.Errorf("no update bundle available for platform %s", platform)
	}
	expectedHash := strings.ToLower(strings.TrimSpace(asset.SHA256))
	if len(expectedHash) != 64 {
		return errors.New("manifest asset missing valid SHA-256 digest")
	}

	if err := os.MkdirAll(u.RuntimeDir, 0o700); err != nil {
		return fmt.Errorf("create runtime dir: %w", err)
	}

	tmpArchive, actualHash, err := u.downloadAndHash(ctx, asset.URL)
	if err != nil {
		return err
	}
	defer os.Remove(tmpArchive)

	if actualHash != expectedHash {
		return fmt.Errorf("update SHA-256 mismatch: expected %s, got %s", expectedHash, actualHash)
	}

	stagingDir, err := os.MkdirTemp(u.RuntimeDir, ".staging-*")
	if err != nil {
		return fmt.Errorf("create staging dir: %w", err)
	}
	cleanupStaging := true
	defer func() {
		if cleanupStaging {
			_ = os.RemoveAll(stagingDir)
		}
	}()

	if strings.HasSuffix(strings.ToLower(asset.URL), ".zip") {
		if err := extractZipSafe(tmpArchive, stagingDir); err != nil {
			return fmt.Errorf("extract zip bundle: %w", err)
		}
	} else {
		if err := extractTarGzSafe(tmpArchive, stagingDir); err != nil {
			return fmt.Errorf("extract tar.gz bundle: %w", err)
		}
	}

	targetDir := filepath.Join(u.RuntimeDir, m.Version)
	_ = os.RemoveAll(targetDir)
	if err := os.Rename(stagingDir, targetDir); err != nil {
		return fmt.Errorf("activate runtime dir %s: %w", targetDir, err)
	}
	cleanupStaging = false

	prevVersion := runtime.ReadActiveVersion(u.RuntimeDir)
	if err := runtime.WriteActiveVersion(u.RuntimeDir, m.Version); err != nil {
		return fmt.Errorf("write active-version: %w", err)
	}

	if switchFn != nil {
		verifyTimeout := u.VerifyTimeout
		if verifyTimeout <= 0 {
			verifyTimeout = 45 * time.Second
		}
		verifyCtx, cancel := context.WithTimeout(ctx, verifyTimeout)
		err := switchFn(verifyCtx, m.Version)
		cancel()
		if err != nil {
			// Roll back automatically to previous version and restart.
			_ = runtime.WriteActiveVersion(u.RuntimeDir, prevVersion)
			rbCtx, rbCancel := context.WithTimeout(context.Background(), verifyTimeout)
			_ = switchFn(rbCtx, prevVersion)
			rbCancel()
			return fmt.Errorf("update %s failed readiness check and was rolled back to %q: %w", m.Version, prevVersion, err)
		}
	}

	u.CurrentVersion = m.Version
	return nil
}

func (u *Updater) downloadAndHash(ctx context.Context, rawURL string) (string, string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return "", "", err
	}
	client := u.HTTPClient
	if client == nil {
		client = http.DefaultClient
	}
	resp, err := client.Do(req)
	if err != nil {
		return "", "", fmt.Errorf("download update bundle: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", "", fmt.Errorf("download update bundle: HTTP %d", resp.StatusCode)
	}

	tmpFile, err := os.CreateTemp(u.RuntimeDir, ".download-*")
	if err != nil {
		return "", "", err
	}
	tmpPath := tmpFile.Name()

	h := sha256.New()
	if _, err := io.Copy(io.MultiWriter(tmpFile, h), resp.Body); err != nil {
		_ = tmpFile.Close()
		_ = os.Remove(tmpPath)
		return "", "", fmt.Errorf("stream update bundle: %w", err)
	}
	if err := tmpFile.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return "", "", err
	}
	return tmpPath, hex.EncodeToString(h.Sum(nil)), nil
}

// compareVersions compares two MAJOR.MINOR.PATCH versions (an optional leading "v",
// and a "-prerelease" suffix that sorts before its release). ok is false when either
// version is not in that form, such as a development build's "dev".
func compareVersions(a, b string) (int, bool) {
	pa, prea, okA := parseVersion(a)
	pb, preb, okB := parseVersion(b)
	if !okA || !okB {
		return 0, false
	}
	for i := range pa {
		if pa[i] != pb[i] {
			if pa[i] > pb[i] {
				return 1, true
			}
			return -1, true
		}
	}
	switch {
	case prea == preb:
		return 0, true
	case prea == "":
		return 1, true
	case preb == "":
		return -1, true
	case prea > preb:
		return 1, true
	default:
		return -1, true
	}
}

func parseVersion(v string) ([3]int, string, bool) {
	var out [3]int
	v = strings.TrimPrefix(strings.TrimSpace(v), "v")
	core, pre, _ := strings.Cut(v, "-")
	core, _, _ = strings.Cut(core, "+")
	parts := strings.Split(core, ".")
	if len(parts) != 3 {
		return out, "", false
	}
	for i, part := range parts {
		n, err := strconv.Atoi(part)
		if err != nil || n < 0 {
			return out, "", false
		}
		out[i] = n
	}
	return out, pre, true
}

func validateVersionName(v string) error {
	v = strings.TrimSpace(v)
	if v == "" || strings.ContainsAny(v, `/\`) || v == "." || v == ".." {
		return fmt.Errorf("invalid version string %q", v)
	}
	return nil
}

func extractTarGzSafe(archivePath, dstDir string) error {
	f, err := os.Open(archivePath)
	if err != nil {
		return err
	}
	defer f.Close()

	gz, err := gzip.NewReader(f)
	if err != nil {
		return err
	}
	defer gz.Close()

	tr := tar.NewReader(gz)
	cleanDst := filepath.Clean(dstDir) + string(os.PathSeparator)

	for {
		hdr, err := tr.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return err
		}
		cleanName := filepath.Clean(filepath.FromSlash(hdr.Name))
		if cleanName == "." {
			continue
		}
		if filepath.IsAbs(cleanName) || strings.HasPrefix(cleanName, "..") {
			return fmt.Errorf("unsafe path in update archive: %s", hdr.Name)
		}
		target := filepath.Join(dstDir, cleanName)
		if !strings.HasPrefix(target, cleanDst) {
			return fmt.Errorf("archive path escapes destination: %s", hdr.Name)
		}

		switch hdr.Typeflag {
		case tar.TypeDir:
			if err := os.MkdirAll(target, 0o755); err != nil {
				return err
			}
		case tar.TypeReg:
			if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
				return err
			}
			mode := os.FileMode(hdr.Mode) & 0o777
			if mode == 0 {
				mode = 0o644
			}
			out, err := os.OpenFile(target, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, mode)
			if err != nil {
				return err
			}
			_, cpErr := io.Copy(out, tr)
			clErr := out.Close()
			if cpErr != nil {
				return cpErr
			}
			if clErr != nil {
				return clErr
			}
		default:
			return fmt.Errorf("unsupported tar entry type %d for %s", hdr.Typeflag, hdr.Name)
		}
	}
	return nil
}

func extractZipSafe(archivePath, dstDir string) error {
	zr, err := zip.OpenReader(archivePath)
	if err != nil {
		return err
	}
	defer zr.Close()

	cleanDst := filepath.Clean(dstDir) + string(os.PathSeparator)
	for _, zf := range zr.File {
		cleanName := filepath.Clean(filepath.FromSlash(zf.Name))
		if cleanName == "." {
			continue
		}
		if filepath.IsAbs(cleanName) || strings.HasPrefix(cleanName, "..") {
			return fmt.Errorf("unsafe path in zip archive: %s", zf.Name)
		}
		target := filepath.Join(dstDir, cleanName)
		if !strings.HasPrefix(target, cleanDst) {
			return fmt.Errorf("zip path escapes destination: %s", zf.Name)
		}
		if zf.FileInfo().IsDir() {
			if err := os.MkdirAll(target, 0o755); err != nil {
				return err
			}
			continue
		}
		if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
			return err
		}
		rc, err := zf.Open()
		if err != nil {
			return err
		}
		mode := zf.Mode() & 0o777
		if mode == 0 {
			mode = 0o644
		}
		out, err := os.OpenFile(target, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, mode)
		if err != nil {
			_ = rc.Close()
			return err
		}
		_, cpErr := io.Copy(out, rc)
		clErr := out.Close()
		_ = rc.Close()
		if cpErr != nil {
			return cpErr
		}
		if clErr != nil {
			return clErr
		}
	}
	return nil
}
