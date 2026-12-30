---
description: Install Squirmy Server on macOS, Windows, or Linux without Docker. Use the server tray app to manage backups, updates, and logs.
---

# Install Squirmy Server

Run **Squirmy Server** on macOS, Windows, or Linux without Docker. The server package installs a native menu bar / system tray controller (`squirmy-tray`) with Node.js 24, PostgreSQL 17, FFmpeg, and Chromaprint (`fpcalc`) bundled—no external dependencies required.

::: info Looking for the desktop player?
This guide installs **Squirmy Server** (which hosts your library and database). To listen on macOS or Windows against an existing server, install the [Squirmy Desktop app](/use/desktop).
:::

## Installing

Download the latest **Squirmy Server** installer for your platform from [GitHub releases](https://github.com/IsaacThoman/squirmy/releases).

### macOS

Download `Squirmy-Server-<version>-darwin-arm64.dmg` (Apple Silicon) or `Squirmy-Server-<version>-darwin-x64.dmg` (Intel), drag **Squirmy Server.app** to **Applications**, and launch it.

### Windows

Download `Squirmy-Server-Setup-<version>-windows-x64.exe` or `Squirmy-Server-Setup-<version>-windows-arm64.exe` (per-user installer, no admin prompt), or the portable archive `Squirmy-Server-<version>-windows-<arch>-portable.zip` (extract and run `squirmy-tray.exe`). The required Visual C++ runtime DLLs are bundled, so clean Windows 11 installs need no extra prerequisites.

If you connect from phones, computers, or Apple TVs on your local Wi-Fi, allow `node.exe` on **Private networks** if Windows Defender Firewall prompts after setup (or run the installer as administrator with `/ALLUSERS` to add the private-network firewall rule during install). Portable builds still store data under `%LOCALAPPDATA%\Squirmy` unless `--data-dir` is passed.

### Linux

Packages are published for `x64` (`amd64`) and `arm64`:

- **Debian / Ubuntu (`.deb`):**
  ```sh
  sudo apt install ./squirmy-server-<version>-linux-x64.deb
  ```
- **Fedora / RHEL / openSUSE (`.rpm`):**
  ```sh
  sudo dnf install ./squirmy-server-<version>-linux-x64.rpm
  ```
- **AppImage:**
  ```sh
  chmod +x Squirmy-Server-<version>-linux-x64.AppImage
  ./Squirmy-Server-<version>-linux-x64.AppImage
  ```
- **Portable tarball (`.tar.gz`):** extract `Squirmy-Server-<version>-linux-<arch>.tar.gz` and run `./squirmy-tray`.

The `.deb` and `.rpm` packages install `/usr/bin/squirmy-tray`, the bundled runtime under `/usr/lib/squirmy/runtime`, a desktop launcher, and a `systemd --user` unit (`/usr/lib/systemd/user/squirmy.service`).

#### Headless Linux with `systemd --user`

On a home server, Raspberry Pi, or NAS without a desktop session, enable the installed user unit (which runs `/usr/bin/squirmy-tray --headless --no-open`):

```sh
systemctl --user enable --now squirmy
loginctl enable-linger "$USER"
```

`enable-linger` starts Squirmy on boot and keeps it running after you log out. Check status and logs with:

```sh
systemctl --user status squirmy
journalctl --user -u squirmy -n 50
```

Manage Squirmy on port `4747`. If startup fails, `squirmy-tray --headless` logs `CONTROL_URL` and `CONTROL_INFO` (`control.json`, which holds the access token); forward that loopback port over SSH (`ssh -L <port>:127.0.0.1:<port> user@host`) and append `?token=<token>` to view logs and retry.

## First run and tray menu

On first launch, Squirmy initializes PostgreSQL and redirects your browser to `http://localhost:4747/setup`. Until you create the admin account, Squirmy listens on localhost only. On the host machine, **Choose folder…** opens your OS file picker; mark each folder **Read-only** or **Managed** ([Adding music](./adding-music.md)).

Click the tray icon anytime for status (`Starting…`, `Running`, `Running (Remote)`, `Stopped`, `Error`) and quick actions:

- **Open Squirmy Web** — open the web player.
- **Connect & Remote Access…** — open **Admin → Connect & remote** (LAN/remote URLs, QR codes, [Remote access](./relay.md)).
- **Admin & Host Settings…** — open **Admin → Host & runtime** (status, disk usage, network settings, updates).
- **Restart / Stop / Start Server** — control the server while keeping the tray open.
- **Start Server at Login** — run `squirmy-tray --no-open` when you sign in.
- **Prevent Sleep** — keep the machine awake while running; reconnects any active relay on wake.
- **Open Logs / Data Folder** — reveal either folder in your file manager.
- **Quit Squirmy Server** — cleanly stops the relay, Node server, any managed providers, and PostgreSQL in order.

### Managed providers

Squirmy Server ships Squirmy's built-in [music provider](./acquisition.md) adapters and runs them directly for you. In **Admin → Providers → Add provider**, pick a bundled adapter above **Custom provider**—no separate service, URL, or shared secret needed. Managed providers restart automatically on crash, log to **Admin → Logs** under `adapter:<name>`, and are included in backups (`adapters.json`).

If startup fails, the boot page stays in recovery mode with the error, **Start / Retry**, **Download Diagnostics**, and recent logs.

::: info Localhost-only actions
**Choose folder…**, **Open data/logs folder**, and **Restore backup** only work from the host machine (`127.0.0.1` / `::1`). Remote browsers receive `403 local_only` and can use the built-in folder picker instead.
:::

## Where data and logs live

All state is stored per user (your music stays in its original folders and is never duplicated):

| OS | Data directory | Logs directory |
|---|---|---|
| macOS | `~/Library/Application Support/Squirmy` | `~/Library/Logs/Squirmy` |
| Windows | `%LOCALAPPDATA%\Squirmy` | `%LOCALAPPDATA%\Squirmy\Logs` |
| Linux | `$XDG_DATA_HOME/squirmy` (`~/.local/share/squirmy`) | `$XDG_STATE_HOME/squirmy/logs` (`~/.local/state/squirmy/logs`) |

Passing `--data-dir <path>` stores logs in `<data-dir>/logs`. Inside the data directory are `config.json`, `pgdata/` (PostgreSQL cluster), `server-data/` (`secret.key`, `assets/`, caches), `backups/`, `runtime/`, and `relay-identity.pem`. Squirmy never deletes or reinitializes `pgdata/`; check **Admin → Logs** (or **Download diagnostics**) if startup fails.

Keep `pg.pass` with its matching `pgdata/` directory. If Squirmy cannot read the password for an existing cluster, it stops startup. Restore the original file or correct its permissions. Generating a new password file cannot change the password inside PostgreSQL.

## Backups and moving to or from Docker

Open **Admin → Backups** to create, download, delete, and restore `.tar.gz` archives containing `metadata.json`, `db.dump` (`pg_dump --format=custom --no-owner --no-privileges`), `secret.key`, `assets/`, and `adapters.json` when managed providers are configured (derived caches and music files are excluded).

Backups require an available database. Before stopping the server for a restore, Squirmy checks the archive checksum, requires a database dump and verifies the files against the backup metadata. If validation fails, use another backup or transfer the archive again.

::: warning Restoring replaces your current server state
**Restore backup** is only available on the host machine and overwrites the embedded database, `secret.key`, and `assets/`. If database restoration fails, Squirmy leaves your existing database untouched; if swapping `secret.key` fails afterward, Squirmy stays stopped rather than running with a mismatched key.
:::

Because desktop archives use standard `pg_dump` custom format and the same `secret.key` / `assets/` layout, you can migrate freely between desktop and Docker:

- **Desktop → Docker:** download a backup `.tar.gz`, unpack it (`tar xzf squirmy-backup-*.tar.gz`), and restore `db.dump`, `secret.key`, and `assets/` following [Back up and restore](./backup.md). Update `library_roots` if the music path changes inside the container.
- **Docker → Desktop:** take a `pg_dump -Fc --no-owner --no-privileges` dump plus `secret.key` and `assets/` ([Back up and restore](./backup.md)), pack them into a `.tar.gz` with a `metadata.json` file containing `{"formatVersion":1}`, restore via **Admin → Backups**, and update `library_roots` if the music path changed.

## Updates

Check for and install signed runtime updates in **Admin → Host & runtime**. Official releases verify both the release signature and archive checksum before restarting. If an updated server fails its `/ready` and `/health` checks, Squirmy automatically rolls back to the previous working runtime. To override the update manifest URL, set `updateManifest` in `config.json`.

## Host settings and CLI flags

Configure these in **Admin → Host & runtime** (changes that affect startup restart the server automatically):

- **Allow devices on local network** (default on): binds to `0.0.0.0` for LAN access; turn off to bind strictly to `127.0.0.1`.
- **Bonjour local discovery** (default on): sets `SQUIRMY_LAN_DISCOVERY=true` for automatic iOS and Apple TV discovery.
- **Server Port**: defaults to `4747`.
- **External `DATABASE_URL`**: leave blank for bundled PostgreSQL 17 (default port `54329`, incremented if busy), or provide any PostgreSQL 15+ URI with `pg_trgm`.
- **Custom `PUBLIC_URL`**: set if placing the desktop install behind your own [reverse proxy](./reverse-proxy.md) (when blank with a relay active, Squirmy uses the relay URL automatically).
- **Log Level**: `info`, `warn`, `error`, or `debug`.

To configure an import inbox folder, use **Admin → Server settings** ([Adding music](./adding-music.md)).

### Command-line flags

| Flag | Default | Description |
|---|---|---|
| `--headless` | `false` | Run without a tray icon (for servers, NAS, `systemd --user`). |
| `--data-dir <path>` | OS default | Override the data directory (puts logs in `<data-dir>/logs`). |
| `--runtime-dir <path>` | `<data-dir>/runtime` | Override the directory searched first for bundled binaries and web/server files. |
| `--control-addr <addr>` | `127.0.0.1:0` | Loopback bind address for the Boot & Recovery page (non-loopback refused). |
| `--no-open` | `false` | Do not automatically open a browser window on launch. |
| `--print-control-url` | `false` | Print `CONTROL_URL`, `CONTROL_TOKEN`, and `CONTROL_AUTH_URL` to stdout (avoid under logged services). |
| `--version` | `false` | Print `squirmy-tray <version>` and exit. |

## Next steps

- Stream away from home without port forwarding: [Remote access](./relay.md)
- Connect computers, phones, and TVs: [Desktop app](../use/desktop.md), [iOS](../use/ios.md#getting-the-app) (by invitation), [Android](../use/android.md#installing) (APK download), [Apple TV](../use/apple-tv.md), or [Subsonic](./subsonic.md)
