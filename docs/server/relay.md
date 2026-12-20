---
description: Reach your home Squirmy server over HTTPS without port forwarding. Connect the desktop app or Docker to a relay, or host your own relay.
---

# Remote access

Give your home Squirmy server a public HTTPS address (`https://<slug>.<domain>`) without port forwarding, dynamic DNS, or a home reverse proxy by connecting it to a `squirmy-relay` server over an outbound tunnel.

## When to use a relay

Everything Squirmy supports behind a reverse proxy works over a relay: web, iOS, Android, Apple TV, CarPlay, [Subsonic clients](./subsonic.md), live Connect WebSockets (`/socket.io`), [passkeys and OIDC](./authentication.md), [share links](../use/sharing.md), and range-seeking or live-transcoded audio streams.

The relay is optional. If you already expose Squirmy through your own [reverse proxy](./reverse-proxy.md) or a VPN such as Tailscale, you do not need it.

::: warning Privacy and TLS termination
Wildcard HTTPS terminates at the relay before traffic enters your server's outbound tunnel. **The relay operator can inspect HTTP traffic passing through it** (paths, headers, tokens, and audio bytes), just like a reverse proxy or Cloudflare Tunnel. There is **no default public relay**—self-host `squirmy-relay` on a small VPS you control if you want full privacy.
:::

Each Squirmy server generates a local Ed25519 keypair (`relay-identity.pem` in the desktop app, `relay.key` in Docker) that permanently binds its claimed slug to that key, preventing slug hijacking. The relay also forwards real client IPs (`X-Forwarded-*`), and the desktop app sets `TRUST_PROXY=loopback` automatically so rate limits and `Secure` cookies work accurately.

## Enable in the desktop app

In the [Desktop app](./desktop.md), open **Admin → Connect & remote** (or choose **Connect & Remote Access…** from the tray menu):

1. Enter the **Relay Server URL** (e.g., `https://relay.example.com`; `https://` is required unless the relay is on localhost).
2. Optionally choose an **Address Slug** (3–42 lowercase letters, digits, or hyphens). Leave blank for a random slug.
3. Enter an **Invite / Registration Token** if the relay uses `token` mode.
4. Click **Claim & Connect**.

Squirmy registers your slug, updates `PUBLIC_URL`, sets `TRUST_PROXY=loopback`, and displays your `https://<slug>.<domain>` QR code. From the same page you can toggle the tunnel off without losing your slug, reconnect, view live stream and byte counters, or rotate your identity key (which requires claiming a new slug).

## Use `squirmy-relay connect` with Docker

For Docker installs, run `squirmy-relay connect` as a sidecar alongside `app` and set `PUBLIC_URL` and `TRUST_PROXY` on `app`:

```yaml
services:
  app:
    environment:
      # Set this to the public URL assigned after the relay sidecar registers.
      PUBLIC_URL: https://my-music.relay.example.com
      # Trust X-Forwarded-* from the relay sidecar on the Docker network.
      TRUST_PROXY: "true"

  relay:
    image: ghcr.io/isaacthoman/squirmy-relay:latest
    restart: unless-stopped
    command: ["connect"]
    depends_on:
      app:
        condition: service_healthy
    environment:
      RELAY_URL: https://relay.example.com
      RELAY_TARGET: http://app:4747
      RELAY_STATE_DIR: /data
      RELAY_SLUG: my-music
      RELAY_TOKEN: ${RELAY_TOKEN:-}
    # The image's built-in check probes the relay server, which `connect` does not run.
    healthcheck:
      disable: true
    volumes:
      # /data is the folder the image prepares for its non-root user.
      - squirmy_relay_state:/data

volumes:
  squirmy_relay_state:
```

Keep the `squirmy_relay_state` volume persistent so `/data/relay.key` and `/data/slug.json` survive restarts. If you run `squirmy-relay connect` directly on the same host (outside Docker), set `RELAY_TARGET=http://127.0.0.1:4747` and `TRUST_PROXY=loopback`.

### `squirmy-relay connect` options

| Flag | Environment variable | Default | Description |
|---|---|---|---|
| `--relay` | `RELAY_URL` | *(required)* | Relay server URL (`https://` required unless loopback). |
| `--target` | `RELAY_TARGET` | `http://127.0.0.1:4747` | Local Squirmy server URL (`http://` or `https://`). |
| `--state` | `RELAY_STATE_DIR` | `./relay-state` | Persistent directory storing `relay.key` and `slug.json`. |
| `--slug` | `RELAY_SLUG` | *(random)* | Preferred subdomain slug (3–42 lowercase alphanumeric/hyphens). |
| `--token` | `RELAY_TOKEN` | *(unset)* | Registration token when the relay uses `token` mode. |

## Self-hosting `squirmy-relay`

`squirmy-relay` is published as `ghcr.io/isaacthoman/squirmy-relay` (`linux/amd64` and `linux/arm64`) and runs on any small VPS with a public IP.

### 1. Point wildcard DNS at your VPS

Create `A` (and `AAAA` if using IPv6) records for both the base domain and wildcard subdomain:

```text
relay.example.com      A  203.0.113.10
*.relay.example.com    A  203.0.113.10
```

### 2. Deploy with wildcard TLS

**Behind Caddy or Traefik (recommended):** run `squirmy-relay serve` on loopback HTTP (`:8080`) with `RELAY_BEHIND_PROXY=true` and persist `/data` so the slug registry survives restarts:

