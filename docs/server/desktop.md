# Desktop app

Run Squirmy on macOS, Windows or Linux without Docker. The desktop app installs a native menu bar / system tray controller (`squirmy-tray`) with everything the server needs bundled alongside it:

- **Node.js 24** running the compiled Squirmy API, background worker and web app
- **PostgreSQL 17** with the `pg_trgm` extension, initialized and managed automatically on loopback (`127.0.0.1`)
- **FFmpeg** (`ffmpeg` and `ffprobe`) for tag probing, loudness measurement, sonic analysis and transcoding
- **Chromaprint (`fpcalc`)** for AcoustID audio fingerprinting

When you quit the tray app, Squirmy stops cleanly in order: the relay tunnel (if enabled), the Node server, and then PostgreSQL.

## Installing

Download the installer for your platform from the [GitHub releases](https://github.com/IsaacThoman/squirmy/releases) page.

### macOS

Download `Squirmy-<version>-darwin-arm64.dmg` (Apple Silicon) or `Squirmy-<version>-darwin-x64.dmg` (Intel).

1. Open the `.dmg` and drag **Squirmy.app** to **Applications**.
2. Open **Squirmy** from Applications. Its icon appears in the menu bar and the first-run setup opens in your default browser.

### Windows

Download `Squirmy-Setup-<version>-windows-x64.exe` (or the portable archive `Squirmy-<version>-windows-x64-portable.zip`).

1. Run the installer. It installs per-user by default (no administrator prompt required) and places Squirmy in the Start menu.
2. Launch **Squirmy**. Its icon appears in the system tray notification area and the first-run setup opens in your default browser.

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

`enable-linger` keeps the user service running after you log out and starts it on boot. Check status and print the local control panel URL with:

```sh
systemctl --user status squirmy
journalctl --user -u squirmy -n 50
```

When started with `--headless`, `squirmy-tray` prints `CONTROL_URL`, `CONTROL_TOKEN` and `CONTROL_AUTH_URL` to stdout. To reach the control panel from another machine on your network, forward the loopback port over SSH (`ssh -L <port>:127.0.0.1:<port> user@host`) rather than exposing it directly.

## First-run onboarding

On first launch, `squirmy-tray` opens the local setup screen in your browser:

1. **Add Music Folders.** Pick one or more folders containing your music with **Choose Folder…** (or enter a path directly). Mark each folder **Read-only** (Squirmy never writes to or renames files in it) or **Managed** (Squirmy can organize and file imports into it; see [Organizing files](./organizing.md)).
2. **Network & Startup.**
   - **Allow devices on your local network** binds Squirmy to `0.0.0.0` (default on) so phones, tablets and Apple TVs on your Wi-Fi can connect. Turning it off binds strictly to `127.0.0.1`.
   - **Enable Bonjour local discovery** (default on) sets `SQUIRMY_LAN_DISCOVERY=true` so the Apple TV and iOS apps find the server automatically.
   - **Start Squirmy at login** launches `squirmy-tray --no-open` quietly when you sign in.
3. **Remote Access (Optional).** Turn on [Remote access relay](./relay.md) to get an `https://<slug>.<domain>` address for listening away from home without port forwarding. You can skip this and enable it later from the **Remote Access** tab.
4. **Start Squirmy.** The tray controller initializes PostgreSQL 17, runs database migrations and starts the server. When `/ready` succeeds, click **Open Squirmy Setup** to open `http://localhost:4747` and create the first (admin) account, just as in [Quick start](./quick-start.md#_4-create-the-admin-account).

Once onboarding finishes, future launches start the server automatically without reopening setup. Launching `squirmy-tray` a second time while it is already running opens the existing instance's control panel instead of starting a duplicate.

## Local control panel

Click the Squirmy icon in the menu bar or system tray and choose **Open Control Panel** to manage the server.

The control panel is served by `squirmy-tray` on a random loopback port (`127.0.0.1:<port>` by default) and refuses non-loopback bind addresses and `Host` headers. Every launch generates a fresh 32-byte random secret token; opening the tokenized URL sets an `HttpOnly`, `SameSite=Strict` cookie (`squirmy_tray_token`), and state-changing API requests verify `Sec-Fetch-Site` and `Origin`.

The dashboard has seven tabs:

- **Status & Overview:** start, stop and restart the server, open the Squirmy web app, check embedded Postgres and relay status, view disk usage (database, artwork & assets, transcode cache, local backups) and open the data or logs folder.
- **Connect Devices:** shows local (`localhost`), LAN IPv4 and remote relay URLs with scannable QR codes for the iOS and Apple TV apps, plus Bonjour status.
- **Remote Access:** enable, disable, claim a custom or random slug, inspect traffic counters, reconnect, or rotate the Ed25519 relay identity key. See [Remote access relay](./relay.md).
- **Backup & Restore:** create, download and restore `.tar.gz` backups.
- **Updates:** check for signed runtime updates and install them with automatic rollback.
- **Logs & Diagnostics:** stream live logs filtered by component (`tray`, `server`, `postgres`, `relay`) and export a redacted diagnostics archive.
- **Advanced:** edit music folders, server port, LAN binding, Bonjour discovery, Start at Login, Prevent Sleep, log level, inbox folder, custom `PUBLIC_URL`, update manifest URL and external `DATABASE_URL`. Saving server settings restarts Squirmy automatically if it is running.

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
config.json           tray settings (folders, ports, relay, autostart, overrides)
pgdata/               embedded PostgreSQL 17 cluster
pg.pass               generated password for the embedded PostgreSQL user (0600)
server-data/          Squirmy SQUIRMY_DATA_DIR (secret.key, assets/, art/, transcodes/, previews/, staging/)
backups/              local .tar.gz backups created from the control panel
runtime/              downloaded runtime updates (<version>/) and active-version pointer
relay-identity.json   Ed25519 private key (PEM, 0600) for authenticating with a relay
squirmy-tray.lock     single-instance lock file
control.json          active loopback control URL and token while running (0600, removed on exit)
```

Your music files remain in their original folders; Squirmy never duplicates them into the data directory.

## Backup and restore

In the control panel, open **Backup & Restore**:

- **Create Backup Now** saves `squirmy-backup-<timestamp>.tar.gz` into the `backups/` folder.
- **Create & Download .tar.gz** creates the same archive and downloads it through your browser.

Each backup archive contains `metadata.json`, `db.dump` (a `pg_dump --format=custom --no-owner --no-privileges` dump), `server-data/secret.key` and `server-data/assets/`. Derived caches (`art/`, `transcodes/`, `previews/`) and music files are excluded.

To restore, pick a `.tar.gz` archive and choose **Restore Backup**. The supervisor stops the Node server and relay while keeping embedded Postgres running, runs `pg_restore --clean --if-exists --no-owner --no-privileges`, restores `secret.key` and `assets/`, and starts the server again.

### Migrating between the desktop app and Docker

Because the backup archive uses standard `pg_dump` custom format and the same `secret.key` and `assets/` layout described in [Backup, restore and moving](./backup.md), you can move in either direction:

- **Desktop app to Docker:** create and download a backup `.tar.gz` from the control panel, extract it (`tar xzf squirmy-backup-*.tar.gz`), and follow [Restore, or move to another machine](./backup.md#restore-or-move-to-another-machine) using the extracted `db.dump`, `secret.key` and `assets/`. If your music folder path changes inside the container (for example `/Users/you/Music` to `/music`), update `library_roots` as described in [When a folder's path inside the container changes](./backup.md#when-a-folder-s-path-inside-the-container-changes).
- **Docker to desktop app:** create a `pg_dump -Fc --no-owner --no-privileges` dump and copy `secret.key` and `assets/` from the Docker data volume (see [Back up](./backup.md#back-up)). Pack them into a `.tar.gz` alongside a `metadata.json` file (`{"formatVersion":1}`), restore it from **Backup & Restore**, and update `library_roots` if the music path changed.

## Updates and automatic rollback

In the **Updates** tab, click **Check Now** to fetch the signed update manifest (`manifest-envelope.json`, configured under **Advanced → Update Manifest URL**).

Before installing anything, `squirmy-tray` verifies:

1. The Ed25519 signature over the exact manifest payload bytes using the public key embedded in the binary at build time.
2. The SHA-256 checksum of the downloaded runtime archive (`.tar.gz` on macOS/Linux, `.zip` on Windows).

Verified updates extract into `<data-dir>/runtime/<version>/`, update `<data-dir>/runtime/active-version`, and restart the server against the new runtime. If the updated server fails to answer `200 OK` on `/ready` within 45 seconds, `squirmy-tray` automatically restores `active-version` to the previous working version and restarts it.

## Logs and diagnostics

All four components (`tray`, `server`, `postgres`, `relay`) stream into a 2,000-entry in-memory ring buffer and a rotating log file (`squirmy-tray.log`, rotated to `squirmy-tray.log.1` at 10 MiB).

Click **Download Diagnostics** in **Logs & Diagnostics** to download a `.tar.gz` bundle containing sanitized status, configuration and recent logs. Passwords in PostgreSQL URLs, bearer tokens, API keys and secrets are redacted automatically before export.

## Start at Login and Prevent Sleep

Both options are in **Advanced → Server & Network**:

- **Start at Login** runs `squirmy-tray --no-open` automatically when you sign in:
  - macOS: `~/Library/LaunchAgents/app.squirmy.tray.plist`
  - Windows: `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` (`Squirmy`)
  - Linux: `$XDG_CONFIG_HOME/autostart/squirmy.desktop` (default `~/.config/autostart/squirmy.desktop`)
- **Prevent Computer Sleep** keeps the machine awake while Squirmy is running so streams do not drop when the display turns off:
  - macOS: `caffeinate -i -w <pid>`
  - Windows: `SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED)`
  - Linux: `systemd-inhibit --what=idle:sleep --mode=block` (no-op if `systemd-inhibit` is not installed)

When the machine wakes from sleep, `squirmy-tray` detects the wake event and triggers an immediate reconnect of the relay tunnel if remote access is enabled.

## Advanced options

Under **Advanced**:

- **External `DATABASE_URL`:** leave blank to use the bundled PostgreSQL 17 cluster (default port `54329`, automatically incremented if busy). Set a PostgreSQL connection URI (PostgreSQL 15+ with `pg_trgm`) to skip starting embedded Postgres and connect to an external database instead.
- **Custom `PUBLIC_URL`:** overrides the public origin passed to Squirmy (for example if you put your desktop install behind your own [reverse proxy](./reverse-proxy.md)). When blank and Relay is enabled, Squirmy uses the relay's `https://<slug>.<domain>` URL automatically.
- **Inbox Folder Path:** sets `SQUIRMY_INBOX_PATH` for automatic folder imports (see [Adding music](./adding-music.md#the-inbox-folder)).
- **Server Port:** defaults to `4747`.
- **Log Level:** `info`, `warn`, `error` or `debug`.

## Command-line flags

| Flag | Default | What it does |
|---|---|---|
| `--headless` | `false` | Run without a system tray icon (for servers, NAS, `systemd --user` and CI). Prints control URL and token to stdout. |
| `--data-dir <path>` | OS default | Override the data directory (also puts logs in `<data-dir>/logs`). |
| `--runtime-dir <path>` | `<data-dir>/runtime` | Override the directory searched first for bundled Node, PostgreSQL, FFmpeg, fpcalc and server/web files. |
| `--control-addr <addr>` | `127.0.0.1:0` | Loopback bind address for the local control panel. Non-loopback hosts are refused. |
| `--no-open` | `false` | Do not open a browser window automatically on launch. |
| `--print-control-url` | `false` | Print `CONTROL_URL`, `CONTROL_TOKEN` and `CONTROL_AUTH_URL` to stdout even in GUI mode. |
| `--version` | `false` | Print `squirmy-tray <version>` and exit. |

## Next steps

- Stream away from home without port forwarding: [Remote access relay](./relay.md).
- Connect phones and TVs: [The iOS app](../use/ios.md), [The Apple TV app](../use/apple-tv.md), or a [Subsonic client](./subsonic.md).
- Learn how supervision, packaging and signed updates work under the hood: [Tray app and relay](../tray-and-relay.md).
