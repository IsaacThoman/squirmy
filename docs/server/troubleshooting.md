---
description: Find Squirmy logs and check server health. Fix startup errors, missing albums and artwork, failed uploads, and playback stalls.
---

# Troubleshooting

Diagnose and fix common Squirmy issues. Start with server logs, health endpoints, and **Admin → Jobs**—most problems show their cause right away.

## First checks: logs, health, and jobs

**Logs:** **Admin → Logs** shows what the server printed since it last started, with credentials removed. For a server that does not start, or for older output, use:

```sh
docker compose logs -f app
```

For more detail, set `LOG_LEVEL: debug` under `app.environment` in `compose.yaml` and run `docker compose up -d`. Valid levels: `fatal`, `error`, `warn`, `info` *(default)*, `debug`, `trace`, and `silent`. *(In the desktop app, **Admin → Logs** also exports a redacted diagnostics archive.)*

**Health and version checks:**
- `curl http://localhost:4747/health` — answers as soon as the Node process is running.
- `curl http://localhost:4747/ready` — verifies database connectivity (`503` when unreachable). Docker's health check probes `/ready`, so `docker compose ps` shows `(healthy)` once migrations finish and `(unhealthy)` after repeated failures (`docker inspect <container>` shows `State.Health`).
- `curl http://localhost:4747/api/v1/setup/status` — returns `version` (release tag or `dev`).