```yaml
services:
  relay:
    image: ghcr.io/isaacthoman/squirmy-relay:latest
    restart: unless-stopped
    environment:
      RELAY_BASE_DOMAIN: relay.example.com
      RELAY_PUBLIC_SCHEME: https
      RELAY_LISTEN_ADDR: ":8080"
      RELAY_BEHIND_PROXY: "true"
      RELAY_REGISTRATION_MODE: token
      RELAY_REGISTRATION_TOKEN: ${RELAY_REGISTRATION_TOKEN:?set RELAY_REGISTRATION_TOKEN}
      RELAY_ADMIN_TOKEN: ${RELAY_ADMIN_TOKEN:-}
      RELAY_DATA_DIR: /data
    ports:
      - "127.0.0.1:8080:8080"
    volumes:
      - relay-data:/data

volumes:
  relay-data:
```

Example Caddyfile (requires a Caddy build with your DNS-01 plugin; `flush_interval -1` keeps transcoded streams unbuffered):

```text
relay.example.com, *.relay.example.com {
	tls {
		dns cloudflare {env.CF_API_TOKEN}
	}
	reverse_proxy 127.0.0.1:8080 {
		flush_interval -1
	}
}
```

**Direct TLS (no reverse proxy):** pass `RELAY_TLS_CERT` and `RELAY_TLS_KEY` (for example from `certbot` DNS-01). `RELAY_LISTEN_ADDR` defaults to `:443`, and `RELAY_BEHIND_PROXY` should remain `false`.

### 3. Registration modes

`RELAY_REGISTRATION_MODE` controls who can claim new slugs (reconnecting only requires the owning server's key, never the token again):

| Mode | Required setting | Who can register |
|---|---|---|
| `token` *(default)* | `RELAY_REGISTRATION_TOKEN=<secret>` | Anyone with the shared token (best for private/friends relays). |
| `allowlist` | `RELAY_ALLOWLIST_KEYS=<pub1>,<pub2>` | Only servers whose base64 Ed25519 public key is listed. |
| `open` | *(none)* | Anyone, bounded by rate, tunnel, and idle-TTL limits. |

### 4. Essential `squirmy-relay serve` options

Every option accepts either a CLI flag or an environment variable (flags win):

| Flag | Environment variable | Default | Description |
|---|---|---|---|
| `--base-domain` | `RELAY_BASE_DOMAIN` | *(required)* | Base hostname without scheme/port (e.g., `relay.example.com`). |
| `--public-scheme` | `RELAY_PUBLIC_SCHEME` | `https` | Scheme returned in `publicUrl` (`https` or `http`). |
| `--listen` | `RELAY_LISTEN_ADDR` | `:8080` (`:443` direct TLS) | Listen address. |
| `--tls-cert` / `--tls-key` | `RELAY_TLS_CERT` / `RELAY_TLS_KEY` | *(unset)* | Wildcard TLS cert and key paths for direct TLS. |
| `--behind-proxy` | `RELAY_BEHIND_PROXY` | `false` | Trust `X-Forwarded-For`, `X-Real-IP`, or `RELAY_CLIENT_IP_HEADER`. |
| `--client-ip-header` | `RELAY_CLIENT_IP_HEADER` | *(unset)* | Specific client IP header when behind a proxy (e.g., `CF-Connecting-IP`). |
| `--registration-mode` | `RELAY_REGISTRATION_MODE` | `token` | `token`, `allowlist`, or `open`. |
| `--registration-token` | `RELAY_REGISTRATION_TOKEN` | *(unset)* | Shared secret for `token` mode. |
| `--allowlist-keys` | `RELAY_ALLOWLIST_KEYS` | *(unset)* | Comma-separated base64 Ed25519 public keys for `allowlist` mode. |
| `--data-dir` | `RELAY_DATA_DIR` | `./relay-data` (`/data` in Docker) | Persistent storage directory for registered slugs. |
| `--admin-token` | `RELAY_ADMIN_TOKEN` | *(unset)* | Bearer token enabling `/v1/admin/*` endpoints. |
| `--max-streams-per-tunnel` | `RELAY_MAX_STREAMS_PER_TUNNEL` | `64` | Max concurrent HTTP/WebSocket streams per tunnel (`503` above limit). |
| `--max-bytes-per-second` | `RELAY_MAX_BYTES_PER_SECOND` | `0` (unlimited) | Per-tunnel bandwidth cap in bytes/sec. |
| `--register-rate-per-hour` | `RELAY_REGISTER_RATE_PER_HOUR` | `10` | Per-IP hourly limit on slug registrations. |
| `--idle-ttl-days` | `RELAY_IDLE_TTL_DAYS` | `0` (disabled) | In `open` mode, expire offline slugs after this many days (bound key stays reserved). |
| `--max-tunnels` | `RELAY_MAX_TUNNELS` | `0` (unlimited) | Max registered slugs (`503 relay_full` once reached). |

When `RELAY_ADMIN_TOKEN` is set, `/v1/admin/tunnels`, `/v1/admin/metrics`, and slug ban/delete endpoints accept `Authorization: Bearer <RELAY_ADMIN_TOKEN>` (prefer banning a slug over deleting it so old clients cannot leak tokens to a future owner). Unauthenticated `GET /v1/health` reports relay health. For full admin API payloads and protocol details, see the [tray and relay spec](https://github.com/IsaacThoman/squirmy/blob/main/docs/tray-and-relay.md).
