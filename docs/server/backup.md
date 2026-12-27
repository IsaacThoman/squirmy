---
description: Back up your Squirmy database, music, artwork, and secret key. Restore a Docker installation or move your server to a new machine.
---

# Back up and restore

Back up a Docker Squirmy server, restore or move it to a new host, and upgrade safely. Commands below assume the repository's `compose.yaml` (`app` and `postgres` services) run from the folder containing it.

::: tip Running Squirmy Server without Docker?
Create and restore `.tar.gz` backups directly from **Admin → Backups**—and use the same archives to migrate between Squirmy Server and Docker. See [Install Squirmy Server](./desktop.md).
:::

## What to back up

| Item | Location | What it contains |
|---|---|---|
| **Database** | `postgres` service (`squirmy_db`) | Accounts, likes, playlists, play history, wantlists, identification & manual matches, organize history, settings. |
| **Music folders** | Every library root (`MUSIC_DIR`, etc.) | Original audio files, including uploads in managed folders. Database dumps contain no audio. |
| **`secret.key`** | `/data/secret.key` (`squirmy_data`) | Encryption key for app passwords, API keys, provider secrets, scrobbling tokens, 2FA/recovery secrets, and signed stream URLs. *(Skip if you set `SQUIRMY_SECRET` manually—back up that value instead.)* |
| **`assets/`** | `/data/assets/` (`squirmy_data`) | Original artwork (downloaded covers, extracted art, custom playlist covers). |

::: warning Do not lose `secret.key`
If `secret.key` (or your `SQUIRMY_SECRET`) is lost, Squirmy cannot decrypt existing secrets: users must recreate app passwords, reconnect scrobbling, and reset 2FA/recovery secrets, and admins must re-enter API keys and provider credentials.
:::

### What is safe to delete in `/data`

| Path | Safe to delete? | Notes |
|---|---|---|
| `secret.key` | **No** | Required to decrypt saved credentials and secrets. |
| `assets/` | **Better not** | Keeps custom playlist covers and avoids re-downloading artwork. |
| `art/` | Yes | Resized artwork cache; rebuilt on first request. |
| `transcodes/` | Yes | Transcoded audio cache; rebuilt on demand and reconciled hourly. |
| `previews/` | Yes | 30-second [share link](../use/sharing.md) previews; rebuilt on play and pruned after a week idle. |
| `history-imports/` | Wait for imports | Holds source files for pending listening-history imports. |
| `catalog-index/` | Wait for build | Holds temporary dumps while building the local search index. |
| `staging/` | When idle | Holds in-progress uploads/imports; leftovers clear every 15 minutes. |

::: info If `assets/` is lost
Squirmy automatically rebuilds embedded tag art, unchanged folder covers (`cover.jpg`, etc.), and still-available downloaded covers on demand and during a daily check. However, **custom uploaded playlist covers have no external source**, and images whose source file or URL changed or disappeared cannot be rebuilt—back up `assets/` to preserve them.
:::

## Back up

Wait for any in-progress music, listening-history, or search-index imports to finish, and pause library edits while taking the backup:

1. **Dump the database** (PostgreSQL can stay running):

   ```sh
   docker compose exec -T postgres pg_dump -U squirmy -d squirmy -Fc > squirmy-$(date +%F).dump
   ```

2. **Archive `secret.key` and `assets/`** (excluding rebuildable caches):

   ```sh
   docker compose exec -T app tar -czf - -C /data --exclude=./art --exclude=./transcodes \
     --exclude=./previews --exclude=./staging --exclude=./catalog-index --exclude=./history-imports . \
     > squirmy-data-$(date +%F).tgz
   ```

3. **Back up your music folders** separately (plus `SQUIRMY_SECRET` if set manually).

Steps 1 and 2 can be scheduled directly from cron.

## Restore or move to another machine

::: danger Restore into an empty database only
Do **not** start the `app` service until after you restore the database dump and `/data` archive. Starting `app` early runs migrations (creating conflicting tables) and generates a new `secret.key`.
:::

On the target machine:

1. Download `compose.yaml` ([Install with Docker](./quick-start.md)) and copy your `.env` (with the **same** `POSTGRES_PASSWORD`) and any Compose edits. Run the same or a newer Squirmy release.
2. Make your music available at the **same container path** (`/music` in the default `compose.yaml`); only the host `MUSIC_DIR` may differ.
3. Pull the image and start only PostgreSQL to initialize an empty database:

   ```sh
   docker compose pull
   docker compose up -d --wait postgres
   ```

4. Restore the database dump:

   ```sh
   docker compose exec -T postgres pg_restore -U squirmy -d squirmy --no-owner --exit-on-error < squirmy-2026-11-20.dump
   ```

5. Restore `secret.key` and `assets/` into `squirmy_data` without starting the server:

   ```sh
   docker compose run --rm -T --no-deps --entrypoint tar app xzf - -C /data < squirmy-data-2026-11-20.tgz
   ```

6. Start Squirmy:

   ```sh
   docker compose up -d
   ```

Squirmy applies any newer migrations and loads your restored library. Run **Scan now** in **Admin → Library** to pick up any file changes since the dump.

### When a folder's container path changes

If a library folder's path inside the container changes (for example migrating `/srv/music` from a non-Docker install to `/music`), update `library_roots` while `app` is stopped so Squirmy does not re-identify the entire library from scratch (relative paths inside the folder must remain unchanged):

```sh
docker compose stop app
docker compose exec postgres psql -U squirmy -d squirmy \
  -c "update library_roots set path = '/music' where path = '/srv/music'"
docker compose up -d app
```

Then run **Scan now** on that folder in **Admin → Library**.

## Upgrading

1. Take a database dump first (see [Back up](#back-up)).
2. Pull the new image and restart:

   ```sh
   docker compose pull
   docker compose up -d
   ```

::: warning Forward-only migrations
Database migrations run automatically on startup and only move forward. To roll back to an older version, restore your pre-upgrade dump into an empty database and run the older image.
:::

### Upgrading from smart playlists

If your database still has smart playlists when migration 0062 runs, Squirmy keeps their IDs, names, collaborators and any saved items as ordinary playlists. The old app calculated the matching songs on demand. A playlist can therefore appear empty after the upgrade.

Before deleting a converted playlist, save its original rules. Deleting the playlist also deletes its archived rules. On databases that had smart playlists during this upgrade, run this query in PostgreSQL to see the definitions and use them to rebuild your mixes.

```sql
SELECT p.id, p.owner_id, p.name, r.rules
FROM legacy_smart_playlist_rules r JOIN playlists p ON p.id = r.playlist_id;
```

If an earlier release already removed the playlists, this upgrade cannot recreate them. Restore a pre-upgrade dump into a separate database and read the original definitions with `SELECT id, owner_id, name, rules FROM playlists WHERE rules IS NOT NULL` before starting Squirmy against it.

### Upgrading PostgreSQL major versions

`compose.yaml` pins PostgreSQL 17. To move to a newer major PostgreSQL version, dump the database, change the `postgres` image tag, remove the `squirmy_db` volume, and restore the dump following the steps above.
