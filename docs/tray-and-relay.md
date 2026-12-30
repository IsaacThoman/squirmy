# Tray app and relay

Technical design for Squirmy's zero-Docker desktop controller (`apps/tray`), optional remote access relay (`apps/relay`, `packages/relay-go`), runtime bundler (`scripts/bundle-runtime`) and platform packaging (`packaging/`). Operator guides are in [Desktop app](./server/desktop.md) and [Remote access relay](./server/relay.md).

## Workspace layout

The Go modules live alongside the existing npm workspaces and are built with Go 1.24 (`apps/tray` and `apps/relay` depend on `packages/relay-go` via a local `replace` directive):

```
apps/tray/
  cmd/squirmy-tray/     CLI entry point, single-instance lock, tray vs --headless lifecycle
  internal/adapters/    managed acquisition adapters: adapter.json discovery, instance processes, adapters.json
  internal/autostart/   OS login hooks (LaunchAgent plist, HKCU Run, XDG autostart)
  internal/backup/      .tar.gz backup/restore (pg_dump/pg_restore + secret.key + assets/ + adapters.json)
  internal/browser/     OS browser & file-manager launchers
  internal/config/      OS paths, config.json atomic persistence, single-instance file lock
  internal/dialog/      native folder pickers
  internal/lan/         local IPv4 interface discovery for Connect Devices
  internal/postgres/    embedded PostgreSQL 17 cluster lifecycle
  internal/power/       sleep inhibition (caffeinate, SetThreadExecutionState, systemd-inhibit) + wake watcher
  internal/proc/        OS process-tree isolation (Win32 Job Objects, Unix process groups)
  internal/runtime/     binary resolution across versioned runtime/, app bundle, env overrides and PATH
  internal/supervisor/  state machine orchestrating Postgres, Node server, relay, logs and disk usage
  internal/tray/        native menu bar / system tray integration
  internal/updater/     Ed25519 manifest verification, SHA-256 download, safe extraction, rollback
  internal/webui/       loopback-only supervisor HTTP API and minimal static Boot & Recovery fallback page

apps/relay/
  cmd/squirmy-relay/    CLI entry point: serve, connect, healthcheck, version
  internal/limits/      sliding-window registration rate limiter + token-bucket per-tunnel bandwidth limiter
  internal/server/      HTTP/WebSocket control plane, subdomain ReverseProxy, admin API, idle slug reaper
  internal/store/       pure-Go bbolt persistent slug registry (<data-dir>/registry.db)
  Dockerfile            static distroless multi-arch container image
  compose.yaml          example self-hosted deployment

packages/relay-go/
  identity.go           Ed25519 keypair persistence (PKCS#8 PEM, 0600), fingerprints, auth signing/verification
  protocol.go           wire structs, DefaultYamuxConfig, POST /v1/register client
  slug.go               slug validation, reserved names and readable random slug generator
  client.go             persistent outbound tunnel client with jittered backoff and raw TCP splice

scripts/bundle-runtime/
  versions.json         pinned versions & SHA-256 digests (Node 24.23.0, PG 17.12.0 via theseus-rs/postgresql-binaries, FFmpeg 9.1, fpcalc 1.6.2, Windows MSVC 14.44 CRT DLLs)
  bundle.mjs            assembles a self-contained runtime tree (bin/, postgres/, app/ with managed adapters, LICENSES/) and verifies Windows PE DLL dependencies
  sign-manifest.mjs     keypair generator, manifest.json + manifest.json.sig + manifest-envelope.json signer/verifier

packaging/
  macos/                Squirmy.app + .dmg assembler, Info.plist template, entitlements, codesign & notarytool
  windows/              Inno Setup (.iss) installer + portable .zip builder, signtool Authenticode signing
  linux/                .tar.gz, nfpm (.deb, .rpm), optional .AppImage, squirmy.desktop, squirmy.service
```

## Process supervision

`apps/tray/internal/supervisor` drives a single serialized state machine (`stopped` → `starting_pg` → `starting_server` → `running` → `stopping` → `stopped`, plus `error`). All `Start`, `Stop`, `Restart`, `SwitchRuntimeVersion` and restore operations acquire `opMu` so child lifecycles never interleave.

### Process-tree isolation (`internal/proc`)

Desktop servers spawn grandchild processes (PostgreSQL background workers, `ffmpeg`, `ffprobe`, `fpcalc`). To guarantee no orphan survives if the tray crashes or is killed:

- **Windows (`proc_windows.go`):** every managed child is created with `HideWindow: true` and `CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP` and assigned to a dedicated Win32 Job Object configured with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`. Closing the job handle (including kernel cleanup on tray crash) or calling `TerminateJobObject` kills the entire child tree immediately.
- **macOS and Linux (`proc_unix.go`, `proc_linux.go`):** every managed child is placed in its own process group (`Setpgid: true`). Graceful termination signals `-pid` with `SIGTERM` and escalates to `SIGKILL` on `-pid` after the timeout. On Linux, `Pdeathsig: syscall.SIGTERM` asks the kernel to signal the child automatically if the parent dies.

### Graceful Node shutdown (`SQUIRMY_SUPERVISED=1`)

Windows has no POSIX `SIGTERM` for console children. Rather than relying on console control events or forced kills, the supervisor owns the server's `stdin` pipe and launches Node with `SQUIRMY_SUPERVISED=1`:

- In `apps/server/src/index.ts`, when `SQUIRMY_SUPERVISED` is enabled, `watchSupervisor` (`apps/server/src/lib/supervisor.ts`) monitors `process.stdin`.
- Receiving a `shutdown\n` line, `end` (EOF) or `close` triggers the same `shutdown()` path as `SIGTERM`/`SIGINT`, unwinding module `stop` hooks, pg-boss and the database pool inside the server's 20-second deadline.
- On stop, `supervisor.stopServerProcess()` writes `shutdown\n`, closes `stdin`, and waits up to 22 seconds (`stopTimeout`) before falling back to `TerminateGracefully`. If `squirmy-tray` itself crashes, the OS closes the `stdin` pipe and the Node server shuts itself down cleanly.

### Crash recovery

After the server is ready, the supervisor watches the server process and embedded PostgreSQL, if used. Either process exiting triggers shutdown of the server and relay as needed, followed by a restart with exponential backoff (`1s`, `2s`, `4s`, `8s`, `16s`). A run that stays healthy for at least 60 seconds clears the crash count. After five automatic restarts, another crash transitions to `error`.

### Embedded PostgreSQL 17 lifecycle (`internal/postgres`)

When `config.DatabaseURL` is empty, `postgres.Manager` manages a bundled PostgreSQL 17.12.0 cluster (sourced from `theseus-rs/postgresql-binaries` for all 6 runtime targets — `darwin-arm64`, `darwin-x64`, `windows-x64`, `windows-arm64`, `linux-x64`, `linux-arm64`) in `<data-dir>/pgdata`:

1. **Credentials:** generates a 24-byte random hex password on first run and writes it atomically to `<data-dir>/pg.pass` (`0600`).
2. **Bootstrap** runs only when `pgdata` is empty or missing. If `PG_VERSION` is absent but the folder contains data, startup stops and leaves it intact. Each `initdb` attempt uses a fresh sibling folder. Only a finished cluster is renamed into place.

   The tray runs `initdb --username=squirmy --encoding=UTF8 --auth=scram-sha-256 --pwfile=<pg.pass> --no-instructions` with PostgreSQL 17’s built-in `C.UTF-8` locale provider. On macOS and Linux it first requests `--lc-collate=C` and a UTF-8 `--lc-ctype` so lyric searches recognize words separated by curly apostrophes even when the host locale is `C`. It tries `C.UTF-8`, then `UTF-8` on macOS or `C.utf8` on Linux, then `en_US.UTF-8`.

   Windows and hosts that reject these choices use the built-in provider with the host’s character classification, then fall back to `--locale=C.UTF-8` and `--locale=C`. Search can still miss words on clusters with `LC_CTYPE=C`. Existing clusters keep their original settings.

   The bundled runtime includes `initdb`, `postgres`, `pg_ctl`, `pg_isready`, `pg_dump`, `pg_restore`, `createdb`, `psql` and the `pg_trgm` and `plpgsql` extensions.
3. **Configuration:** writes loopback-only `postgresql.conf` (`listen_addresses = '127.0.0.1'`, `unix_socket_directories = ''`, `max_connections = 64`, `shared_buffers = '64MB'`, `work_mem = '8MB'`, `effective_cache_size = '256MB'`, `password_encryption = 'scram-sha-256'`) and `pg_hba.conf` (`127.0.0.1/32` and `::1/128`, `scram-sha-256`). The tray sets `jit = off`, so the runtime excludes the LLVM and JIT libraries.
4. **Port selection and startup** probe ports starting at `pgPort` (default `54329`, trying 25 sequential ports before falling back to an ephemeral port). The tray never removes `postmaster.pid`. If its process is still alive, startup stops before writing configuration. PostgreSQL clears stale locks itself when the tray starts `postgres -D <pgdata> -h 127.0.0.1 -p <port>` (adding `-k ""` on Unix).
5. **Readiness and database creation:** polls `pg_isready` up to 30 seconds, then creates the `squirmy` database if missing. All `PG*` variables from the host environment are stripped before running any Postgres binary so host settings cannot interfere.
6. **Shutdown:** stops Node first, then runs `pg_ctl -D <pgdata> -m fast -w stop` (15-second timeout) before verifying process exit.

### Environment passed to Squirmy

`buildNodeCommand` sets `NODE_ENV=production`, `SQUIRMY_SUPERVISED=1`, `SQUIRMY_SUPERVISOR_URL`, `SQUIRMY_SUPERVISOR_TOKEN`, `SQUIRMY_ROLE=all`, `HOST` (`0.0.0.0` or `127.0.0.1`; always `127.0.0.1`, with `SQUIRMY_LAN_DISCOVERY=false`, until `<data-dir>/setup-complete` records that the first admin exists), `PORT`, `DATABASE_URL`, `SQUIRMY_DATA_DIR`, `SQUIRMY_WEB_DIST`, `FFMPEG_PATH`, `FFPROBE_PATH`, `FPCALC_PATH`, `SQUIRMY_LAN_DISCOVERY`, `LOG_LEVEL`, plus any configured `SQUIRMY_LIBRARY_PATHS`, `SQUIRMY_MANAGED_LIBRARY_PATHS`, `SQUIRMY_INBOX_PATH` and `PUBLIC_URL`. When the relay is enabled, it also sets `TRUST_PROXY=loopback` (and `PUBLIC_URL` to the relay URL unless overridden).

### Loopback supervisor proxy and unified Admin UI

Day-2 desktop management lives natively inside Squirmy's Admin UI rather than in a separate tray dashboard:

- **Loopback proxy (`SQUIRMY_SUPERVISOR_URL` + `SQUIRMY_SUPERVISOR_TOKEN`):** `internal/webui` binds strictly to `127.0.0.1` (refusing any non-loopback `--control-addr` or `Host` header), generates a fresh 32-byte random hex token on every launch, and passes its URL and token to Node. `apps/server/src/config.ts` validates that `SQUIRMY_SUPERVISOR_URL` is an `http://` loopback URL (`127.0.0.1`, `localhost` or `::1`), and `GET /api/v1/setup/status` reports `supervised: true` when both are set.
- **Admin proxy routes (`apps/server/src/modules/admin/host.ts`):** all routes sit inside the admin scope (`requireAdmin`). `GET /api/v1/admin/connect` works on both supervised desktop installs and standalone/Docker installs (rendering Local, LAN and `PUBLIC_URL` SVG QR codes plus Bonjour state, and merging live relay status when supervised). `/api/v1/admin/host/*` proxies status, config, restart, relay registration/toggle/reconnect/key rotation, backups, restore, signed updates, logs, diagnostics and native folder actions over loopback with `X-Tray-Token` and matching loopback `Origin` headers (returning `409 host_not_supervised` outside `squirmy-tray`, except for backups and logs, which any other server answers itself).
- **CSRF and cookie auth (`internal/webui`):** server-to-server requests carrying the valid `X-Tray-Token` header are exempt from browser CSRF checks (`validCSRF`), while cookie-authenticated browser requests to the Boot & Recovery page (`squirmy_tray_token`, `HttpOnly`, `SameSite=Strict`, set via `/?token=<token>` with `303 See Other` preserving safe `?next=...` paths) enforce `Sec-Fetch-Site` (`same-origin` or `none`) and loopback `Origin` validation.
- **Async restart, restore and update lifecycle:** because Admin UI actions are proxied through the Node process itself, any supervisor endpoint that stops or restarts Node (`POST /api/server/restart`, `POST /api/server/stop`, `PUT /api/config` when restart-requiring settings change, `POST /api/relay/register`, `POST /api/relay/toggle`, `POST /api/restore` and `POST /api/updates/install`) completes all validation and staging first (such as `backup.StageRestore` or `PrepareUpdateInstall`), writes HTTP `200 OK` back to Node immediately, and schedules the shutdown/restart asynchronously in a goroutine after a `150ms` delay. That lets Squirmy return a clean response to the browser before Node closes connections. Only one restore runs at a time (a second gets `409 restore_in_progress`), and it holds `opMu` from stopping Node until Node is running again. The Node route for restore is `local_only`.
- **Localhost-only guards (`403 local_only`):** endpoints that open native OS dialogs or file-manager windows on the host computer (`POST /api/v1/admin/host/pick-folder` and `POST /api/v1/admin/host/open-folder`) check `isLoopbackIp(request.ip)` (`127.0.0.1`, `::1`, `::ffff:127.0.0.1`) and reject remote clients with `403 local_only`.
- **Reorganized Admin UI sections:** desktop and connection management are split across **Admin → Connect & remote** (`/admin/connect`), **Admin → Host & runtime** (`/admin/host`), **Admin → Backups** (`/admin/backups`) and **Admin → Logs** (`/admin/logs`), with native **Choose folder…** pickers integrated into `/setup` and **Admin → Library** when accessed locally.
- **Minimal Boot & Recovery fallback page:** `internal/webui/static/` serves only a lightweight status and crash-recovery page driven by `/api/events` (SSE). While booting, it redirects automatically to `localUrl` (preserving `?next=...` for tray menu links like `/admin/connect` and `/admin/host`) once `state === 'running'`. Only when `stopped` or in `error` does it reveal **Start / Retry**, **Download Diagnostics**, **Open Logs Folder**, **Open Data Folder** and filterable **Recent Logs**.

