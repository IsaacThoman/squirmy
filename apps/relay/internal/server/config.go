package server

import (
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	relay "github.com/IsaacThoman/squirmy/packages/relay-go"
)

// RegistrationMode determines who may register a new slug on the relay.
type RegistrationMode string

const (
	RegistrationModeToken     RegistrationMode = "token"
	RegistrationModeOpen      RegistrationMode = "open"
	RegistrationModeAllowlist RegistrationMode = "allowlist"
)

// Config configures the Squirmy relay server.
type Config struct {
	BaseDomain          string
	PublicScheme        string
	ListenAddr          string
	TLSCertFile         string
	TLSKeyFile          string
	BehindProxy         bool
	ClientIPHeader      string
	RegistrationMode    RegistrationMode
	RegistrationToken   string
	AllowlistKeys       []string
	DataDir             string
	AdminToken          string
	MaxStreamsPerTunnel int
	MaxBytesPerSecond   int64
	RegisterRatePerHour int
	IdleTTLDays         int
	MaxTunnels          int
	Logger              *slog.Logger
	Now                 func() time.Time

	normalizedAllowlist map[string]struct{}
}

// Validate normalizes defaults and validates Config fields.
func (c *Config) Validate() error {
	c.BaseDomain = strings.ToLower(strings.TrimSpace(c.BaseDomain))
	c.BaseDomain = strings.TrimSuffix(c.BaseDomain, ".")
	if c.BaseDomain == "" {
		return errors.New("RELAY_BASE_DOMAIN is required")
	}
	if strings.ContainsAny(c.BaseDomain, ":/ ") {
		return fmt.Errorf("invalid RELAY_BASE_DOMAIN %q: must be a bare hostname without scheme or port", c.BaseDomain)
	}

	c.PublicScheme = strings.ToLower(strings.TrimSpace(c.PublicScheme))
	if c.PublicScheme == "" {
		c.PublicScheme = "https"
	}
	if c.PublicScheme != "http" && c.PublicScheme != "https" {
		return fmt.Errorf("invalid RELAY_PUBLIC_SCHEME %q: must be http or https", c.PublicScheme)
	}

	if strings.TrimSpace(c.ListenAddr) == "" {
		if c.TLSCertFile != "" && c.TLSKeyFile != "" {
			c.ListenAddr = ":443"
		} else {
			c.ListenAddr = ":8080"
		}
	}

	if (c.TLSCertFile == "") != (c.TLSKeyFile == "") {
		return errors.New("RELAY_TLS_CERT and RELAY_TLS_KEY must both be set when enabling direct TLS")
	}

	if c.DataDir == "" {
		c.DataDir = "./relay-data"
	}

	if c.RegistrationMode == "" {
		c.RegistrationMode = RegistrationModeToken
	}
	switch c.RegistrationMode {
	case RegistrationModeToken:
		if strings.TrimSpace(c.RegistrationToken) == "" {
			return errors.New("RELAY_REGISTRATION_TOKEN is required when RELAY_REGISTRATION_MODE=token")
		}
	case RegistrationModeOpen:
		// Anyone may register subject to rate limits and MaxTunnels.
	case RegistrationModeAllowlist:
		c.normalizedAllowlist = make(map[string]struct{}, len(c.AllowlistKeys))
		for _, raw := range c.AllowlistKeys {
			trimmed := strings.TrimSpace(raw)
			if trimmed == "" {
				continue
			}
			pub, err := relay.ParsePublicKeyBase64(trimmed)
			if err != nil {
				return fmt.Errorf("invalid key in RELAY_ALLOWLIST_KEYS: %w", err)
			}
			id := &relay.Identity{PublicKey: pub}
			c.normalizedAllowlist[id.PublicKeyBase64()] = struct{}{}
		}
		if len(c.normalizedAllowlist) == 0 {
			return errors.New("RELAY_ALLOWLIST_KEYS must contain at least one valid Ed25519 public key when RELAY_REGISTRATION_MODE=allowlist")
		}
	default:
		return fmt.Errorf("invalid RELAY_REGISTRATION_MODE %q: must be token, open, or allowlist", c.RegistrationMode)
	}

	if c.MaxStreamsPerTunnel <= 0 {
		c.MaxStreamsPerTunnel = 64
	}
	if c.MaxBytesPerSecond < 0 {
		return errors.New("RELAY_MAX_BYTES_PER_SECOND must be >= 0")
	}
	if c.RegisterRatePerHour == 0 {
		c.RegisterRatePerHour = 10
	}
	if c.IdleTTLDays < 0 {
		return errors.New("RELAY_IDLE_TTL_DAYS must be >= 0")
	}
	if c.MaxTunnels < 0 {
		return errors.New("RELAY_MAX_TUNNELS must be >= 0")
	}
	if c.Logger == nil {
		c.Logger = slog.Default()
	}
	if c.Now == nil {
		c.Now = func() time.Time { return time.Now().UTC() }
	}
	return nil
}
