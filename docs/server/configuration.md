---
description: Configure Squirmy with environment variables and admin settings. Find defaults, adjust background maintenance, and run the worker separately.
---

# Configuration

Squirmy is configured in three places:

- **Docker Compose `.env` variables** control host mounts, published ports, and pass-through values used by `compose.yaml`.
- **Server environment variables** are read once at startup (database connection, data directory, public URL, proxy trust, process role). Recreate the container with `docker compose up -d` after changing them.
- **Admin server settings** live in PostgreSQL under **Admin → Server settings** (and **Admin → Sharing**). Changes save and take effect immediately without a restart.

## The settings most servers need

| Variable | Why it matters |
|---|---|
| `PUBLIC_URL` | External origin users visit, such as `https://music.example.com`. Required behind a reverse proxy or custom hostname for [passkeys](./authentication.md) (needs `https://`), Last.fm sign-in callbacks, Subsonic artwork links, and acquisition delivery URLs. |
| `TRUST_PROXY` | Set to `true` when one reverse proxy on the same host or private network forwards `X-Forwarded-*` headers. Behind Cloudflare Tunnel, also set `CLIENT_IP_HEADER=CF-Connecting-IP`. See [Reverse proxies](./reverse-proxy.md). |
| `SQUIRMY_DATA_DIR` | Directory for artwork, transcodes, upload staging, and the generated `secret.key` (`/data` in Docker). Back up critical parts; see [Backup](./backup.md). |
| `SQUIRMY_ROLE` | `all` (default) runs HTTP and background jobs in one process; `api` and `worker` split them for busy installs. |

## Environment variables

### Docker Compose `.env` inputs

`compose.yaml` reads these variables from `.env` (or your shell):

| Variable | Default | Purpose |
|---|---|---|
| `MUSIC_DIR` | `./music` | Host folder bind-mounted to `/music`. |
| `POSTGRES_PASSWORD` | `squirmy` | Database password (applied only when the Postgres volume is first initialized). |
| `SQUIRMY_PORT` | `4747` | Host port mapped to the container. |
| `PUBLIC_URL`, `TRUST_PROXY`, `CLIENT_IP_HEADER`, `SQUIRMY_LAN_DISCOVERY` | See below | Passed through directly to the `app` service. |

To pass any additional server variable in Docker, add it under `environment:` on the `app` service:

```yaml
services:
  app:
    environment:
      LOG_LEVEL: debug
```

### Server environment variables

