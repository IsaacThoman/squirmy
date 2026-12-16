# Cold storage provider

An acquisition provider for music you already own but keep off the server's library: an archive disk, a slow NAS, a bucket mounted as a folder. Squirmy shows those tracks as playable on demand; playing one copies the file into the library through the normal import, and playback starts when it arrives.

It indexes the tags of every audio file under one folder and answers the server's [provider protocol](../../docs/provider-protocol.md):

- **Coverage** is `must_resolve`: a track lights up only after this provider confirmed it has the file.
- **Matching**, most specific first: the MusicBrainz recording id in the tags, then an ISRC, then artist and title (ignoring case, accents and punctuation; "Artist feat. Other" matches "Artist") with a length within 3 seconds. Without a requested length, the album title must match too, or the match must be the only one. Albums match by MusicBrainz release group id, else by album artist and title.
- **Delivery** uploads the file as it is, streamed from disk, with its folder name so an album stays together. Nothing is converted, and nothing comes from anywhere but the folder.
- **Holdings** list every readable file of known length with the tags it carries, so Squirmy's operator can count the whole folder as part of the collection ([Music a provider holds](../../docs/server/acquisition.md#music-a-provider-holds)): its albums then appear in everyone's library without being copied, and playing a song copies it in. An item's id comes from its path and its version from its size and modification time, so a file replaced in place is read again; its `contentId` stays the same when the file is moved with its size and time, so a moved file keeps its match. Each folder's cover (a `cover`, `folder`, `front`, `album` or `albumart` image, else the picture in its first track) is listed as the artwork of its files. While the folder cannot be read, or comes up empty after it held files (a disk that is not attached), the listing answers busy, so Squirmy keeps what it had. A folder inside that cannot be read for now (no permission, a read error) keeps the files a rescan read before, and a rescan the disk went away during is set aside.

Files are read again only when their size or modification time changes, so rescans are cheap.

It can be run two ways: by Squirmy's desktop app, which needs no setup here, or by hand as a service.

## Under the desktop app

When the desktop app runs Squirmy, add **Music folder** in **Admin → Providers** and choose the folder. The desktop app starts this provider, picks its port and secret, and Squirmy sends it the settings. See [Managed providers](../../docs/server/acquisition.md#managed-providers).

`adapter.json` is what the desktop app reads: the name and summary it shows, the script to run, and the settings, which are the same ones this provider declares to the server.

| Setting | Default | |
|---|---|---|
| `folder` | | Folder of audio files, as a full path. Required. Read only. A folder that does not exist or cannot be read is refused. |
| `rescanMinutes` | `60` | How often to look for new files; `0` only when the settings are saved. |

Saving the settings scans the folder, and saving another folder scans that one. The save waits up to five seconds for the scan; while a larger folder is still being read for the first time, requests are answered as busy, so Squirmy asks again instead of taking the tracks to be missing.

Started this way (`SQUIRMY_ADAPTER_MANAGED=1`) the provider takes its secret from `SQUIRMY_ADAPTER_SECRET`, ignores the `COLD_STORAGE_*` variables below, and stops when its stdin closes.

## Configuration

Run by hand, it is configured by environment variables and declares no settings to the server.

| Variable | Default | |
|---|---|---|
| `COLD_STORAGE_DIR` | | Folder of audio files. Required. Read only. |
| `COLD_STORAGE_SECRET` | | Shared secret, at least 8 characters. Required; enter the same one in Squirmy. |
| `COLD_STORAGE_NAME` | `Cold storage` | Shown on Squirmy's admin page. |
| `COLD_STORAGE_RESCAN_MINUTES` | `60` | How often to look for new files; `0` never. |
| `COLD_STORAGE_MAX_CONCURRENT` | `2` | Deliveries at once. |
| `PORT` | `4800` | |
| `HOST` | `0.0.0.0` | |

## With Docker Compose

Add a service next to Squirmy in your `compose.yaml` (the image is built from this repository):

```yaml
services:
  cold-storage:
    build:
      context: .
      dockerfile: adapters/cold-storage/Dockerfile
    restart: unless-stopped
    environment:
      COLD_STORAGE_DIR: /archive
      COLD_STORAGE_SECRET: ${COLD_STORAGE_SECRET:?set a secret}
    volumes:
      - /mnt/archive/music:/archive:ro
```

Then, in Squirmy:

1. Add the provider: base URL `http://cold-storage:4800` and the same secret (`POST /api/v1/admin/acquisition/providers` with `{ "name", "baseUrl", "secret" }`). The answer should show coverage `must_resolve` and no `lastError`.
2. Set the delivery address the provider uses to reach Squirmy on the Compose network: `PATCH /api/v1/admin/acquisition/policy` with `{ "deliveryBaseUrl": "http://app:4747" }` (the service name of Squirmy's container). Without it the server hands out `PUBLIC_URL`, which may not be reachable from inside the network.
3. Give the users who may fetch the "can acquire" flag. Admins always can.

Squirmy needs a managed library root to file the music into.

## Without Docker

```sh
npm ci
npm run build:packages && npm run build:adapters
COLD_STORAGE_DIR=/mnt/archive/music COLD_STORAGE_SECRET=change-me npm start -w @squirmy/adapter-cold-storage
```
