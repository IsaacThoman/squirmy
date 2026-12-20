---
description: Set up HTTPS for Squirmy with Caddy, nginx, Traefik, Cloudflare Tunnel, or Coolify. Check that streaming, uploads, and live updates work.
---

# HTTPS and reverse proxies

Put Squirmy on an HTTPS address such as `https://music.example.com` behind Caddy, nginx, Traefik, Cloudflare Tunnel, or Coolify with live updates, uploads, and audio streaming working reliably.

## Proxy requirements

Squirmy serves the web app, API (`/api`), Subsonic API (`/rest`), and realtime sockets (`/socket.io`) from port `4747`. **Serve it at the root of its own hostname**—subpath mounts such as `/squirmy` are not supported.

| Traffic | Required proxy behavior |
|---|---|
| `/socket.io` | **WebSocket upgrades.** Powers live playback state and device control; without it, the web app stays stuck on "Reconnecting to the server…". |
| `/api/v1/imports/…/files`, `/api/v1/acquisition/deliveries/…` | **Large, unbuffered request bodies.** Imports allow 4 GiB per file by default (acquisition deliveries default to 500 MiB). |
| `/api/v1/stream/…`, `/rest/stream` | **Range requests (`206`) and unbuffered responses.** Pass `Range` untouched for seeking, and stream transcodes without buffering so playback starts immediately. |
| All requests | **Forwarded headers:** `X-Forwarded-For`, `X-Forwarded-Proto`, and `X-Forwarded-Host`. |

Squirmy compresses its own API and web responses (never audio, images, or ranged streams). Keep `ETag` and `If-None-Match` intact and never cache private API responses in a shared cache. Artwork under `/api/v1/art/…` is immutable and safe for CDNs to cache.

## 1. Configure Squirmy

Add these to `.env` next to `compose.yaml` (or under `app.environment`):

```sh
PUBLIC_URL=https://music.example.com
TRUST_PROXY=true
```

