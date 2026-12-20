---
description: Connect Squirmy to cold storage or another Squirmy server to fetch music on demand. Choose who can request tracks and how much audio to cache.
---

# Music providers

Connect an optional external service—or another Squirmy server—to supply audio files on demand for tracks not yet in your local library. When a user plays a track a provider can supply, Squirmy fetches it in the background, verifies and imports it, and starts playback once it arrives.

## Before you start

- **Off by default**: Nothing is fetched and no provider is contacted until an admin adds one.
- **No third-party providers bundled**: Squirmy ships no third-party content sources and names none. What you connect is your choice and responsibility. The repository includes only two reference providers: **cold storage** (serves an archive folder of your own music) and a **mock** provider (generates quiet test tones).
- **Requires a managed folder**: Fetched music is stored inside a managed library folder ([Adding music](./adding-music.md)).
- **Priced offers are ignored**: Offers that carry a price field are not selected; tracks with only priced offers stay gray.

## Connecting a provider

In **Admin → Providers**:

1. Choose **Add provider**. On the [desktop app](./desktop.md), bundled adapters appear directly above **Custom provider** with no separate service or secret to configure; for a standalone provider, enter a name, base URL, and the shared secret configured on the provider (at least 8 characters). Squirmy immediately checks its capabilities. Use **Test connection** to re-check, and **Retry unavailable tracks** on the card after fixing provider-side issues.
2. For adapters that hold a folder of music (such as the **Music folder** adapter), you can turn on **Include in collection** on its card to browse that music in your collection without copying it.
3. Set **Policy → Delivery address** if the provider reaches Squirmy at a different URL than `PUBLIC_URL` (or `http://localhost:<PORT>`). Providers in another Docker container typically need `http://app:4747`.
4. Grant members **Can fetch missing music** under **Admin → Users** (admins can always fetch).

Toggle providers on or off from their cards, and monitor active and recent fetches under **Requests**.

## Quick example: cold storage

The bundled cold-storage provider serves audio files you own but keep off your main library—such as an archive disk, slow NAS, or mounted bucket—without converting them.

1. Add the service to `compose.yaml` in a clone of the repository:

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

2. Set `COLD_STORAGE_SECRET` (at least 8 characters) in `.env` and start it:
   ```sh
   docker compose up -d --build cold-storage
   docker compose logs cold-storage
   ```
3. In **Admin → Providers**, add it with base URL `http://cold-storage:4800` and the same secret, and set **Policy → Delivery address** to `http://app:4747`.
4. Open an album from the archive that is not yet in your library and press play.

