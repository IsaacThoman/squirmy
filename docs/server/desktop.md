# Desktop app

Run Squirmy on macOS, Windows or Linux without Docker. The desktop app installs a native menu bar / system tray controller (`squirmy-tray`) with everything the server needs bundled alongside it:

- **Node.js 24** running the compiled Squirmy API, background worker and web app
- **PostgreSQL 17** (`17.12.0` from `theseus-rs/postgresql-binaries`, bundled for all 6 platforms including native `windows-arm64`) with the `pg_trgm` extension, initialized on loopback (`127.0.0.1`) with `--locale-provider=builtin --builtin-locale=C.UTF-8` for consistent UTF-8 sorting and search across operating systems
- **FFmpeg** (`ffmpeg` and `ffprobe`) for tag probing, loudness measurement, sonic analysis and transcoding
- **Chromaprint (`fpcalc`)** for AcoustID audio fingerprinting

When you quit the tray app, Squirmy stops cleanly in order: the relay tunnel (if enabled), the Node server, any [managed providers](#managed-providers), and then PostgreSQL.

## Installing

Download the installer for your platform from the [GitHub releases](https://github.com/IsaacThoman/squirmy/releases) page.

### macOS

Download `Squirmy-<version>-darwin-arm64.dmg` (Apple Silicon) or `Squirmy-<version>-darwin-x64.dmg` (Intel).

1. Open the `.dmg` and drag **Squirmy.app** to **Applications**.
2. Open **Squirmy** from Applications. Its icon appears in the menu bar, embedded PostgreSQL and the server start automatically, and your browser opens straight into Squirmy.

### Windows

Download `Squirmy-Setup-<version>-windows-x64.exe` (or the portable archive `Squirmy-<version>-windows-x64-portable.zip`). Runtime bundles also support native `windows-arm64` via `theseus-rs/postgresql-binaries` PostgreSQL 17.12.0, and include the Visual C++ runtime DLLs required by embedded PostgreSQL so clean Windows 11 installations need no extra prerequisites.

1. Run the installer. It installs per-user by default (no administrator prompt required) and places Squirmy in the Start menu.
2. Launch **Squirmy**. Its icon appears in the system tray notification area, embedded PostgreSQL and the server start automatically, and your browser opens straight into Squirmy.

If you connect from phones or Apple TVs on your local Wi-Fi, allow `node.exe` on **Private networks** if Windows Defender Firewall prompts after setup (or run the installer as administrator with `/ALLUSERS` to create the private-network firewall rule during installation).

If you use the portable `.zip`, extract it anywhere and run `squirmy-tray.exe`. Data is still stored under `%LOCALAPPDATA%\Squirmy` unless you pass `--data-dir`.

### Linux

Packages are built for `x64` (`amd64`) and `arm64`:

- **Debian / Ubuntu (`.deb`)**:

  ```sh
  sudo apt install ./squirmy-<version>-linux-x64.deb
  ```

- **Fedora / RHEL / openSUSE (`.rpm`)**:

  ```sh
  sudo dnf install ./squirmy-<version>-linux-x64.rpm
  ```

- **AppImage (`.AppImage`)**:

  ```sh
  chmod +x Squirmy-<version>-linux-x64.AppImage
  ./Squirmy-<version>-linux-x64.AppImage
  ```

- **Portable tarball (`.tar.gz`)**: extract `Squirmy-<version>-linux-<arch>.tar.gz` and run `./squirmy-tray`.

The `.deb` and `.rpm` packages install `/usr/bin/squirmy-tray`, the bundled runtime under `/usr/lib/squirmy/runtime`, a desktop launcher, and a `systemd --user` unit at `/usr/lib/systemd/user/squirmy.service`.

#### Headless Linux with `systemd --user`

On a home server, Raspberry Pi or NAS without a desktop session, run Squirmy headlessly with `--headless`. The installed user unit runs `/usr/bin/squirmy-tray --headless --no-open`:

```sh
systemctl --user enable --now squirmy
loginctl enable-linger "$USER"
```

`enable-linger` keeps the user service running after you log out and starts it on boot. Check status and logs with:

```sh
systemctl --user status squirmy
journalctl --user -u squirmy -n 50
```

Once running, manage the server through Squirmy's own Admin UI on port `4747`. When started with `--headless`, `squirmy-tray` prints `CONTROL_URL` (the loopback Boot & Recovery page) and `CONTROL_INFO`, the path of `control.json`. To open that page, add `?token=<token>` using the token from that file, which only your user can read. The token is not printed, so it never lands in the journal. If the server ever fails to start, forward that loopback port over SSH (`ssh -L <port>:127.0.0.1:<port> user@host`) to view startup logs and retry rather than exposing it directly.

## First-run onboarding

Squirmy uses a single unified onboarding flow:

1. Launch **Squirmy**. `squirmy-tray` automatically initializes embedded PostgreSQL 17 (with the builtin `C.UTF-8` locale), runs database migrations, and starts the Squirmy server.
2. While starting up, your browser displays a brief boot status page served by `squirmy-tray`.
3. As soon as `/ready` succeeds, the boot page automatically redirects straight into Squirmy's own `/setup` wizard (`http://localhost:4747/setup`) where you create the first (admin) account and add your music folders, just as in [Quick start](./quick-start.md#_4-create-the-admin-account). Until that account exists, Squirmy listens only on this computer, with no LAN access or Bonjour, so nobody else on your network can create the admin account first. Once setup is finished it restarts once and becomes reachable on your network, if **Allow devices on local network** is on.
4. When you access `/setup` (or **Admin → Library**) on the host machine itself, a native **Choose folder…** picker button is available alongside the folder browser so you can pick music directories using your OS file dialog. Mark each folder **Read-only** (Squirmy never writes to or renames files in it) or **Managed** (Squirmy can organize and file imports into it; see [Organizing files](./organizing.md)).

On subsequent launches, the server starts automatically and opens your library directly. Launching `squirmy-tray` a second time while it is already running opens the existing Squirmy instance in your browser (or the boot & recovery page if the server is stopped or starting) instead of starting a duplicate.

## System tray menu

Click the Squirmy icon in the menu bar or system tray to check live status (`Starting…`, `Running`, `Running (Remote)`, `Stopping…`, `Stopped` or `Error`) and run quick actions:

- **Open Squirmy** — opens the Squirmy web player in your browser.
- **Connect & Remote Access…** — jumps straight to **Admin → Connect & remote** (`/admin/connect`).
- **Admin & Host Settings…** — jumps straight to **Admin → Host & runtime** (`/admin/host`).
- **Restart Server** — restarts the Node server while keeping PostgreSQL running.
- **Stop Server / Start Server** — stops or starts the managed server stack.
- **Start at Login** — checkbox to launch `squirmy-tray --no-open` automatically when you sign in.
- **Prevent Sleep** — checkbox to keep the computer awake while Squirmy is running.
- **Open Logs Folder** — reveals the OS logs directory in your file manager.
- **Open Data Folder** — reveals the OS data directory in your file manager.
- **Quit Squirmy** — stops the relay, Node server and embedded PostgreSQL cleanly and exits.

If the server is still starting or stopped when you click **Open Squirmy**, **Connect & Remote Access…**, or **Admin & Host Settings…**, the tray opens the boot & recovery page and preserves your target path so it redirects straight there once Squirmy is ready.

## Managing Squirmy in the Admin UI

All day-2 desktop and server controls live natively inside Squirmy's Admin UI (proxied securely to `squirmy-tray` over loopback):

- **Admin → Connect & remote** (`/admin/connect`): shows local (`localhost`), LAN IPv4 and remote (`PUBLIC_URL` / relay) URLs with scannable QR codes for the iOS and Apple TV apps, Bonjour discovery status, and full [Remote access relay](./relay.md) management (claim a custom or random slug, toggle the tunnel on or off, reconnect, inspect stream and byte counters, or rotate the Ed25519 identity key).
- **Admin → Host & runtime** (`/admin/host`): view server and embedded PostgreSQL status, inspect disk usage (database, artwork & assets, transcode cache, local backups), restart the server, toggle **Start at Login** and **Prevent Sleep**, configure server port, LAN binding (`0.0.0.0` vs `127.0.0.1`), Bonjour discovery, log level, custom `PUBLIC_URL`, external `DATABASE_URL` and update manifest URL, check for and install signed runtime updates, and open the local data or logs folder.
- **Admin → Backups** (`/admin/backups`): create, list, download and restore `.tar.gz` backups.
- **Admin → Logs** (`/admin/logs`): inspect recent logs filtered by component (`tray`, `server`, `postgres`, `relay`) and export a redacted diagnostics archive.

Library roots and the import inbox folder are configured directly in **Admin → Library** and **Admin → Server settings**.

### Managed providers

The desktop app ships Squirmy's own [acquisition provider](./acquisition.md) adapters and can run them for you. **Add provider** in **Admin → Providers** lists them above **Custom provider**. When you add one of them, there is no separate service to deploy and no address or shared secret to enter: `squirmy-tray` starts the adapter as its own process, reachable only from this computer, and Squirmy connects to it.

- Managed providers start and stop with Squirmy. Restarting the server alone leaves them running.
- If one crashes, the tray starts it again after 1, 2, 4, 8 and 16 seconds without touching the server or the database. While it is being started again its card in **Admin → Providers** says **Starting…**. After repeated crashes it stays stopped and the card says **Not running** with the reason. Press **Restart** there once the cause is fixed.
- What a provider prints is in **Admin → Logs** under `adapter:<name>`, for example `adapter:cold-storage`.
- A runtime update also updates the adapters, and running providers are restarted on the new version.
- The **Music folder** adapter can make its folder part of your collection without copying it: turn on **Include in collection** on its card. See [Music a provider holds](./acquisition.md#music-a-provider-holds).

A provider you run yourself (in Docker or on another machine) is still added by its URL and secret, as described in [Acquisition providers](./acquisition.md#connecting-a-provider).

### Localhost-only guard on native desktop actions

Actions that open native OS dialogs or file-manager windows on the host computer (**Choose folder…**, **Open data folder** and **Open logs folder**) and **Restore backup** are only allowed when you access Squirmy from the host machine itself (`127.0.0.1` or `::1`). Calling them from another device on your LAN or through a relay returns `403 local_only`; remote admins can still browse server directories with Squirmy's built-in folder picker.

## Boot & crash recovery page

`squirmy-tray` serves a minimal loopback-only Boot & Recovery page (`127.0.0.1:<port>`). It streams live state over Server-Sent Events and redirects after `/ready` confirms database access and `/health` identifies the server as Squirmy. **Open Squirmy now** is available as a fallback.

If the running server or embedded PostgreSQL exits unexpectedly, the tray stops the server and relay as needed and retries after 1, 2, 4, 8 and 16 seconds. A minute of uptime clears the crash count. After repeated crashes, use **Start / Retry** to start again.

If PostgreSQL or Node is stopped or fails to boot, the page stays open in recovery mode and shows:

- The error banner describing why startup failed
- **Start / Retry**, **Download Diagnostics**, **Open Logs Folder** and **Open Data Folder** buttons
- **Recent Logs**, filterable by component (`All sources`, `Tray`, `PostgreSQL`, `Server`, `Relay`)

The loopback server binds strictly to `127.0.0.1`, refuses non-loopback `Host` headers, and generates a fresh 32-byte random secret token on every launch. Opening the tokenized URL sets an `HttpOnly`, `SameSite=Strict` cookie (`squirmy_tray_token`), and browser state-changing API requests verify `Sec-Fetch-Site` and `Origin`.

## Where data lives

All state lives in a single per-user data directory, created with `0700` permissions:

| OS | Data directory | Logs directory |
|---|---|---|
| macOS | `~/Library/Application Support/Squirmy` | `~/Library/Logs/Squirmy` |
| Windows | `%LOCALAPPDATA%\Squirmy` | `%LOCALAPPDATA%\Squirmy\Logs` |
| Linux | `$XDG_DATA_HOME/squirmy` (default `~/.local/share/squirmy`) | `$XDG_STATE_HOME/squirmy/logs` (default `~/.local/state/squirmy/logs`) |

When `--data-dir` is passed, logs are stored in `<data-dir>/logs`.

Inside the data directory:

```
config.json           tray settings (ports, LAN binding, relay, autostart, overrides)
pgdata/               embedded PostgreSQL 17 cluster
pg.pass               generated password for the embedded PostgreSQL user (0600)
server-data/          Squirmy SQUIRMY_DATA_DIR (secret.key, assets/, art/, transcodes/, previews/, staging/)
backups/              local .tar.gz backups created from Admin → Backups
runtime/              downloaded runtime updates (<version>/) and active-version pointer
relay-identity.pem    Ed25519 private key (PEM, 0600) for authenticating with a relay
adapters.json         managed providers the tray runs: id, adapter, shared secret and port (0600)
squirmy-tray.lock     single-instance lock file
setup-complete        written once the first admin exists; until then the server stays on loopback
control.json          active loopback supervisor URL and token while running (0600, removed on exit)
```

Your music files remain in their original folders; Squirmy never duplicates them into the data directory.

Squirmy never deletes or reinitializes `pgdata/`. If the folder holds files but no PostgreSQL cluster, or another PostgreSQL process still holds its `postmaster.pid` lock, Squirmy does not start, and **Logs** says why. Quit the other PostgreSQL, or move the folder's contents somewhere else, then start Squirmy again.

## Backup and restore

In Squirmy, open **Admin → Backups**:

- **Create backup** saves `squirmy-backup-<timestamp>.tar.gz` into the `backups/` folder and lists it for download. A second backup within the same second gets a `-2` suffix.
- Download saved `.tar.gz` archives from the list. Only regular files in `backups/` are listed or available for download.

The authenticated local tray API also accepts `DELETE /api/backups/<name>` to remove a saved archive. Symbolic links are refused.

Each backup archive contains `metadata.json`, `db.dump` (a `pg_dump --format=custom --no-owner --no-privileges` dump), `secret.key` and `assets/` (from the server's data folder), and `adapters.json` when there are [managed providers](#managed-providers). Derived caches (`art/`, `transcodes/`, `previews/`) and music files are excluded.

To restore, open **Admin → Backups** on the computer running Squirmy, upload a `.tar.gz` archive and confirm **Restore backup**. Restoring runs the archive's database commands with full rights over the embedded database, so it is not offered to other devices or through the relay. Only one restore runs at a time, and a start, restart or update asked for meanwhile waits until it finishes.

The supervisor checks the archive and returns success to the UI. It then stops the Node server and relay, keeping embedded Postgres running, and restores in this order:

1. It copies the archive's `secret.key` and `assets/` next to the current ones and checks the copies. If that fails, nothing has changed and Squirmy starts again as it was.
2. It drops every schema in the database and replays the dump in a single transaction, so the database restore either completes or leaves the database exactly as it was.
3. Only then does it swap the new `secret.key` and `assets/` in for the old ones.

If that last swap fails, Squirmy stays stopped rather than run a restored database with the old key. Both sets of files are kept in a `restore-failed-<time>` folder in the server's data folder. Otherwise the tray puts back the archive's `adapters.json`, so the managed providers running afterwards are the ones the restored database knows (an archive without the file leaves none), and Squirmy starts again and applies any migrations newer than the backup. **Admin → Logs** (Tray) says whether the restore completed.

### Migrating between the desktop app and Docker

Because the backup archive uses standard `pg_dump` custom format and the same `secret.key` and `assets/` layout described in [Backup, restore and moving](./backup.md), you can move in either direction:

- **Desktop app to Docker:** create and download a backup `.tar.gz` from **Admin → Backups**, extract it (`tar xzf squirmy-backup-*.tar.gz`), and follow [Restore, or move to another machine](./backup.md#restore-or-move-to-another-machine) using the extracted `db.dump`, `secret.key` and `assets/`. If your music folder path changes inside the container (for example `/Users/you/Music` to `/music`), update `library_roots` as described in [When a folder's path inside the container changes](./backup.md#when-a-folder-s-path-inside-the-container-changes).
- **Docker to desktop app:** create a `pg_dump -Fc --no-owner --no-privileges` dump and copy `secret.key` and `assets/` from the Docker data volume (see [Back up](./backup.md#back-up)). Pack them into a `.tar.gz` alongside a `metadata.json` file (`{"formatVersion":1}`), restore it from **Admin → Backups**, and update `library_roots` if the music path changed.

## Updates and automatic rollback

In **Admin → Host & runtime**, check for updates to fetch the signed update manifest (`manifest-envelope.json`, from `updateManifest` in `config.json`; the default is this project's latest GitHub release).

Only release builds carry the signing public key. A build made without one (a local `go build`, say) refuses to check for or install updates rather than trust an unsigned manifest. A signed release older than or equal to the running version is not offered, so an old manifest cannot downgrade the app.

Before installing anything, `squirmy-tray` verifies:

1. The Ed25519 signature over the exact manifest payload bytes using the public key embedded in the binary at build time.
2. The SHA-256 checksum of the downloaded runtime archive (`.tar.gz` on macOS/Linux, `.zip` on Windows).

Verified updates extract into `<data-dir>/runtime/<version>/`, update `<data-dir>/runtime/active-version`, and restart the server against the new runtime. If the updated server fails its `/ready` and `/health` checks, `squirmy-tray` automatically restores `active-version` to the previous working version and restarts it.

## Logs and diagnostics

All four components (`tray`, `server`, `postgres`, `relay`) and each managed provider (`adapter:<name>`) stream into a 2,000-entry in-memory ring buffer and a rotating log file (`squirmy-tray.log`, rotated to `squirmy-tray.log.1` at 10 MiB).

In **Admin → Logs** (or from the Boot & Recovery page if the server failed to start), click **Download diagnostics** to download a `.tar.gz` bundle containing sanitized status, configuration and recent logs. Passwords in PostgreSQL URLs, bearer tokens, API keys and secrets are redacted automatically before export. A managed provider's shared secret is removed from its output before it is logged at all.

## Start at Login and Prevent Sleep

Both options are available directly in the system tray menu and in **Admin → Host & runtime**:

- **Start at Login** runs `squirmy-tray --no-open` automatically when you sign in:
  - macOS: `~/Library/LaunchAgents/app.squirmy.tray.plist`
  - Windows: `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` (`Squirmy`)
  - Linux: `$XDG_CONFIG_HOME/autostart/squirmy.desktop` (default `~/.config/autostart/squirmy.desktop`)
- **Prevent Sleep** keeps the machine awake while Squirmy is running so streams do not drop when the display turns off:
  - macOS: `caffeinate -i -w <pid>`
  - Windows: `SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED)`
  - Linux: `systemd-inhibit --what=idle:sleep --mode=block` (no-op if `systemd-inhibit` is not installed)

When the machine wakes from sleep, `squirmy-tray` detects the wake event and triggers an immediate reconnect of the relay tunnel if remote access is enabled.

## Host and runtime options

Under **Admin → Host & runtime** (saving settings that change server startup automatically restarts Squirmy):

- **Allow devices on local network:** binds Squirmy to `0.0.0.0` (default on) so phones, tablets and Apple TVs on your Wi-Fi can connect. Turning it off binds strictly to `127.0.0.1`.
- **Bonjour local discovery:** (default on) sets `SQUIRMY_LAN_DISCOVERY=true` so the Apple TV and iOS apps find the server automatically.
- **Server Port:** defaults to `4747`.
- **External `DATABASE_URL`:** leave blank to use the bundled PostgreSQL 17.12.0 cluster (default port `54329`, automatically incremented if busy). Set a PostgreSQL connection URI (PostgreSQL 15+ with `pg_trgm`) to skip starting embedded Postgres and connect to an external database instead.
- **Custom `PUBLIC_URL`:** overrides the public origin passed to Squirmy (for example if you put your desktop install behind your own [reverse proxy](./reverse-proxy.md)). When blank and Relay is enabled, Squirmy uses the relay's `https://<slug>.<domain>` URL automatically.
- **Log Level:** `info`, `warn`, `error` or `debug`.
- **Update Manifest URL:** override where signed runtime update manifests are fetched from.

To configure an automatic import inbox folder, set it in **Admin → Server settings** (see [Adding music](./adding-music.md#the-inbox-folder)).

## Command-line flags

| Flag | Default | What it does |
|---|---|---|
| `--headless` | `false` | Run without a system tray icon (for servers, NAS, `systemd --user` and CI). Prints the loopback supervisor URL and the path of `control.json`, which holds its token. |
| `--data-dir <path>` | OS default | Override the data directory (also puts logs in `<data-dir>/logs`). |
| `--runtime-dir <path>` | `<data-dir>/runtime` | Override the directory searched first for bundled Node, PostgreSQL, FFmpeg, fpcalc and server/web files. |
| `--control-addr <addr>` | `127.0.0.1:0` | Loopback bind address for the supervisor API and Boot & Recovery page. Non-loopback hosts are refused. |
| `--no-open` | `false` | Do not open a browser window automatically on launch. |
| `--print-control-url` | `false` | Print `CONTROL_URL`, `CONTROL_TOKEN` and `CONTROL_AUTH_URL` to stdout. Don't use it under a service manager that logs stdout. |
| `--version` | `false` | Print `squirmy-tray <version>` and exit. |

## Next steps

- Stream away from home without port forwarding: [Remote access relay](./relay.md).
- Connect phones and TVs: [The iOS app](../use/ios.md), [The Apple TV app](../use/apple-tv.md), or a [Subsonic client](./subsonic.md).
- Learn how supervision, packaging and signed updates work under the hood: [Tray app and relay](../tray-and-relay.md).