`TRUST_PROXY=true` works for a single proxy on the same host or private network. If you put Cloudflare Tunnel in front of a proxy, also configure `CLIENT_IP_HEADER` (see [Cloudflare Tunnel](#cloudflare-tunnel)).

::: warning Restrict direct access to port 4747
Whenever `TRUST_PROXY` is enabled, port `4747` must only be reachable by your proxy. Docker's published ports often forward internet traffic from the Docker bridge IP (and bypass host firewalls like `ufw`), which would let outside clients spoof `X-Forwarded-*` headers.
:::

Bind port `4747` to localhost (`SQUIRMY_PORT=127.0.0.1:4747` in `.env`, or in `compose.yaml`):

```yaml
    ports:
      - "127.0.0.1:4747:4747"
```

If your proxy runs in the same Compose project, remove `ports:` from `app` and proxy to `app:4747`. Apply changes with `docker compose up -d`.

## 2. Configure your proxy

### Caddy

Caddy handles TLS, WebSockets, Range requests, and large bodies automatically; add `flush_interval -1` for unbuffered live transcodes:

```text
music.example.com {
	reverse_proxy 127.0.0.1:4747 {
		# Send transcoded audio as it is encoded.
		flush_interval -1
	}
}
```

Use `app:4747` instead of `127.0.0.1:4747` when Caddy shares the Compose network.

### nginx

nginx requires explicit WebSocket headers, no body size limit, and disabled buffering:

```nginx
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}

server {
    listen 443 ssl;
    http2 on;
    server_name music.example.com;

    ssl_certificate     /etc/letsencrypt/live/music.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/music.example.com/privkey.pem;

    # Uploads: no size limit here; Squirmy enforces its own.
    client_max_body_size 0;

    location / {
        proxy_pass http://127.0.0.1:4747;
        proxy_http_version 1.1;

        proxy_set_header Host              $host;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Host  $host;

        # /socket.io
        proxy_set_header Upgrade    $http_upgrade;
        proxy_set_header Connection $connection_upgrade;

        # Stream uploads to Squirmy and audio to the client as it arrives.
        proxy_request_buffering off;
        proxy_buffering off;

        # Long uploads and long-lived sockets.
        proxy_read_timeout 1h;
        proxy_send_timeout 1h;
    }
}

server {
    listen 80;
    server_name music.example.com;
    return 301 https://$host$request_uri;
}
```

Run `nginx -t` before reloading. With nginx's default 1 MB `client_max_body_size`, uploads fail with `413`. *(Note: the Caddy and Traefik configs here were tested against a running server; this nginx config has not been run directly.)*

### Traefik

With Traefik in the same Compose project using the Docker provider, remove `ports:` from `app` and add labels:

```yaml
services:
  app:
    labels:
      - traefik.enable=true
      - traefik.http.routers.squirmy.rule=Host(`music.example.com`)
      - traefik.http.routers.squirmy.entrypoints=websecure
      - traefik.http.routers.squirmy.tls.certresolver=letsencrypt
      - traefik.http.services.squirmy.loadbalancer.server.port=4747
```

Traefik passes WebSockets, Range requests, and streams through by default, and you should not add buffering middleware. However, Traefik v3 enforces a 60-second read timeout that cuts off large uploads on slow links—disable it on the entry point:

```yaml
command:
  - --entrypoints.websecure.address=:443
  - --entrypoints.websecure.transport.respondingTimeouts.readTimeout=0
```

### Cloudflare Tunnel

When requests pass through Cloudflare → `cloudflared` → your proxy (or directly to Squirmy), set:

```sh
PUBLIC_URL=https://music.example.com
TRUST_PROXY=true
CLIENT_IP_HEADER=CF-Connecting-IP
```

`PUBLIC_URL` ensures session cookies stay marked `Secure` even when `cloudflared` connects to your proxy over plain HTTP. Without `CLIENT_IP_HEADER`, every visitor appears to come from `cloudflared` and shares one sign-in rate limit.

::: warning Protect `CF-Connecting-IP` from spoofing
Only set `CLIENT_IP_HEADER=CF-Connecting-IP` if nobody can reach your proxy for this hostname without going through Cloudflare. If your proxy also answers on public ports 80/443 for this hostname, firewall it to Cloudflare IPs, or omit `CLIENT_IP_HEADER` and use `TRUST_PROXY=2` with your proxy configured to trust `cloudflared`'s forwarded headers.
:::

If Cloudflare Web Analytics automatic setup is enabled for the hostname, Squirmy's strict Content-Security-Policy (`script-src 'self'`) blocks its injected beacon in browser DevTools; disable automatic Web Analytics injection for your Squirmy hostname in Cloudflare to silence the warning.

## Deploying on Coolify

On [Coolify](https://coolify.io), **run PostgreSQL as a separate database resource** and deploy Squirmy as an Application against it rather than deploying the bundled `compose.yaml` stack. Bundled Compose stacks recreate PostgreSQL whenever its generated config changes, causing database downtime and risking crash recovery (which wipes unlogged tables such as an in-progress search index build) if shutdown exceeds Docker's 10-second stop timeout. Keep one Squirmy API instance running at a time, since playback sessions and device connections live in process memory.

### Set up on Coolify

1. **Create PostgreSQL:** in the same project and environment, choose **+ New → Database → PostgreSQL** (PostgreSQL 15+, 17 recommended; includes `pg_trgm`). Set the username, password, and database name (e.g., `squirmy`) and start it.
2. **Deploy Squirmy as an Application:** use the `ghcr.io/isaacthoman/squirmy:latest` image (or the repo's `Dockerfile`). Mount your music folder and `/data`, and configure the environment variables from `compose.yaml` with:
   - `DATABASE_URL` set to the database's **Postgres URL (internal)** shown in Coolify
   - `PUBLIC_URL` set to your public `https://` origin
   - `TRUST_PROXY=true` (add `CLIENT_IP_HEADER=CF-Connecting-IP` only if routed through a Cloudflare Tunnel with no direct public access to Traefik for this hostname)
   Set **Ports Exposes** to `4747`, leave **Ports Mappings** empty, and assign your domain to the application. *(If you instead keep a Compose resource for `app` alone, remove its `postgres` service and `depends_on`, and enable **Connect to Predefined Network**.)*
3. **Keep a 30s+ stop grace period** (**Advanced → Operations**, `30` by default) so running jobs checkpoint cleanly on deploy.

### Migrating an existing Coolify Compose install

Stop Squirmy (keeping the old Postgres container running) until the migration finishes so no plays or library edits are lost:

1. **Dump** the old database on the Coolify host (find its container name with `docker ps`, starting with `postgres-`):

   ```sh
   DUMP="squirmy-$(date +%F).dump"
   docker exec "$OLD_DB_CONTAINER" pg_dump -U squirmy -d squirmy -Fc > "$DUMP"
   ```

2. **Create and start** the new PostgreSQL resource (step 1 above) and leave it empty—do not point Squirmy at it yet.
3. **Restore** into the new container (find its name with `docker ps`):

   ```sh
   docker exec -i "$NEW_DB_CONTAINER" pg_restore -U squirmy -d squirmy --no-owner --exit-on-error < "$DUMP"
   ```

4. **Switch `DATABASE_URL`** to the new internal Postgres URL, remove the old `postgres` service, keep the app's `/data` volume (`secret.key` and artwork), and **redeploy**.
5. Verify `https://<your-domain>/ready` and **Admin → Library**, then delete the old database volume once satisfied.

## `TRUST_PROXY` reference

`TRUST_PROXY` controls which upstream peers Squirmy trusts for `X-Forwarded-For` (rate limits; IPv6 is counted per `/64`), `X-Forwarded-Proto` (HTTPS cookies and links), and `X-Forwarded-Host`:

| Value | Trusts | Best for |
|---|---|---|
| `false` *(default)* | Nobody | Direct access with no proxy |
| `true` | 1 proxy on loopback or private ranges (`127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `100.64.0.0/10`, link-local, `::1`, `fc00::/7`) | Caddy, nginx, or Traefik on the same host, Compose network, LAN, or tailnet |
| Number (e.g., `2`) | That many proxy hops from any address | Proxy chains (e.g., Cloudflare Tunnel → Caddy trusting `cloudflared`), with port `4747` unreachable directly |
| IP / CIDR list | Specific peers (e.g., `127.0.0.1,172.16.0.0/12`; also accepts `loopback`, `linklocal`, `uniquelocal`, `private`) | Known proxy IPs, including proxies on public IPv4 or global IPv6 addresses |

Setting `CLIENT_IP_HEADER` while `TRUST_PROXY=false` prevents Squirmy from starting.

## Verify HTTPS and apps

Test from another machine:

```sh
curl https://music.example.com/ready
```

Then open the web app, play a track, and confirm in browser DevTools that `/socket.io` upgrades with HTTP `101`.

- **Web app:** works over HTTP or HTTPS, though HTTP sends credentials unencrypted.
- **iOS app:** tries `https://` first when no scheme is entered; warns on public plain HTTP and prompts once for Local Network permission on LAN addresses.
- **Subsonic clients:** many pass credentials or hashes in query parameters—always use HTTPS over the internet.