Optional environment variables: `COLD_STORAGE_NAME` (default `Cold storage`), `COLD_STORAGE_RESCAN_MINUTES` (default `60`; `0` disables rescanning), `COLD_STORAGE_MAX_CONCURRENT` (default `2`), and `PORT` (default `4800`). See the [cold-storage README](https://github.com/IsaacThoman/squirmy/blob/dev/adapters/cold-storage/README.md) or try the [mock provider](https://github.com/IsaacThoman/squirmy/blob/dev/adapters/mock/README.md) to test without an archive.

*Note: This flow was tested end to end with the provider and server running directly on one machine; the Compose configuration above has not been run directly.*

## Coverage modes

A provider declares how it covers music (you can override this when editing the provider):

- **`must_resolve`**: Tracks become playable only after the provider confirms it has them (checked in batches as pages load; offers are cached for 30 days and misses for 1 day). Cold storage uses this mode.
- **`assume_available`**: Unowned tracks and search results appear playable immediately. Squirmy checks albums and upcoming queue tracks in the background, grays out unavailable tracks live (remembered for 1 day), and skips them if queued.

Tracks marked unavailable clear early if the provider reports a new version or capabilities, is toggled or edited, or you click **Retry unavailable tracks**. Local disk or import failures keep the track eligible and do not mark the provider failing.

## Policy settings

Configure fetch and cache behavior under **Admin → Providers → Policy**:

| Setting | Default | What it does |
| --- | --- | --- |
| **On-demand music in Subsonic clients** (`subsonicOnDemand`) | Off | Lets users with fetch permission search and play provider music in [Subsonic apps](./subsonic.md). |
| **Subsonic stream wait** (`subsonicStreamWaitSeconds`) | `30` s | How long a Subsonic request waits for delivery (`5`–`120` seconds). |
| **Prefer lossless** (`preferLossless`) | On | Chooses lossless offers first, then highest quality. |
| **Also fetch Dolby Atmos** (`fetchDolbyAtmos`) | Off | Fetches Dolby Atmos alongside stereo as an extra [version](./library.md). |
| **Max file size** (`maxFileBytes`) | `500 MiB` | Fails a fetch if a delivered file exceeds this limit. |
| **Cache limit** (`storageQuotaBytes`) | `0` (no limit) | Evicts least-recently-played unkept cached files down to 90% when exceeded; never blocks new fetches. |
| **Keep saved music in cache** (`keepSavedMusic`) | On | Hearting an album or song fetches missing tracks in the background and protects saved music and playlists from eviction. Turn off so saving does not prefetch or block eviction. |
| **Allow pinning music in cache** (`cachePinsEnabled`) | Off | Lets users choose **Keep in server cache** on specific albums, songs, or playlists to protect them from eviction. Stored pins remain if turned off. |
| **Timeout** (`timeoutSeconds`) | `900` s | Fails a fetch that has not delivered within this window (`30`–`86,400` seconds). |
| **Keep in** (`targetRootId`) | Uploads folder | Managed folder whose `_Fetched/` directory stores cached files. |
| **Delivery address** (`deliveryBaseUrl`) | `PUBLIC_URL` | Base URL handed to providers for uploading delivered files. |

## The cache

Everything a provider delivers is **cache**, not part of anyone's library. Playing a track fetches and caches it so future plays start immediately, without adding it to your library—only hearting (**Save to library**) in Squirmy or starring in a Subsonic app saves music.

- **Storage**: Cached files live under `_Fetched/` inside your managed folder, separate from your own folders and excluded from **Admin → Library** counts. Moving a file out of `_Fetched/` makes it part of your permanent collection, and uploads are never dropped as duplicates of cached files.
- **Verification**: Deliveries pass through the normal import pipeline and are checked against the requested recording; mismatched, extra, or empty files are rejected and deleted.
- **Quota and eviction**: With a **Cache limit** set, Squirmy evicts the least-recently-played unkept files until usage drops below 90%. Files in anyone's queue, played in the last 24 hours, or under an hour old are never evicted—nor are saved/playlist tracks while **Keep saved music in cache** (`keepSavedMusic`) is on, or pinned items when **Allow pinning music in cache** is enabled. Evicted tracks stay in libraries and re-fetch on the next play.
- **Clear cache…**: Under **Admin → Providers → Cache**, choose **Lossy files only** (useful after enabling **Prefer lossless** or upgrading a provider) or **Everything in the cache**, and optionally check **Include saved and pinned files**. Active plays, active imports, libraries, and playlists remain untouched.

## Sharing a Squirmy server as a provider

Another Squirmy instance can use your server directly as a provider without a separate adapter.

1. On the upstream server, open **Admin → Providers → Share this server as a provider** and turn on **Serve as an acquisition provider** (off by default).
2. Choose **Add peer key**, name it, and copy the secret (shown once) and **Provider address** (`https://your-server.example/api/v1/acquisition/provider`).
3. On the downstream server, add it under **Admin → Providers → Add provider** and make sure its `PUBLIC_URL` or **Delivery address** is reachable from upstream.

Available options on the upstream server:

- **Include cached files** (on by default): Also shares files from the upstream server's `_Fetched/` cache.
- **Forward missing songs (passthrough)** (off by default): Forwards misses to the upstream server's own enabled providers, warming its cache first. Configurable **Passthrough time limit** (`10`–`600` seconds, default `60`) and hop limit (`1`–`3`, default `1`) prevent loops.
- **Concurrent peer fetches**: Limits simultaneous peer requests (`1`–`32`, default `4`).
- **Allow private delivery addresses**: Off by default (only public destinations allowed, redirects never followed); enable for LAN or Docker peers.

## Building a provider

For developers building a custom provider with `@squirmy/provider-kit` (`adapters/kit`), see the [Provider protocol](https://github.com/IsaacThoman/squirmy/blob/main/docs/provider-protocol.md) on GitHub.
