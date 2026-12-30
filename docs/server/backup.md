---
description: Back up your Squirmy database, music, artwork, and secret key. Restore a Docker installation or move your server to a new machine.
---

# Back up and restore

Back up a Docker Squirmy server, restore or move it to a new host, and upgrade safely. Commands below assume the repository's `compose.yaml` (`app` and `postgres` services) run from the folder containing it.

::: tip Running Squirmy Server without Docker?
**Admin → Backups** works the same there and can also restore. The archives are interchangeable, so you can move between Squirmy Server and Docker. See [Install Squirmy Server](./desktop.md).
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
| `backups/` | Yes | Archives made in **Admin → Backups**. Download the ones you want to keep first. |
| `history-imports/` | Wait for imports | Holds source files for pending listening-history imports. |
| `catalog-index/` | Wait for build | Holds temporary dumps while building the local search index. |
| `staging/` | When idle | Holds in-progress uploads/imports; leftovers clear every 15 minutes. |

::: info If `assets/` is lost
Squirmy automatically rebuilds embedded tag art, unchanged folder covers (`cover.jpg`, etc.), and still-available downloaded covers on demand and during a daily check. However, **custom uploaded playlist covers have no external source**, and images whose source file or URL changed or disappeared cannot be rebuilt—back up `assets/` to preserve them.
:::

## Back up

Open **Admin → Backups** and choose **Create backup**. You can keep using Squirmy while it is made. Then choose **Download**, confirm your password, and keep the file on another machine: archives are stored in `/data/backups`, on the same disk as what they protect, until you delete them.

Each `.tar.gz` holds the database, `secret.key` and `assets/`. It leaves out:

- **Your music files.** Back those folders up separately.
- `SQUIRMY_SECRET`, if you set it by hand. Keep a copy of the value.
- `.env` and `compose.yaml`.
- Caches and imports in progress, which Squirmy rebuilds or you can start again.

::: danger Treat an archive like a password
It contains every account's password hash, saved credentials and the key that decrypts them.
:::

A backup needs free space for about the size of the database plus `assets/`, on top of the 1 GB Squirmy always leaves free. It uses `pg_dump` 17, which reads PostgreSQL servers up to version 17.

### Back up on a schedule

There is no built-in schedule. Run the same two steps from cron, in the folder with `compose.yaml`:

1. **Dump the database**:

   ```sh
   docker compose exec -T postgres pg_dump -U squirmy -d squirmy -Fc > squirmy-$(date +%F).dump
   ```

2. **Archive `secret.key` and `assets/`** (excluding rebuildable caches):

   ```sh
   docker compose exec -T app tar -czf - -C /data --exclude=./art --exclude=./transcodes \
     --exclude=./previews --exclude=./staging --exclude=./catalog-index --exclude=./history-imports \
     --exclude=./backups . > squirmy-data-$(date +%F).tgz
   ```

[Restore these two files](#restore-a-dump-and-a-data-archive) by hand.

## Restore or move to another machine

Restoring is a command rather than a button. Squirmy has to be stopped, because it cannot replace the database and key it is running on, and the archive's SQL runs with the full rights of Squirmy's database user.

::: danger Restoring replaces everything
Accounts, playlists, history and settings go back to how they were in the backup, including passwords and devices you have since signed out. Only restore archives you made yourself: the SQL inside can do anything your database user can.
:::

On a new machine, first download `compose.yaml` ([Install with Docker](./quick-start.md)), copy your `.env` and any Compose edits, and make your music available at the **same container path** (`/music` by default). Use the same or a newer Squirmy version. There is no need to start Squirmy first.

1. Stop Squirmy, leaving PostgreSQL running:

   ```sh
   docker compose stop app
   ```

2. Restore the archive:

   ```sh
   docker compose run --rm -T app node apps/server/dist/restore.js < squirmy-backup-20261230-120000.tar.gz
   ```

   If this server already has accounts, the command stops there. Add `--replace` after `restore.js` to delete what is in it.

3. Start Squirmy:

   ```sh
   docker compose up -d
   ```

Before changing anything, the command checks the archive's checksum and contents, that Squirmy is stopped, that the backup is not from a newer version, and that the key fits. The database is then replaced in one transaction. If any of this fails, your server stays as it was. If only the last step fails (moving `secret.key` and `assets/` into place), the command says so and where the files are: do not start Squirmy until you have moved them.

Squirmy applies any newer migrations at start. Run **Scan now** in **Admin → Library** to pick up file changes since the backup.

Without Docker, stop the server and run `node apps/server/dist/restore.js <archive>` with the same environment variables, and `psql` and `pg_restore` on the `PATH`.

### Restore a dump and a data archive

For the two files of a [scheduled backup](#back-up-on-a-schedule), restore into an **empty** database and do not start `app` first: it would create conflicting tables and a new `secret.key`.

```sh
docker compose pull
docker compose up -d --wait postgres
docker compose exec -T postgres pg_restore -U squirmy -d squirmy --no-owner --exit-on-error < squirmy-2026-11-20.dump
docker compose run --rm -T --no-deps --entrypoint tar app xzf - -C /data < squirmy-data-2026-11-20.tgz
docker compose up -d
```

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

1. Make and download a backup first (see [Back up](#back-up)).
2. Pull the new image and restart:

   ```sh
   docker compose pull
   docker compose up -d
   ```

::: warning Forward-only migrations
Database migrations run automatically on startup and only move forward. To roll back to an older version, switch to the older image and restore your pre-upgrade backup with it.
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

`compose.yaml` pins PostgreSQL 17. To move to a newer major PostgreSQL version, [dump the database](#back-up-on-a-schedule), change the `postgres` image tag, remove the `squirmy_db` volume, and [restore the dump](#restore-a-dump-and-a-data-archive). **Admin → Backups** needs `pg_dump` of at least the server's version, and the image has 17.