## Managed adapters

An acquisition provider is a separate HTTP service ([provider protocol](./provider-protocol.md)). Under the tray, the first-party adapters that ship in the runtime can be run for the admin instead of being deployed by hand: the server asks the tray for an instance, and the tray runs the adapter as a child process on loopback. `apps/tray/internal/adapters` owns all of it. The server never loads adapter code, and the tray never interprets an adapter's settings.

### Discovery

An adapter can be managed when its folder holds an `adapter.json`:

```json
{
  "id": "cold-storage",
  "name": "Folder",
  "summary": "Music in a folder you keep off the library, fetched when played.",
  "entry": "dist/main.js",
  "settings": [{ "key": "folder", "label": "Folder", "type": "folder", "required": true }]
}
```

`runtime.Resolve` picks one adapters folder (`Bundle.AdaptersDir`): `SQUIRMY_ADAPTERS_DIR` when it names a folder (in development, the checkout's `adapters/`), otherwise `app/adapters` under the first runtime root that has one, in the same order the server entry is searched (`<data-dir>/runtime/<active version>`, `<data-dir>/runtime`, then the folders beside the executable). Adapters are never mixed from two runtimes.

`adapters.Discover` reads `<folder>/*/adapter.json`. `id` must match `^[a-z][a-z0-9-]{0,39}$` and be unique, and `entry` must be a relative path to an existing file that is still inside the adapter folder once links are followed. A manifest that fails is skipped and logged under `tray` (once, not on every read); it never stops startup or hides the other adapters. A folder without a manifest is ignored. Everything else in the file, `settings` included, is passed through as written. Manifests are read again on every catalog request and every start, so a runtime update or an edit in a checkout is picked up without restarting the tray.

### Instances

An instance is one adapter process. Its id is chosen by the server (the provider's id, `^[A-Za-z0-9-]{1,64}$`). The tray runs `<node> <adapter folder>/<entry>` with the adapter folder as working directory, its own environment, and:

| Variable | |
|---|---|
| `PORT` | a free loopback port |
| `HOST` | `127.0.0.1` |
| `SQUIRMY_ADAPTER_SECRET` | the instance's shared secret: 32 random bytes, hex, generated by the tray |
| `SQUIRMY_ADAPTER_MANAGED` | `1` |
| `NODE_ENV` | `production` |

- **Readiness:** `GET /capabilities` with `Authorization: Bearer <secret>` answering `200`, polled every 100 ms for up to 20 seconds. The process must still be alive when it answers.
- **Port:** the instance's saved port is used when it is free, otherwise the system picks one and that becomes the saved port.
- **Lifecycle:** saved instances start when the supervisor starts its services (after embedded PostgreSQL, before Node, without waiting) and stop when it stops them. Like PostgreSQL they stay up across a restart of the server alone, including crash recovery and a restore. `startLocked` hands the manager the resolved runtime on every start, and an instance running another runtime's adapter code is restarted, so `SwitchRuntimeVersion` (an update or a rollback) moves instances to that runtime's adapters. An instance whose adapter the runtime no longer has goes to `error` and is kept.
- **Independence:** the server's state machine never waits on an adapter and never fails because of one, and an adapter crash never restarts Node or PostgreSQL.
- **Crash recovery:** an instance that exits, or fails to become ready, is started again after `1s`, `2s`, `4s`, `8s` and `16s`. A minute of uptime clears the count. While it waits its state is `starting` and `error` carries the reason. After five automatic restarts the next failure leaves it in `error` with the reason, which includes the adapter's last line of output, until it is restarted through the API or the services are stopped and started.
- **Shutdown:** the tray writes `shutdown\n` to the adapter's stdin and closes it, the convention the server follows under `SQUIRMY_SUPERVISED=1`. After 5 seconds it falls back to `TerminateGracefully` (`SIGTERM`, then `SIGKILL` on the process group; the Job Object on Windows). Adapters are started through `internal/proc` like every other child, so none survives the tray, and a tray that dies closes their stdin.
- **Logs:** stdout and stderr go to the log store under `adapter:<adapterId>`; the manager's own lines (started, crashed, stopped) are under `tray`. The instance's secret is replaced with `[REDACTED]` in every output line before it is stored, so it reaches neither the log file nor **Admin → Logs** nor a diagnostics bundle. `diagnostics.json` lists instances without their secrets.

### Persistence

`<data-dir>/adapters.json` (`0600`, written atomically) holds each instance's id, adapter id, secret and preferred port, so an instance keeps its secret and address across restarts of the tray. It is part of a backup: the database refers to instances by id, so a restore puts back the file from the archive, or removes the file when the archive has none, and the manager reads it again before the server starts. If only that last step of a restore fails, the server still starts and the error says so.

### Control routes

On the loopback control server, with the same authentication and CSRF handling as the other `/api` routes and the same `{ "error": { "code", "message" } }` body. None of them stops or restarts Node, so unlike the restart routes they answer when the work is done.

`AdapterInstance` is `{ instanceId, adapterId, state, baseUrl, secret, error }`. `state` is `starting`, `running`, `stopped` or `error`, and `baseUrl` (`http://127.0.0.1:<port>`) is empty until the adapter is ready.

| Call | |
|---|---|
| `GET /api/adapters` | `{ "catalog": [...], "instances": [...] }`. Each catalog entry is an `adapter.json` as written. |
| `PUT /api/adapters/instances/{instanceId}` with `{ "adapterId": "..." }` | Creates the instance if needed, starts it if it is not running, and waits up to 20 seconds for it to be ready. Idempotent. `404 adapter_not_found`, `409 adapter_mismatch` when the instance exists with another adapter, `400 invalid_instance_id`, `502 adapter_start_failed` with the reason. |
| `POST /api/adapters/instances/{instanceId}/restart` | Stops it, starts it and waits the same way. Also the way out of `error`. `404 instance_not_found`, `502 adapter_start_failed`. |
| `DELETE /api/adapters/instances/{instanceId}` | Stops it and forgets its secret and port. Idempotent, `{ "ok": true }`. |

`502 adapter_start_failed` reports the first failed attempt, at once, rather than the outcome of the retries. The instance stays and keeps retrying on its own, so a caller that gives up on it deletes it.

## Relay wire protocol

`packages/relay-go` implements the client and wire definitions shared by `apps/tray` and `apps/relay`.

### Identity and registration

- Each server holds an Ed25519 keypair stored as PKCS#8 PEM (`0600`). Its SHA-256 fingerprint is `SHA256:<base64url-no-pad>`.
- Slugs must be 3–42 characters of `[a-z0-9-]`, cannot start or end with `-`, and cannot match the reserved set (`www`, `api`, `relay`, `admin`, `status`, `health`, `docs`, `mail`, `ftp`, `ns1`, `ns2`, `static`, `cdn`). Omitting a slug generates `<adjective>-<noun>-<4-char-suffix>`.
- `POST /v1/register` accepts `{ slug?, publicKey, token?, requestedDomain? }` and returns `{ slug, publicUrl, baseDomain }`. Claims are persisted in `bbolt` (`<data-dir>/registry.db`). Re-registering an existing slug with the same public key is idempotent; a different public key receives `409 slug_taken`.

### Tunnel handshake and multiplexing

1. The client opens an outbound WebSocket to `wss://<relay>/v1/tunnel?slug=<slug>` with WebSocket compression disabled (`CompressionDisabled`, so audio streams are never double-compressed).
2. Within a 15-second handshake timeout, the relay sends a JSON `TunnelChallenge`:
   ```json
   { "nonce": "<32-byte base64url>", "timestamp": 1765140000, "publicUrl": "https://<slug>.<domain>" }
   ```
3. The client signs the canonical domain-separated message with its Ed25519 private key:
   ```text
   squirmy-relay-auth-v1\n<slug>\n<nonce>\n<timestamp>
   ```
   and replies with `TunnelAuthResponse` (`{ "publicKey": "<base64>", "signature": "<base64>" }`).
4. The relay verifies the slug exists, is not banned, matches the registered public key (constant-time compare) and passes `ed25519.Verify`, then replies with `TunnelAuthResult` (`{ "ok": true, "publicUrl": "..." }`).
5. Both sides disable WebSocket read limits (`SetReadLimit(-1)`), wrap the WebSocket as a binary `net.Conn`, and start a `hashicorp/yamux` session over it:
   - **Relay server** runs `yamux.Client` (opens streams for incoming public requests).
   - **Tunnel client** runs `yamux.Server` (accepts streams and splices them to the local Squirmy server).
   - Shared `DefaultYamuxConfig()`: `MaxStreamWindowSize = 1 MiB`, `EnableKeepAlive = true`, `KeepAliveInterval = 20s`, `ConnectionWriteTimeout = 30s`, `StreamOpenTimeout = 30s`, `StreamCloseTimeout = 5m`.
6. If a second authenticated session connects for the same slug, the relay atomically swaps it in and closes the previous session. On disconnect, the client reconnects with jittered exponential backoff (`500ms` to `30s`, `[0.8, 1.2)` jitter; auth rejections wait at least `15s`). `ReconnectNow()` interrupts backoff immediately (used on system wake).

### Proxying, unbuffered streaming and WebSocket passthrough

Each connected tunnel owns a dedicated `httputil.ReverseProxy` whose `http.Transport.DialContext` opens a new `yamux` stream instead of a TCP socket:

- **`FlushInterval: -1`** flushes every write immediately so live FFmpeg transcodes and Server-Sent Events stream with no buffering delay.
- **`DisableCompression: true`** and **`DisableKeepAlives: true`** keep one `yamux` stream per HTTP request or upgraded WebSocket connection and let Squirmy handle its own compression and `Range` responses untouched.
- **WebSocket passthrough (`/socket.io`):** Go's `httputil.ReverseProxy` natively handles `101 Switching Protocols` upgrades over the `yamux` stream. On the client side, `handleStream` dials the local target over TCP (or TLS if `TargetURL` is `https://`) and splices bytes bidirectionally with 32 KiB buffers (`io.CopyBuffer`). Closing the `yamux` stream when a public client cancels immediately closes the local TCP connection so abandoned live transcodes stop at once.
- **Forwarded headers:** `Rewrite` sets `Host` and `X-Forwarded-Host` to `<slug>.<baseDomain>`, `X-Forwarded-Proto` to the public scheme (`https` when TLS), `X-Forwarded-For` and `X-Real-IP` to the real client IP (extracted from `RELAY_CLIENT_IP_HEADER`, `X-Forwarded-For` or `X-Real-IP` only when `RELAY_BEHIND_PROXY=true`, otherwise `RemoteAddr`), and strips any inbound `Forwarded` header.
- **Limits:** a per-tunnel semaphore channel caps concurrent streams (`RELAY_MAX_STREAMS_PER_TUNNEL`, default 64, returning `503` + `Retry-After: 1` when full), and `limits.WrapConn` enforces the optional token-bucket bandwidth cap (`RELAY_MAX_BYTES_PER_SECOND`) while tracking `bytesIn`/`bytesOut` counters.

## Signed updates and release pipeline

### Runtime bundle layout

`scripts/bundle-runtime/bundle.mjs` downloads pinned toolchains from `scripts/bundle-runtime/versions.json` (verifying every SHA-256 digest), builds `@squirmy/contracts`, `@squirmy/client-core`, `@squirmy/server`, `@squirmy/web` and the managed adapters, installs pruned production dependencies of the server and those adapters for the target OS/CPU (pruning unused `argon2` prebuilds), and writes:

```
<runtime>/
  bin/               node, ffmpeg, ffprobe, fpcalc
  postgres/          bin/ (plus app-local MSVC runtime DLLs on Windows), lib/ (with pg_trgm & plpgsql), share/
  app/               compiled server, Drizzle migrations, web dist, pruned node_modules
    adapters/        one folder per managed adapter, plus the packages in adapters/ they import
  LICENSES/          SQUIRMY-AGPL-3.0.txt, THIRD-PARTY-NOTICES.txt
  runtime-meta.json  version, target, nodeVersion, pgVersion, createdAt
```

On Windows (`windows-x64` and `windows-arm64`), `bundle.mjs` also stages Microsoft's pinned Visual C++ 14.44 redistributable CRT DLLs (`vcruntime140.dll`, `vcruntime140_1.dll`, `msvcp140.dll`) into `postgres/bin/` so embedded PostgreSQL runs on a clean Windows 11 installation without a separate Visual C++ Redistributable install, and verifies the PE import tables of all staged `.exe` and `.dll` files before completing.

A folder in the repository's `adapters/` is bundled when it has an `adapter.json` (see [Managed adapters](#managed-adapters)); the mock adapter has none and is left out. Each is staged at `app/adapters/<folder>/` with its compiled `dist/`, `package.json` and `adapter.json`. A package in `adapters/` that a managed adapter depends on, such as `@squirmy/provider-kit` in `adapters/kit`, is staged the same way without a manifest and linked from `app/node_modules`, so Node resolves an adapter's imports from `app/node_modules` like the server's. The bundler fails on a manifest the tray would refuse, and after staging it checks, for every target, that each adapter's entry exists and each of its dependencies resolves. It also removes the `node_modules/.bin` links that pruning left pointing at nothing, because the release archive must not contain links.

For portable updates, `.github/workflows/desktop.yml` packages `<runtime>/` as `squirmy-runtime-<version>-<target>.tar.gz` (dereferencing symlinks with `tar -czhf` so the updater's strict extractor only sees regular files and directories) on Unix, and `squirmy-runtime-<version>-windows-<arch>.zip` on Windows.

### Signed manifest format

`scripts/bundle-runtime/sign-manifest.mjs` generates three files from a release directory:

1. `manifest.json` — full release catalog (`schemaVersion: 1`, `version`, `publishedAt`, `releaseNotesUrl`, `platforms` keyed by bundle target such as `darwin-arm64`, and flat `artifacts` array with `sha256` and `size`).
2. `manifest.json.sig` — base64-encoded detached Ed25519 signature over the exact bytes of `manifest.json`.
3. `manifest-envelope.json` — self-contained `SignedEnvelope` consumed directly by `apps/tray/internal/updater`:

```json
{
  "payload": {
    "version": "1.2.3",
    "releasedAt": "2026-12-07T00:00:00.000Z",
    "changelog": "",
    "platforms": {
      "darwin-arm64": {
        "url": "https://github.com/IsaacThoman/squirmy/releases/download/v1.2.3/squirmy-runtime-1.2.3-darwin-arm64.tar.gz",
        "sha256": "<64-hex-sha256>",
        "size": 123456789
      },
      "darwin-amd64": { "...": "..." },
      "windows-amd64": { "...": "..." },
      "windows-arm64": { "...": "..." },
      "linux-amd64": { "...": "..." },
      "linux-arm64": { "...": "..." }
    }
  },
  "signature": "<base64 Ed25519 signature over the exact raw JSON bytes of payload>"
}
```

Platform keys inside `manifest-envelope.json` use Go's `GOOS-GOARCH` naming (`darwin-arm64`, `darwin-amd64`, `windows-amd64`, `windows-arm64`, `linux-amd64`, `linux-arm64`).

### Verification and automatic rollback (`internal/updater`)

1. `VerifyManifest` decodes the envelope, verifies the Ed25519 signature over the raw `json.RawMessage` bytes of `payload` against `DefaultPublicKeyBase64` (injected at build time via `-ldflags`), and only then parses `Manifest`.
2. `Install` streams the platform archive to a temporary file while computing its SHA-256 digest and rejects any mismatch.
3. Extraction (`extractTarGzSafe` / `extractZipSafe`) into a temporary staging directory under `<data-dir>/runtime/.staging-*` rejects path traversal (`..`, absolute paths, escapes outside destination) and any non-regular/non-directory tar entry (such as symlinks or device nodes).
4. The staged directory is atomically renamed to `<data-dir>/runtime/<version>`, `<data-dir>/runtime/active-version` is updated, and `supervisor.SwitchRuntimeVersion` restarts Node against the new runtime. The supervisor checks `/ready` for database access and `/health` for the Squirmy service identifier.
5. If startup or the readiness probes fail, `Install` rewrites `active-version` back to the previous version and restarts the previous runtime automatically.

### CI workflows and signing secrets

Three workflows build and publish releases:

- `.github/workflows/ci.yml` runs semantic-release on `main`, builds and publishes signed Electron desktop client installers (`apps/desktop`) for `darwin-arm64`, `darwin-x64`, `windows-x64`, and `windows-arm64`, and invokes `.github/workflows/desktop.yml` for Squirmy Server release artifacts.
- `.github/workflows/desktop.yml` builds Squirmy Server for `darwin-arm64`, `darwin-x64`, `windows-x64`, `windows-arm64`, `linux-x64`, and `linux-arm64`, packages installers (`.dmg`, Inno Setup `.exe` + portable `.zip`, `.deb` + `.rpm` + `.AppImage` + `.tar.gz`), generates `SHA256SUMS.txt` and the signed runtime manifests, and uploads assets to GitHub Releases on `v*` tags, published releases, `workflow_call`, or `workflow_dispatch`.
- `.github/workflows/relay.yml` runs `go vet` and `go test -race` on `packages/relay-go` and `apps/relay`, and publishes `ghcr.io/isaacthoman/squirmy-relay` (`linux/amd64`, `linux/arm64`) on releases and `v*` / `relay-v*` tags.

Signing secrets and variables live in the `desktop-release` GitHub Actions environment (shared by both the Electron client and Squirmy Server):

| Name | Kind | Purpose |
|---|---|---|
| `MACOS_CERTIFICATE_P12_BASE64` | Secret | Base64-encoded Developer ID Application `.p12` certificate. |
| `MACOS_CERTIFICATE_PASSWORD` | Secret | Password for the `.p12` certificate. |
| `APP_STORE_CONNECT_API_ISSUER_ID` | Secret | App Store Connect API issuer UUID for `xcrun notarytool`. |
| `APP_STORE_CONNECT_API_KEY_ID` | Secret | App Store Connect API key ID. |
| `APP_STORE_CONNECT_API_PRIVATE_KEY` | Secret | App Store Connect API `.p8` private key (PEM). |
| `AZURE_ARTIFACT_SIGNING_ENDPOINT` | Variable | Microsoft Artifact Signing regional endpoint URL (for example `https://eus.codesigning.azure.net/`). |
| `AZURE_ARTIFACT_SIGNING_ACCOUNT` | Variable | Microsoft Artifact Signing account name. |
| `AZURE_CERTIFICATE_PROFILE` | Variable | Microsoft Artifact Signing certificate profile name. |
| `AZURE_CLIENT_ID` | Variable | Microsoft Entra ID application (client) ID federated for GitHub OIDC (`repo:<owner>/<repo>:environment:desktop-release`). |
| `AZURE_TENANT_ID` | Variable | Microsoft Entra ID tenant ID. |
| `AZURE_SUBSCRIPTION_ID` | Variable | Azure subscription ID owning the Artifact Signing account. |
| `SQUIRMY_UPDATE_SIGNING_KEY` | Secret | Base64 Ed25519 private signing key for `sign-manifest.mjs` (Squirmy Server runtime updates). Generate with `node scripts/bundle-runtime/sign-manifest.mjs --generate-keypair`. |
| `SQUIRMY_UPDATE_PUBLIC_KEY` | Variable | Base64 Ed25519 public key embedded into `squirmy-tray` via `-ldflags "-X github.com/IsaacThoman/squirmy/apps/tray/internal/updater.DefaultPublicKeyBase64=..."`. |
