package relay

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/pem"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

const authMessageDomain = "squirmy-relay-auth-v1"

// Identity holds an Ed25519 key pair used to authenticate a tunnel with a relay.
type Identity struct {
	PublicKey  ed25519.PublicKey
	PrivateKey ed25519.PrivateKey
}

// LoadOrCreateIdentity loads an Ed25519 identity from path, or creates and
// atomically persists a new one with 0600 permissions if path does not exist.
func LoadOrCreateIdentity(path string) (*Identity, error) {
	if strings.TrimSpace(path) == "" {
		return nil, errors.New("identity path is required")
	}

	data, err := os.ReadFile(path)
	if err == nil {
		return parseIdentityPEM(data)
	}
	if !errors.Is(err, os.ErrNotExist) {
		return nil, fmt.Errorf("read identity file: %w", err)
	}

	return RotateIdentity(path)
}

// RotateIdentity generates a new Ed25519 identity and atomically writes it to
// path with 0600 permissions.
func RotateIdentity(path string) (*Identity, error) {
	if strings.TrimSpace(path) == "" {
		return nil, errors.New("identity path is required")
	}

	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return nil, fmt.Errorf("generate ed25519 key: %w", err)
	}

	id := &Identity{
		PublicKey:  pub,
		PrivateKey: priv,
	}
	if err := writeIdentityPEM(path, id); err != nil {
		return nil, err
	}
	return id, nil
}

// PublicKeyBase64 returns the standard base64 encoding of the public key.
func (id *Identity) PublicKeyBase64() string {
	if id == nil || len(id.PublicKey) == 0 {
		return ""
	}
	return base64.StdEncoding.EncodeToString(id.PublicKey)
}

// Fingerprint returns a deterministic SHA-256 fingerprint of the public key.
func (id *Identity) Fingerprint() string {
	if id == nil || len(id.PublicKey) == 0 {
		return ""
	}
	sum := sha256.Sum256(id.PublicKey)
	return "SHA256:" + base64.RawStdEncoding.EncodeToString(sum[:])
}

// SignAuth signs the canonical challenge-response message for a tunnel connection.
func (id *Identity) SignAuth(slug, nonce string, timestamp int64) (string, error) {
	if id == nil || len(id.PrivateKey) != ed25519.PrivateKeySize {
		return "", errors.New("invalid identity private key")
	}
	sig := ed25519.Sign(id.PrivateKey, AuthMessage(slug, nonce, timestamp))
	return base64.StdEncoding.EncodeToString(sig), nil
}

// AuthMessage constructs the canonical byte payload signed during /v1/tunnel auth.
func AuthMessage(slug, nonce string, timestamp int64) []byte {
	return []byte(authMessageDomain + "\n" + slug + "\n" + nonce + "\n" + strconv.FormatInt(timestamp, 10))
}

// ParsePublicKeyBase64 decodes a base64-encoded Ed25519 public key.
func ParsePublicKeyBase64(encoded string) (ed25519.PublicKey, error) {
	encoded = strings.TrimSpace(encoded)
	if encoded == "" {
		return nil, errors.New("public key is required")
	}

	var raw []byte
	var err error
	for _, enc := range []*base64.Encoding{
		base64.StdEncoding,
		base64.RawStdEncoding,
		base64.URLEncoding,
		base64.RawURLEncoding,
	} {
		raw, err = enc.DecodeString(encoded)
		if err == nil {
			break
		}
	}
	if err != nil {
		return nil, fmt.Errorf("decode public key: %w", err)
	}
	if len(raw) != ed25519.PublicKeySize {
		return nil, fmt.Errorf("invalid ed25519 public key length: got %d, want %d", len(raw), ed25519.PublicKeySize)
	}
	return ed25519.PublicKey(raw), nil
}

// VerifyAuth verifies a base64-encoded Ed25519 signature for a tunnel challenge.
func VerifyAuth(pub ed25519.PublicKey, slug, nonce string, timestamp int64, signatureBase64 string) error {
	if len(pub) != ed25519.PublicKeySize {
		return errors.New("invalid ed25519 public key")
	}
	sig, err := base64.StdEncoding.DecodeString(strings.TrimSpace(signatureBase64))
	if err != nil {
		sig, err = base64.RawStdEncoding.DecodeString(strings.TrimSpace(signatureBase64))
		if err != nil {
			return fmt.Errorf("decode signature: %w", err)
		}
	}
	if len(sig) != ed25519.SignatureSize {
		return errors.New("invalid signature length")
	}
	if !ed25519.Verify(pub, AuthMessage(slug, nonce, timestamp), sig) {
		return errors.New("signature verification failed")
	}
	return nil
}

func parseIdentityPEM(data []byte) (*Identity, error) {
	block, _ := pem.Decode(data)
	if block == nil {
		return nil, errors.New("invalid identity file: missing PEM block")
	}
	key, err := x509.ParsePKCS8PrivateKey(block.Bytes)
	if err != nil {
		return nil, fmt.Errorf("parse identity private key: %w", err)
	}
	priv, ok := key.(ed25519.PrivateKey)
	if !ok {
		return nil, errors.New("identity file does not contain an Ed25519 private key")
	}
	pub, ok := priv.Public().(ed25519.PublicKey)
	if !ok {
		return nil, errors.New("failed to derive Ed25519 public key")
	}
	return &Identity{
		PublicKey:  pub,
		PrivateKey: priv,
	}, nil
}

func writeIdentityPEM(path string, id *Identity) error {
	der, err := x509.MarshalPKCS8PrivateKey(id.PrivateKey)
	if err != nil {
		return fmt.Errorf("marshal identity private key: %w", err)
	}
	pemBytes := pem.EncodeToMemory(&pem.Block{
		Type:  "PRIVATE KEY",
		Bytes: der,
	})

	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("create identity directory: %w", err)
	}

	tmp, err := os.CreateTemp(dir, ".relay-key-*")
	if err != nil {
		return fmt.Errorf("create temporary identity file: %w", err)
	}
	tmpPath := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpPath)
		}
	}()

	if err := tmp.Chmod(0o600); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("chmod temporary identity file: %w", err)
	}
	if _, err := tmp.Write(pemBytes); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("write temporary identity file: %w", err)
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("sync temporary identity file: %w", err)
	}
	if err := tmp.Close(); err != nil {
		return fmt.Errorf("close temporary identity file: %w", err)
	}

	if err := os.Rename(tmpPath, path); err != nil {
		return fmt.Errorf("replace identity file: %w", err)
	}
	cleanup = false
	return nil
}