**Checking Admin → Jobs:**
- Displays live **Queued**, **Active**, and **Failed** counts for every background queue.
- A large **Queued** count on `matching.match-album` after an initial scan is normal (see [Identification is slow](#identification-is-slow)).
- Active counts confirm scans (`library.*`), artwork/bio fetches (`enrichment.*`), loudness/sonic analysis, and imports are moving.
- A growing **Failed** count indicates a real error—check `docker compose logs app` for the stack trace or message.
- Scheduled maintenance intervals are documented in [Configuration](./configuration.md).

## The server does not start

Check `docker compose ps` and `docker compose logs app`:

- **`DATABASE_URL is required`** or connection refused: `postgres` is not healthy or `DATABASE_URL` is wrong. Check `docker compose logs postgres`.
- **Password authentication failed** after changing `POSTGRES_PASSWORD`: that variable only sets the password when `squirmy_db` is first created. Revert to the original password or update it in PostgreSQL with `ALTER USER squirmy PASSWORD '…'`.
- **`[squirmy] failed to start`** with a migration error: restore your pre-upgrade backup ([Back up and restore](./backup.md)) and report the error.
- **`PUBLIC_URL` error**: must be a full URL (`https://music.example.com`) or empty/unset.
- **`CLIENT_IP_HEADER` error**: requires `TRUST_PROXY` to be enabled ([HTTPS and reverse proxies](./reverse-proxy.md)).

## Nothing appears after adding a folder

Check the folder card in **Admin → Library** for file counts, scan status, and unreadable files:

- **Folder isn't inside the container:** the folder picker browses the container filesystem, not the host. Verify with `docker compose exec app ls /music` and mount the folder in `compose.yaml`.
- **Permission denied / 0 files found:** the container runs as uid `1000` (`node`). Grant read access (and write access for managed folders); check host ownership with `ls -ln`.
- **Configured path skipped:** logs print `Not adding … from SQUIRMY_LIBRARY_PATHS: …` (or `SQUIRMY_MANAGED_LIBRARY_PATHS`) if a path does not exist or overlaps an existing root.
- **New files don't show up automatically:** network mounts (SMB/NFS) and Docker Desktop bind mounts often do not deliver `inotify` events (logged as `Not watching /music: it is a network mount.`). Click **Scan now** or wait for the nightly scan ([Library](./library.md)).
- **Unreadable files:** files whose tags cannot be parsed are skipped until modified.

## Albums stay unidentified

Check **Admin → Library → Identification** (**Waiting**, **From tags only**, **In review**):

- **Waiting:** normal during large imports (see [Identification is slow](#identification-is-slow)).
- **From tags only (everywhere):** confirm **MusicBrainz** is enabled in **Admin → Server settings**, and verify outbound connectivity from the container (must print `200`):

  ```sh
  docker compose exec app node -e "fetch('https://musicbrainz.org/ws/2/artist?query=test&fmt=json', { headers: { 'User-Agent': 'Squirmy-check ( https://github.com/IsaacThoman/squirmy )' } }).then(r => console.log(r.status))"
  ```

  Keep the `User-Agent` header (MusicBrainz returns `403` without one). `503` means MusicBrainz is rate-limiting your IP right now; retry in a few seconds.
- **From tags only (some albums):** tags may be missing album artist/title or differ from MusicBrainz. Use **Fix match** ([Library](./library.md)) or add an AcoustID key for audio fingerprinting.
- **In review:** resolve candidates in **Admin → Review queue**, or slightly lower **Accept matches automatically above**.

## No covers

- **Unidentified albums:** covers come only from embedded tags or folder images named `cover`, `front`, `folder`, `album`, or `albumart…`.
- **Identified albums:** covers fetch in the background every 30 minutes. Confirm **Cover Art Archive** (and **Deezer** fallback) are enabled in **Admin → Server settings** with internet access.
- **Unowned/browsed albums:** fetched on first view from Cover Art Archive, falling back to Deezer.
- **Covers that worked before disappeared:** `/data/assets/` may have been deleted or omitted during a restore. Squirmy rebuilds most covers automatically on demand (reload after a minute), but custom uploaded playlist covers must be restored from backup ([Back up and restore](./backup.md)).

## The app cannot connect

Common iOS app errors:

- **"Couldn't reach …"**: `localhost`/`127.0.0.1` refers to the phone itself—use your LAN IP (`http://192.168.1.20:4747`) or public URL. Check firewall rules, `SQUIRMY_PORT`, and iOS **Settings → Privacy & Security → Local Network**.
- **"… answered with an error"**: check server and reverse-proxy logs.
- **"… doesn't look like a Squirmy server"**: the hostname is hitting another service or default proxy page.
- **"… isn't set up yet"**: finish creating the admin account in a browser first.

Mobile apps reject self-signed HTTPS certificates. If the web app displays **"Reconnecting to the server…"** for more than a few seconds behind a proxy, WebSocket upgrades on `/socket.io` are not configured ([HTTPS and reverse proxies](./reverse-proxy.md)).

## Playback stalls or does not start behind a proxy

- **Starts slowly (especially transcodes):** disable proxy response buffering (`proxy_buffering off` in nginx, `flush_interval -1` in Caddy).
- **Seeking restarts or fails:** the proxy is stripping `Range` headers or altering `206 Partial Content`.
- **Devices won't sync / stuck on "Reconnecting…":** WebSocket upgrades to `/socket.io` are blocked.
- **Browser waits for a click:** browsers block autoplay until interaction; click play or **Enable audio**.

Verify with `curl -I https://music.example.com/health` and inspect an audio request in browser DevTools—byte-range requests for original files or completed transcodes should return `206 Partial Content`.

## Uploads fail

- **413 from proxy** (HTML error page; web app reports refusal "before it reached Squirmy"): raise your proxy body limit (e.g., `client_max_body_size 0;` in nginx; see [HTTPS and reverse proxies](./reverse-proxy.md)).
- **413 from Squirmy** (`file_too_large` or `import_too_large`): exceeds `importMaxFileBytes` (4 GiB) or `importMaxBytes` (64 GiB). Adjust in **Admin → Server settings → Imports** ([Configuration](./configuration.md)).
- **507 `insufficient_storage`**: staging disk would have under 1 GiB free; free disk space or move `SQUIRMY_DATA_DIR`.
- **429 `too_many_imports`**: user already has `importMaxActivePerUser` (3) active uploads; wait or cancel one under **Add music**.
- **Large uploads cut off after 60s behind Traefik:** Traefik v3's default read timeout; set `respondingTimeouts.readTimeout=0` on the entry point.
- **`no_managed_root` or `import_root_not_set`**: configure a managed library folder to receive uploads ([Adding music](./adding-music.md)).

## Identification is slow

This is expected on large libraries: public MusicBrainz allows 1 request/second, and each album takes several requests (1,000 albums = a few hours; 10,000 albums = over a day). Tracks remain playable from tags meanwhile, and progress resumes after restarts.

Confirm `matching.match-album` is active in **Admin → Jobs** and the **Identified** percentage rises in **Admin → Library**. To remove the limit, point Squirmy at your own MusicBrainz mirror ([Metadata and privacy](./metadata-and-privacy.md)).
