# Remote access relay

The Squirmy Relay gives your home server a public HTTPS address (`https://<slug>.<domain>`) without router port forwarding, dynamic DNS or a reverse proxy at home. Your Squirmy server opens one persistent outbound connection to a relay, and the relay forwards HTTPS and WebSocket traffic for your subdomain back through that tunnel.

Everything Squirmy supports over a direct reverse proxy works through the relay:

- The web app, iOS, Android, Apple TV and CarPlay apps
- [Subsonic clients](./subsonic.md) under `/rest`
- Live Connect sessions and device transfer over `/socket.io` WebSockets
- [Passkeys](./authentication.md#passkeys) and [OpenID Connect single sign-on](./authentication.md#single-sign-on-openid-connect) (both require a real `https://` origin)
- [Public share links](./sharing.md) and range-seeking audio streams (including live transcodes, streamed unbuffered)

The relay is completely optional. If you already expose Squirmy through your own [reverse proxy](./reverse-proxy.md) or a VPN such as Tailscale, you do not need it.

## Security and privacy

Be clear about what a relay can and cannot see:

- **Wildcard TLS terminates at the relay.** Standard browsers, iOS, Apple TV, CarPlay and Subsonic clients expect ordinary HTTPS on `https://<slug>.<domain>`. The relay terminates that wildcard TLS certificate and forwards requests into your server's outbound TLS-encrypted WebSocket tunnel (`wss://`). That means **the operator of the relay you connect to can observe HTTP traffic passing through it** (paths, headers, tokens, audio bytes), just as a reverse proxy or Cloudflare Tunnel can.
- **No slug hijacking.** Your server generates a local Ed25519 keypair (`relay-identity.pem` in the desktop app, `relay.key` in `squirmy-relay connect`). Claiming a slug binds it permanently to your public key in the relay's registry. Every tunnel reconnect requires a signed challenge-response (`squirmy-relay-auth-v1`) over a fresh 32-byte nonce, so nobody else can take over your subdomain even if they know your registration token.
- **Real client IPs and rate limits work.** The relay sets `X-Forwarded-For`, `X-Real-IP`, `X-Forwarded-Host` and `X-Forwarded-Proto` on every proxied request. The desktop app automatically sets `TRUST_PROXY=loopback` (and `PUBLIC_URL=https://<slug>.<domain>`) when the relay is enabled, so Squirmy's login lockout, audit logs and `Secure` cookies work accurately without trusting arbitrary network peers.
- **Full control when self-hosted.** If you do not want a third-party relay terminating TLS for your library, deploy your own `squirmy-relay` on any small VPS you control and point the desktop app or sidecar at your own relay URL.

## Enabling relay in the desktop app

In the [Desktop app](./desktop.md), open **Admin → Connect & remote** inside Squirmy (or choose **Connect & Remote Access…** from the system tray menu):

1. Enter the **Relay Server URL** (for example `https://relay.example.com`). There is no default relay. The address must start with `https://` unless the relay runs on the same computer.
2. Optionally choose an **Address Slug** (3 to 42 lowercase letters, digits or hyphens, e.g. `my-music`). Leave it blank to receive a random readable slug such as `amber-vinyl-k7m2`.
3. If the relay requires one (`RELAY_REGISTRATION_MODE=token`), enter the **Invite / Registration Token**.
4. Click **Claim & Connect**.

The tray supervisor registers the slug with your server's Ed25519 public key, saves the resulting `PUBLIC_URL`, sets `TRUST_PROXY=loopback`, restarts Squirmy asynchronously if `PUBLIC_URL` changed, and brings up the tunnel. **Admin → Connect & remote** updates with your new `https://<slug>.<domain>` QR code.

The tray reports credentials rejected by the relay as `400` and relay connection failures as `502`.

From **Admin → Connect & remote** you can also toggle the tunnel on or off without losing your claimed slug, force an immediate reconnect, view live stream and byte counters, or click **Rotate identity key** to generate a new Ed25519 keypair (rotating the key requires claiming a new slug).

## Using `squirmy-relay connect` with Docker

If you run Squirmy in Docker instead of the desktop app, run `squirmy-relay connect` as a sidecar container alongside your `app` service. **Admin → Connect & remote** works on Docker and standalone installs too: it shows scannable QR codes for your local (`localhost`), LAN IPv4 and `PUBLIC_URL` addresses along with Bonjour discovery status (only the built-in relay controls are specific to the desktop app).

Add a `relay` service to `compose.yaml` (using the multi-arch `ghcr.io/isaacthoman/squirmy-relay` image) and set `PUBLIC_URL` and `TRUST_PROXY` on `app`:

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

On first start, `squirmy-relay connect` generates `/data/relay.key` (Ed25519 private key, `0600`), registers the slug, saves `/data/slug.json`, and logs the assigned `publicUrl`. Keep the `squirmy_relay_state` volume persistent so the sidecar keeps the same key and slug across restarts. If you run `squirmy-relay connect` directly on the same host (not in a separate container), set `RELAY_TARGET=http://127.0.0.1:4747` and `TRUST_PROXY=loopback`.

### `squirmy-relay connect` flags and environment variables

| Flag | Environment variable | Default | Description |
|---|---|---|---|
| `--relay` | `RELAY_URL` | none, required | Relay server base URL, e.g. `https://relay.example.com`. Plain `http://` is refused unless the relay is on the same machine (`localhost` or a loopback address). |
| `--target` | `RELAY_TARGET` | `http://127.0.0.1:4747` | Local Squirmy server URL (`http://` or `https://`). |
| `--state` | `RELAY_STATE_DIR` | `./relay-state` | Directory storing `relay.key` and `slug.json`. |
| `--slug` | `RELAY_SLUG` | unset (random) | Preferred subdomain slug (3–42 lowercase alphanumeric or hyphens). |
| `--token` | `RELAY_TOKEN` | unset | Registration token when the relay uses `token` mode. |

## Self-hosting `apps/relay`

`squirmy-relay` is a single static Go binary with a pure-Go embedded registry (`bbolt` at `<data-dir>/registry.db`), published as `ghcr.io/isaacthoman/squirmy-relay` for `linux/amd64` and `linux/arm64`. You can run it on any modest VPS with a public IP.

### 1. Wildcard DNS

Create `A` (and `AAAA` if you have IPv6) records pointing both the base domain and its wildcard subdomain to your relay host:

```text
relay.example.com      A  203.0.113.10
*.relay.example.com    A  203.0.113.10
```

Requests to `relay.example.com` hit the relay control API (`/v1/health`, `/v1/register`, `/v1/tunnel`, `/v1/admin/*`). Requests to `<slug>.relay.example.com` are proxied to the matching tunnel.

### 2. TLS and deployment

You have two options for wildcard TLS:

#### Behind Caddy or Traefik (recommended)

Run `squirmy-relay serve` on loopback HTTP (`:8080`) with `RELAY_BEHIND_PROXY=true`, and let a reverse proxy terminate wildcard TLS via ACME DNS-01. A ready-to-use Compose file is in `apps/relay/compose.yaml`:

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

Example Caddyfile (using a Caddy build with your DNS provider module for wildcard certificates):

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

Setting `flush_interval -1` ensures live audio transcodes stream immediately without proxy buffering.

#### Direct TLS (no reverse proxy)

If you already obtain a wildcard certificate (for example with `certbot` DNS-01), pass `RELAY_TLS_CERT` and `RELAY_TLS_KEY` directly to `squirmy-relay serve`. When both are set, `RELAY_LISTEN_ADDR` defaults to `:443` and `RELAY_BEHIND_PROXY` should remain `false`.

#### Building the Go binary directly

```sh
cd apps/relay
CGO_ENABLED=0 go build -trimpath -o squirmy-relay ./cmd/squirmy-relay
RELAY_BASE_DOMAIN=relay.example.com \
RELAY_REGISTRATION_TOKEN=$(openssl rand -hex 24) \
./squirmy-relay serve
```

### 3. Registration modes

`RELAY_REGISTRATION_MODE` controls who can claim new slugs:

| Mode | Configuration | Who can register |
|---|---|---|
| `token` (default) | `RELAY_REGISTRATION_TOKEN=<secret>` | Anyone presenting the shared secret token. Best for private or friends-and-family relays. |
| `allowlist` | `RELAY_ALLOWLIST_KEYS=<pub1>,<pub2>` | Only servers whose base64 Ed25519 public key is listed. No shared secret is sent over the wire. |
| `open` | *(none)* | Anyone, bounded by `RELAY_REGISTER_RATE_PER_HOUR`, `RELAY_MAX_TUNNELS` and `RELAY_IDLE_TTL_DAYS`. Suitable for public relays. |

Once a slug is registered, reconnecting does **not** require the registration token again — only a valid Ed25519 signature from the owning key.

### 4. All `squirmy-relay serve` options

Every setting can be passed as an environment variable or a CLI flag (flags override environment variables):

| Flag | Environment variable | Default | Description |
|---|---|---|---|
| `--base-domain` | `RELAY_BASE_DOMAIN` | none, required | Bare base hostname without scheme or port, e.g. `relay.example.com`. |
| `--public-scheme` | `RELAY_PUBLIC_SCHEME` | `https` | Public scheme returned in `publicUrl` (`https` or `http`). |
| `--listen` | `RELAY_LISTEN_ADDR` | `:8080` (`:443` with direct TLS) | Address to listen on. |
| `--tls-cert` | `RELAY_TLS_CERT` | unset | Path to wildcard TLS certificate for direct TLS. Must be paired with `RELAY_TLS_KEY`. |
| `--tls-key` | `RELAY_TLS_KEY` | unset | Path to wildcard TLS private key for direct TLS. |
| `--behind-proxy` | `RELAY_BEHIND_PROXY` | `false` | Trust client IP headers from an upstream TLS terminator (`X-Forwarded-For`, `X-Real-IP`, or `RELAY_CLIENT_IP_HEADER`). |
| `--client-ip-header` | `RELAY_CLIENT_IP_HEADER` | unset | Specific header to read the client IP from when `RELAY_BEHIND_PROXY=true` (e.g. `CF-Connecting-IP`). |
| `--registration-mode` | `RELAY_REGISTRATION_MODE` | `token` | `token`, `allowlist` or `open`. |
| `--registration-token` | `RELAY_REGISTRATION_TOKEN` | unset | Shared token required when `RELAY_REGISTRATION_MODE=token`. |
| `--allowlist-keys` | `RELAY_ALLOWLIST_KEYS` | unset | Comma-separated base64 Ed25519 public keys when `RELAY_REGISTRATION_MODE=allowlist`. |
| `--data-dir` | `RELAY_DATA_DIR` | `./relay-data` (image: `/data`) | Directory for `registry.db`. |
| `--admin-token` | `RELAY_ADMIN_TOKEN` | unset | Bearer token enabling `/v1/admin/*` endpoints. Disabled when empty. |
| `--max-streams-per-tunnel` | `RELAY_MAX_STREAMS_PER_TUNNEL` | `64` | Maximum concurrent HTTP/WebSocket streams per connected tunnel. Excess requests return `503` with `Retry-After: 1`. |
| `--max-bytes-per-second` | `RELAY_MAX_BYTES_PER_SECOND` | `0` (unlimited) | Per-tunnel bandwidth cap in bytes per second. |
| `--register-rate-per-hour` | `RELAY_REGISTER_RATE_PER_HOUR` | `10` | Per-IP sliding-window limit on `POST /v1/register` requests per hour. |
| `--idle-ttl-days` | `RELAY_IDLE_TTL_DAYS` | `0` (disabled) | In `open` mode, an hourly sweep expires offline slugs whose `lastSeenAt` is older than this many days. An expired slug stops routing and no longer counts toward `RELAY_MAX_TUNNELS`, but the name stays bound to its key: only the same server can register it again, because the old server's apps still send their sign-in tokens to that address. |
| `--max-tunnels` | `RELAY_MAX_TUNNELS` | `0` (unlimited) | Global cap on registered slugs. New registrations receive `503 relay_full` once reached. |

### 5. Operational and public-relay settings

For a public or multi-user relay, combine these settings to keep resource use bounded:

```sh
RELAY_REGISTRATION_MODE=open
RELAY_MAX_STREAMS_PER_TUNNEL=64
RELAY_MAX_BYTES_PER_SECOND=5242880   # 5 MiB/s per tunnel
RELAY_REGISTER_RATE_PER_HOUR=10
RELAY_IDLE_TTL_DAYS=30
RELAY_MAX_TUNNELS=500
RELAY_ADMIN_TOKEN=<long-random-token>
```

Reserved slugs (`www`, `api`, `relay`, `admin`, `status`, `health`, `docs`, `mail`, `ftp`, `ns1`, `ns2`, `static`, `cdn`) are always rejected during registration.

### 6. Admin API (`/v1/admin/*`)

When `RELAY_ADMIN_TOKEN` is set, the control host exposes management endpoints authenticated with `Authorization: Bearer <RELAY_ADMIN_TOKEN>`:

| Method & path | What it does |
|---|---|
| `GET /v1/admin/tunnels` | Lists all registered slugs with public key, connection state, `connectedAt`, `createdAt`, `lastSeenAt`, `banned` status, `activeStreams`, `bytesIn` and `bytesOut`. |
| `GET /v1/admin/metrics` | Returns global counts: `activeTunnels`, `registeredSlugs`, `bannedSlugs`, `activeStreams`, `totalBytesIn`, `totalBytesOut` and `uptimeSeconds`. |
| `POST /v1/admin/tunnels/:slug/ban` | Bans a slug (optional JSON body `{"reason":"..."}`) and disconnects any active session immediately. |
| `DELETE /v1/admin/tunnels/:slug/ban` | Unbans a previously banned slug. |
| `DELETE /v1/admin/tunnels/:slug` | Deletes a slug from `registry.db` and disconnects any active session. The name becomes free for any key, so apps that still use the old address would send their sign-in tokens to whoever claims it next. To stop a slug for good, ban it instead. |

Example:

```sh
curl -H "Authorization: Bearer $RELAY_ADMIN_TOKEN" \
  https://relay.example.com/v1/admin/metrics
```

The unauthenticated `GET /v1/health` endpoint returns `{"status":"ok","activeTunnels":<n>}` and is what the container's `squirmy-relay healthcheck` command probes.

## Next steps

- Run Squirmy without Docker: [Desktop app](./desktop.md).
- Wire protocol and multiplexing internals: [Tray app and relay](../tray-and-relay.md).
