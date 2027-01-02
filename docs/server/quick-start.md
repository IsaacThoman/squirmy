---
description: Run the Squirmy music server and PostgreSQL with Docker Compose. Connect your music folder, create an admin account, and start your first scan.
---

# Install with Docker

Run Squirmy and its PostgreSQL database in Docker, start scanning your music library, and create your admin account in a few minutes.

::: tip Prefer not to use Docker?
Use [Squirmy Server](./desktop.md) on macOS, Windows, or Linux to run Squirmy with PostgreSQL, Node.js, FFmpeg, and `fpcalc` bundled. For remote HTTPS access without port forwarding or a reverse proxy, see [Remote access](./relay.md).
:::

## Prerequisites

- **Docker Engine and Docker Compose v2** (`docker compose version` prints a version). The `ghcr.io/isaacthoman/squirmy` image supports `amd64` and `arm64`, and bundles the API, background worker, web app, `ffmpeg`, and `fpcalc`. `compose.yaml` adds PostgreSQL 17.
- **A readable music folder.** Squirmy supports MP3, FLAC, M4A/MP4/AAC, Ogg Vorbis, Opus, WAV, AIFF, WavPack, APE, WMA, and DSF files.
- **Disk space** for the database and data folder (artwork, uploads in progress, and the transcode cache, which defaults to a 10 GiB cap). Plan on a few GB plus your cache size.

## 1. Download `compose.yaml`

Create a folder for Squirmy and download `compose.yaml`:

```sh
mkdir squirmy && cd squirmy
curl -fsSLO https://raw.githubusercontent.com/IsaacThoman/squirmy/main/compose.yaml
```

This defines two services (`app` and `postgres`) with two persistent named volumes (`squirmy_db` and `squirmy_data`).

## 2. Configure `.env`

Create a `.env` file next to `compose.yaml` so Docker Compose loads your settings automatically:

```sh
# The folder with your music. It is mounted in the container at /music.
MUSIC_DIR=/srv/music
# The database password. Set it before the first start: changing it later does not
# change the password of a database that already exists.
POSTGRES_PASSWORD=change-me
# Optional: the port on the host (default 4747).
# SQUIRMY_PORT=4747
```

The container runs as `node` (uid `1000`, gid `1000`), which needs read access to `MUSIC_DIR`. Squirmy never modifies your files unless you mark a folder as managed ([Adding music](./adding-music.md)), in which case uid `1000` also needs write access.

To enforce read-only access at the container level, update the volume in `compose.yaml`:

```yaml
    volumes:
      - type: bind
        source: ${MUSIC_DIR:-./music}
        target: /music
        read_only: true
```

## 3. Start Squirmy

```sh
docker compose up -d
```

On first start, Docker pulls the images, initializes PostgreSQL, runs migrations, adds `/music` as a read-only library folder, and begins scanning. Verify it is ready:

```sh
docker compose ps
curl http://localhost:4747/ready
```

`/ready` returns `{"status":"ready"}` once the database is reachable. If not, check [Troubleshooting](./troubleshooting.md).

## 4. Create the admin account

1. Open `http://localhost:4747` (or your host IP and `SQUIRMY_PORT`).
2. Enter a username and a password (at least 8 characters) to create the admin account.
3. Confirm your music folder (`/music` is pre-added as **Read-only** and already scanning). You can optionally click **Let Squirmy organize it…** → **Make managed** (requires a writable mount; see [Adding music](./adding-music.md)) or **Add another**.
4. Click **Start listening**.

Additional users can register from the sign-in page for your approval, or you can create accounts in [Users and access](./users.md).

## Connect your phone

Open **Admin → Connect & remote** for a QR code. It holds `PUBLIC_URL` if you set one, otherwise the address you have Squirmy open at. If you opened `http://localhost:4747`, enter the address other devices use, such as `http://192.168.1.20:4747`.

## What happens during the first scan

Track progress in **Admin → Library**:

1. **Finding files & reading tags** — runs at disk speed. Albums become browsable and playable from their tags immediately.
2. **Identifying albums** — matches albums against MusicBrainz using embedded IDs or track metadata. Uncertain matches go to the review queue ([Library](./library.md)).
3. **Filling in & measuring** — fetches covers, artist images, bios, and lyrics, then computes audio hashes, loudness normalization, and sonic analysis in the background ([Playback](./playback.md)).

MusicBrainz's public API enforces a 1 request/second rate limit, so identification takes roughly 10–15 seconds per album:

| Library size | Typical identification time |
|---|---|
| 100 albums | 20–30 minutes |
| 1,000 albums | A few hours |
| 10,000 albums | More than a day |

Everything stays playable from tags in the meantime, and work resumes after restarts. You can remove the rate limit by pointing Squirmy at your own MusicBrainz mirror ([Metadata and privacy](./metadata-and-privacy.md)).

## Updating

Back up your database first ([Back up and restore](./backup.md)), then pull and restart:

```sh
cd squirmy
docker compose pull
docker compose up -d
```

Migrations run automatically on startup while keeping your volumes intact. `compose.yaml` tracks the `latest` release tag; to pin a version, set `image: ghcr.io/isaacthoman/squirmy:0.1.0` (see [releases](https://github.com/IsaacThoman/squirmy/releases)).

To run unreleased code from source, clone the repository and build locally:

```sh
git clone https://github.com/IsaacThoman/squirmy.git && cd squirmy
docker compose up -d --build
```

## Uninstalling

Stop and remove the containers while keeping your database and data volumes:

```sh
docker compose down
```

::: danger Destructive command
Running `docker compose down -v` permanently deletes the database (`squirmy_db`: accounts, likes, playlists, history, and matches) and data folder (`squirmy_data`: artwork, transcodes, and `secret.key`). Your music folder is never deleted.
:::

```sh
docker compose down -v
```

## Next steps

- Put Squirmy behind HTTPS (or deploy on Coolify): [HTTPS and reverse proxies](./reverse-proxy.md)
- Access your server remotely without port forwarding: [Remote access](./relay.md)
- Tune settings and environment variables: [Configuration](./configuration.md)
- Connect clients: [iOS](../use/ios.md), [Android](../use/android.md), or [Subsonic](./subsonic.md)