| Variable | Default | Description |
|---|---|---|
| `DATABASE_URL` | Required | PostgreSQL 15+ connection string with `pg_trgm` available (created by migrations). Compose sets `postgres://squirmy:<POSTGRES_PASSWORD>@postgres:5432/squirmy`. |
| `PORT` | `4747` | HTTP port inside the container (use `SQUIRMY_PORT` in `.env` to change the host port). |
| `HOST` | `0.0.0.0` | Listen address. |
| `PUBLIC_URL` | Unset | Public origin without a trailing path (for example `https://music.example.com`). Must be a valid URL when set; empty means unset. An `https://` origin marks session cookies `Secure` and enables passkeys for that host. |
| `TRUST_PROXY` | `false` | Trusted proxy configuration for `X-Forwarded-For`, `X-Forwarded-Proto`, and `X-Forwarded-Host`: `false`; `true` (one local/private proxy); an integer hop count (such as `2`); or a comma-separated list of IPs, CIDRs, and `loopback`, `linklocal`, `uniquelocal`, `private`. Invalid values halt startup. See [Reverse proxies](./reverse-proxy.md). |
| `CLIENT_IP_HEADER` | Unset | Header set by the outermost proxy with the client IP (for example `CF-Connecting-IP`). Accepted only from a trusted proxy and only if it holds a single IP. Halts startup if set with `TRUST_PROXY=false`. |
| `SQUIRMY_LAN_DISCOVERY` | Off | Set to `true` to advertise the direct HTTP port over Bonjour for Apple TV LAN discovery (see [Authentication](./authentication.md)). |
| `SQUIRMY_MUSIC_ORIGINS` | Unset | Comma-separated origins allowed in the web app's CSP for connecting directly to [other music servers](../other-music-servers.md) (OpenSubsonic, Jellyfin, Plex, Emby; include `https://plex.tv` for Link with Plex). |
| `SQUIRMY_IOS_APP_CLIP_BRIDGE_URL` | Unset | Optional HTTPS launch host (such as `https://jam.squirmy.fm`) wrapping public HTTPS [Listen together](./playback.md#ios-app-clip) links for a shared iOS App Clip. Ignored when `SQUIRMY_IOS_APP_CLIP_PARENT_ID` is set or on plain HTTP/local hosts. |
| `SQUIRMY_IOS_APP_CLIP_PARENT_ID` | Unset | Signed parent Apple application identifier (with App ID prefix) to serve the association file for a direct [Listen together App Clip](./playback.md#ios-app-clip). |
| `SQUIRMY_IOS_APP_STORE_ID` | Unset | Numeric App Store ID of the full iOS app; set alongside `SQUIRMY_IOS_APP_CLIP_PARENT_ID` to show an App Clip banner on guest links. |
| `SQUIRMY_DATA_DIR` | `./data` (image: `/data`) | Data directory for artwork, transcodes, staging, and `secret.key`. |
| `SQUIRMY_SECRET` | Unset | Root secret (at least 16 characters) for signing stream URLs and encrypting stored credentials. If unset, generated on first start in `<data>/secret.key`. **Warning:** Do not set or change this on an existing server—stored app passwords, API keys, provider secrets, and scrobbling links will become unreadable. |
| `SQUIRMY_ROLE` | `all` | Process role: `all`, `api`, or `worker`. |
| `SQUIRMY_LIBRARY_PATHS` | Unset (compose: `/music`) | Comma-separated absolute paths added on startup as **read-only**, watched library folders. Skips missing or overlapping paths; removing a path does not delete the folder from the library, and existing folders keep their current mode. |
| `SQUIRMY_MANAGED_LIBRARY_PATHS` | Unset | Same as `SQUIRMY_LIBRARY_PATHS`, but added as writable **managed** folders (see [Add and organize music](./adding-music.md)). Takes precedence if a path appears in both variables; existing folders keep their current mode. |
| `SQUIRMY_INBOX_PATH` | Unset | Fallback inbox folder watched for imports when the `inboxPath` server setting is unset (see [Add and organize music](./adding-music.md)). |
| `SQUIRMY_WEB_DIST` | Unset (image: `/app/apps/web/dist`) | Directory containing the built web app; without it, API, Subsonic, and realtime endpoints still run. |
| `SQUIRMY_READ_CACHE_MB` | `64` | Memory cap (MiB) for the API process's per-user read cache (Home, library lists, album/artist/playlist pages; invalidated on changes, max 5-minute TTL). `0` disables caching. |
| `SQUIRMY_ADMIN_PASSWORD_LOGIN` | Unset | Recovery switch: set to `true` to temporarily re-enable password sign-in for admins only if SSO locks you out (see [Authentication](./authentication.md)). Remove once SSO works. |
| `SQUIRMY_DB_POOL_SIZE` | `10` | Query connection pool size per process (`2`–`200`). Background jobs add 6 connections plus 1 lock connection per process; keep total connections below PostgreSQL's `max_connections` (default `100`). |
| `LOG_LEVEL` | `info` | `fatal`, `error`, `warn`, `info`, `debug`, `trace`, or `silent`. |
| `FFMPEG_PATH` | `ffmpeg` | Path to `ffmpeg` (invoked with local-file protocol/format whitelists). |
| `FFPROBE_PATH` | `ffprobe` | Path to `ffprobe` (invoked with the same whitelists). |
| `FPCALC_PATH` | `fpcalc` | Path to Chromaprint `fpcalc` for AcoustID fingerprinting. |
| `SQUIRMY_VERSION` | Unset (image: build arg) | Version reported in the UI, Subsonic responses, and outbound metadata User-Agent. |

## Server settings

Configure these live in **Admin → Server settings** (and **Admin → Sharing**). API keys and secrets are encrypted at rest and displayed only as **Set** or **Not set**. Acquisition policy settings are configured separately in **Admin → Providers** (see [Acquisition providers](./acquisition.md)).

| Section | Setting | Key | Default | Effect |
|---|---|---|---|---|
| **General** | Server name | `serverName` | `Squirmy` | Displayed on web and mobile connect/sign-in screens. |
| | Wantlist | `wantlistEnabled` | Off | Enables per-user wantlists for unavailable music ([Your library](./library.md)). Turning off preserves existing wants. |
| | File downloads | `fileDownloads` | `off` | `off`, `admins`, or `all`: who can download original audio files from the web app (mobile offline downloads always work). |
| **Sharing** (**Admin → Sharing**) | Share links | `sharingEnabled` | On | Allows public share links for albums, playlists, and songs ([Share links](../use/sharing.md)). |
| | What a shared page plays | `sharePlayback` | `previews` | `previews` (30-second), `full`, or `off`. |
| **Accounts** | New accounts | `newAccounts` | `approval` | `approval`, `open`, or `off` for sign-ups and SSO ([Users and access](./users.md)). |
| | Message while waiting | `pendingMessage` | Short note | Shown to accounts awaiting admin approval. |
| | Let people delete their accounts | `accountDeletionEnabled` | On | When off, only admins can delete accounts. |
| **Single sign-on** | Issuer URL, Client ID, Client secret | `ssoIssuerUrl`, `ssoClientId`, `ssoClientSecret` | Unset | OpenID Connect provider credentials ([Authentication](./authentication.md)). |
| | Button name | `ssoName` | `Single sign-on` | Label shown on **Sign in with …**. |
| | Scopes | `ssoScopes` | `openid profile email` | OIDC scopes (must include `openid`). |
| | Username / Groups claim | `ssoUsernameClaim`, `ssoGroupsClaim` | `preferred_username`, `groups` | Claims mapped to new usernames and group checks. |
| | Allowed groups | `ssoAllowedGroups` | Empty | Restricts SSO login to listed groups (empty allows all provider users). |
| | Offer single sign-on | `ssoEnabled` | Off | Shows SSO sign-in and account linking. |
| | Turn off password sign-in | `passwordLoginDisabled` | Off | Restricts login to SSO and passkeys. |
| **Metadata sources** | MusicBrainz | `musicBrainzEnabled` | On | Album identification and discographies ([Metadata and privacy](./metadata-and-privacy.md)). |
| | MusicBrainz server | `musicBrainzBaseUrl` | `https://musicbrainz.org` | Full `http://` or `https://` URL; custom mirrors bypass the 1.1s rate limit. |
| | Cover Art Archive | `coverArtArchiveEnabled` | On | Album cover lookups. |
| | Deezer | `deezerEnabled` | On | Catalog search, artist images, top songs, cover fallback. |
| | Wikidata and Wikipedia | `wikidataEnabled` | On | Artist photos, biographies, album descriptions. |
| | LRCLIB | `lrclibEnabled` | On | Synced lyrics fallback. |
| **API keys** | ListenBrainz | `listenBrainzToken` | Unset | Server token for top songs, popularity, and similar artists. |
| | AcoustID | `acoustIdKey` | Unset | Fingerprint matching for unidentified files. |
| | fanart.tv | `fanartKey` | Unset | Higher-quality artist images. |
| | Last.fm | `lastFmKey`, `lastFmSecret` | Unset | Enables user Last.fm scrobbling ([Integrations](./integrations.md)). |
| **Matching** | Accept matches automatically above | `matchAutoAcceptScore` | `90%` | Auto-accept threshold; scores from 50% up to this value enter the review queue ([Your library](./library.md)). |
| **Library** | Keep missing files for | `missingFileGraceDays` | `14` days | Grace period (`0`–`365`) before vanished files are pruned. |
| | Check file health every | `fileHealthIntervalDays` | `7` days | Days (`0`–`365`) between automatic integrity checks (`0` for manual only). |
| | Sonic analysis | `sonicAnalysisEnabled` | On | Local background tempo, key, energy, and timbre analysis ([Playback and devices](./playback.md)). |
| **Imports** | Import into | `importRootId` | Unset | Target managed folder for uploads and inbox imports (automatic when only one managed folder exists). |
| | Inbox folder | `inboxPath` | Unset | Dedicated inbox path; overrides `SQUIRMY_INBOX_PATH` ([Add and organize music](./adding-music.md)). |
| | Largest file | `importMaxFileBytes` | `4 GiB` | Maximum single file or `.zip` archive (up to `16 GiB`). |
| | Largest import | `importMaxBytes` | `64 GiB` | Maximum total import size including extracted archive contents. |
| | Uploads at once | `importMaxActivePerUser` | `3` | Concurrent uploads per non-admin member (configured via API). |
| **Transcoding** | Transcode cache | `transcodeCacheMaxBytes` | `10 GiB` | Disk cap for cached transcoded streams ([Playback and devices](./playback.md)). |

## Splitting the API and the worker

By default (`SQUIRMY_ROLE=all`), one process handles HTTP traffic and background jobs. On busy servers, you can split them:

- Run **exactly one** `api` process—playback sessions live in the API process's memory, so multiple API processes would fall out of sync.
- Run one or more `worker` processes. Workers expose no HTTP port and handle file watching, the inbox, scans, metadata enrichment, loudness, sonic analysis, and imports.
- Every process must share the **same** `DATABASE_URL`, **data folder** (`SQUIRMY_DATA_DIR`), **music mounts**, **root secret** (via shared `<data>/secret.key` or identical `SQUIRMY_SECRET`), and **`PUBLIC_URL`**.
- Keep `SQUIRMY_LIBRARY_PATHS` and `SQUIRMY_MANAGED_LIBRARY_PATHS` on the `app` service so only one process registers startup folders.

Example `compose.yaml` addition:

```yaml
services:
  app:
    environment:
      SQUIRMY_ROLE: api

  worker:
    image: ghcr.io/isaacthoman/squirmy:latest
    build: .
    restart: unless-stopped
    depends_on:
      postgres:
        condition: service_healthy
    environment:
      DATABASE_URL: postgres://squirmy:${POSTGRES_PASSWORD:-squirmy}@postgres:5432/squirmy
      SQUIRMY_ROLE: worker
      PUBLIC_URL: ${PUBLIC_URL:-}
    volumes:
      - type: bind
        source: ${MUSIC_DIR:-./music}
        target: /music
        bind:
          create_host_path: true
      - squirmy_data:/data
    # Allow running jobs to checkpoint cleanly before SIGKILL.
    stop_grace_period: 30s
    # Disable the image's HTTP /ready health check on workers.
    healthcheck:
      disable: true
```

## Background maintenance

Squirmy automatically schedules routine background maintenance—including nightly library scans, identification/loudness/sonic analysis retries, missing-file and cache cleanups, file health checks, daily Home mixes, scrobbling, and expired share cleanup—with no extra setup required. Monitor active queues and failed jobs in **Admin → Jobs**.
