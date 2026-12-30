# Squirmy product plan

Squirmy is a self-hosted music server with desktop (macOS and Windows), web, iOS, Android, Apple TV and Apple Watch apps. Other people run their own copies.

- Your files are identified and organized by the server.
- Search covers all music, and anything you don't have shows gray.
- Each user has one live playback session shared across their devices.
- Existing Subsonic clients work against it.

The technical conventions that implement this plan live in [architecture.md](./architecture.md). Progress is tracked in [roadmap.md](./roadmap.md).

## Design rules

- **Files are the source of truth for audio.** Postgres holds everything else, and all of it except user data can be rebuilt.
- **MusicBrainz IDs identify everything.** Every other service is optional, cached and replaceable.
- **Music plays even when identification fails.**
- **User data points at catalog entries, not files.** Saves, playlists and history survive re-rips and retagging.
- **One heart.** Hearting a song, album, artist or mix saves it to your library, and nothing else does: no separate "Add to library", and playing, fetching or downloading never adds. Finishing an upload hearts its albums for the uploader, so your uploads are in your library. Liked Songs is the hearted songs, and a saved mix stays live as it refreshes each day.
- **The repository bundles no content sources.** Acquisition providers are a generic interface and the repo names none.

## Stack and repo

```
apps/desktop           Electron desktop client (macOS and Windows)
apps/mobile            Expo app (iOS and tvOS)
apps/web               Vite, React, Tailwind, Radix, TanStack Query
apps/server            Fastify, Drizzle, Postgres, pg-boss, socket.io
packages/contracts     zod schemas shared by all three
packages/client-core   session reducer, API client, formatters
adapters/              reference acquisition providers and the provider kit
docs/                  plan, architecture, self-hosting guide, provider protocol
```

- **Server libraries:** `music-metadata` (tags), `sharp` (artwork), ffmpeg (transcoding, loudness, audio hash), `fpcalc` (fingerprints), argon2.
- **Left out:** Redis and object storage. Jobs run on Postgres through pg-boss.
- **Conventions:** conventional commits, semantic-release on `main`, oxlint, vitest, migrations on boot.
- **Licence:** AGPL-3.0-only.

## Data model

```
Catalog    artists, albums (release groups), album_artists, releases (editions),
           recordings, recording_artists, release_tracks, release_loudness,
           external_ids, assets, lyrics

Library    library_roots (path, mode: read_only | managed, template)
           media_files (rel_path, audio_hash, codec, tags, loudness, peak, fingerprint,
                        recording_id, match_status, match_confidence, source)
           match_reviews, organize_batches and file_moves (undo journal),
           transcodes (cache index), imports

Users      users, auth_sessions, app_passwords, devices
           playback_sessions (state JSON, version, queue version)
           likes (the heart: library saves), ratings, playlists, playlist_items, plays, wants,
           scrobble_deliveries

Providers  acquisition_providers, acquisition_jobs, acquisition_offers, acquisition_misses,
           acquisition_holdings

Server     server_settings, http_cache and rate_limits (metadata clients),
           catalog_index and catalog_index_imports (local search index)
```

- **The catalog is a lazy cache.** It holds everything you own plus whatever anyone has browsed, each row with a fetch time for refresh.
- **Ownership is derived.** A recording is owned when a present file links to it; album availability follows from that.
- **Availability on every track and album:** `none`, `on_demand`, `remote` (a provider keeps the file as part of the collection; it plays for everyone) or `server` for tracks; `none`, `on_demand`, `partial` or `full` for albums. Clients overlay "on device" themselves.
- **Local-only rows.** Unidentified music gets catalog rows with no MusicBrainz ID, built from file tags.
- **Merges.** When a local-only album is matched later, or MusicBrainz merges two IDs, one transaction re-points files and user data and leaves a redirect.
- **Missing files get a grace period.** An unavailable drive keeps its file records until the library folder returns.

## Metadata sources

| Source | Role | Default |
|---|---|---|
| MusicBrainz | IDs, discographies, track lists | On |
| Cover Art Archive | Album covers | On |
| Deezer | Fast typeahead, artist images, cover fallback, top tracks | On |
| Wikidata and Wikipedia | Artist images and bios, via MusicBrainz links | On |
| LRCLIB | Synced lyrics | On |
| ListenBrainz | Top tracks, similar artists; scrobbling with each user's own token | Server lookups on once a token is set; scrobbling once a user connects |
| AcoustID | Fingerprint lookup | On once an API key is set |
| fanart.tv | Better artist images | Off; needs an operator key |
| Local search index | Typeahead from MusicBrainz canonical dumps | Optional |

Every source can be switched off in admin settings. The MusicBrainz client spaces requests to MusicBrainz's own servers (`musicbrainz.org` and its subdomains) 1.1 seconds apart through one queue shared by every process, sends an identifying User-Agent, and caches responses in Postgres. Its base URL is configurable (an http or https address), and any other host, such as an operator's own mirror, is not rate limited.

## Library pipeline

```
discover → probe → group → match → enrich → measure loudness
```

- **Discover.** File watching where it works, scheduled full scans, and a "Scan now" button.
- **Probe.** Tags, technical details, and a hash of the audio stream computed without decoding. Retagging or moving a file does not change its identity.
- **Group.** By folder, album tag and album artist.
- **Match, album-first, in tiers:**
  1. MusicBrainz release and release-group IDs already in the tags.
  2. Barcode (UPC/EAN).
  3. Artist, album and track count, scored on titles and durations.
  4. ISRC (recordings on releases of the right track count).
  5. AcoustID fingerprints when a key is set and no earlier candidate qualifies for automatic acceptance.
  6. Below the threshold, a review queue with "Fix match" for plausible candidates.
- **Manual matches are locked.** A rescan never overwrites them.
- **Enrich.** Covers (the folder image or embedded art, whichever is larger; when that is under 500 px, the Cover Art Archive release, then release group, then Deezer, keeping the largest), artist images, bios, lyrics (`.lrc` sidecar or embedded, synced first, then LRCLIB). `sharp` resizes images and produces the album color and a blur placeholder.
- **Every stage is a resumable job.** Heavy ones run at low priority.

Music is playable from its tags the whole time identification runs, and the admin page shows progress.

## Managed roots

Each library root is read-only or managed. In a managed root the server renames and files music after it is identified.

- **Default template:** `Album Artist/Album (Year)/01 Title.ext`, with a disc prefix for multi-disc sets and filename sanitizing for every OS.
- **Preview first.** Show every proposed move; apply per album or all at once.
- **Journal and undo.** Every move is recorded and reversible.
- **Confident or approved matches only.** Everything else stays put.
- **Safe moves.** Rename within a filesystem; copy, verify, then delete across filesystems. Covers, `.lrc` and `.cue` files travel with the album.
- **Tag writing is a separate toggle.** Write to a copy, re-read it, confirm the audio hash is unchanged, then replace the original.

## Streaming and loudness

- **Signed, short-lived URLs with HTTP Range**, so `<audio>` and AVPlayer need no headers.
- **Original file by default.** When a recording has several files, the server picks the best one the client can play.
- **Transcode profiles:** AAC 256k, Opus 128k, and MP3 for older Subsonic clients. ffmpeg writes into a size-capped disk cache.
- **Loudness.** Read ReplayGain tags when present; otherwise measure with ffmpeg's `ebur128` filter per track and per album.
- **Normalization is applied on the client.** Modes: off, track, album, auto. Web uses a Web Audio gain stage; mobile attenuates only.

## Playback sessions

- **One session per user, held by the server:** queue, current track, shuffle and repeat, position anchor, active device.
- **One active device plays; every other client is a remote.** Opening the web app while the phone plays shows the same Now Playing, with transfer available in the device picker.
- **Listen together** gives guests a silent remote through a QR code or link. Everyone can control the active device, edit the upcoming queue and search for music with the host's on-demand access. Guests need no account.
- **Commands go through the server.** It runs the shared reducer, bumps a version and broadcasts. Clients apply commands optimistically and reconcile.
- **The active device follows the session and reports back:** track ends, stalls, drift. Plays are recorded from those reports.
- **Position is computed, not streamed.** Clients estimate the server clock offset and derive position from the anchor.
- **The active device advances by itself.** It holds the next few tracks, so gapless, background and brief disconnects work.
- **Reconnect rule.** A returning device's state wins only if no other device took over.
- **Queue and state are versioned separately,** so a long queue is not resent on every pause.
- **The same socket carries invalidations and changes** for likes, library saves, playlists, availability and scan progress. A change names the entity and patches it where it is shown, so a song a fetch brought or failed for turns playable or gray in place, without a list moving or a search running again.

A device is listed only while its socket is connected, so a paused phone that iOS has suspended drops off until reopened.

## Search and browsing

- **Two queries in parallel.** Your library comes from Postgres trigram search, instantly and at full brightness. The catalog comes from a search provider, grayed and deduplicated against library hits.
- **Search providers are pluggable.** The local index when it is installed, else Deezer, else MusicBrainz, falling through to the next when one fails.
- **Opening a catalog result resolves it to MusicBrainz** by link, barcode, ISRC, or name, then caches it.
- **Before typing (web),** Search offers dated new releases by your artists, genres, moods and decades, and artists like yours that you don't have. As on Home, there are no charts or editorial picks.
- **Artist pages:** image, bio, top tracks, and the full discography with owned albums lit.
- **Album pages:** track list with per-track availability.
- **Wantlist.** Gray items can be wanted; a matching import completes them. Off unless the admin turns it on (`wantlistEnabled`): with a provider that can fetch anything it is noise.
- **Home:** made of your own listening, never editorial picks: where you were listening (Jump back in), daily-rotated mixes made for your genres, moods, eras and discovery lenses with stable identities when hearted (Made for you), artists like one you play a lot, your top artists of the month, songs you have not played in a while (Rediscover), what you played most, your playlists, new releases from your own artists (no karaoke or tribute acts), what is new on the server, and the wantlist when it is on. What you usually play at this time of day comes first, unannounced.
- **Library:** Your albums, artists, playlists and Liked Songs appear together, recently played first: what you last started playback from (its Play, Shuffle or a song on its page, on any device), then the rest by when it was added. On the web, Playlists, Albums, Artists and Songs narrow it to one kind.

## OpenSubsonic

- **A second router at `/rest`** over the same services. First-party apps keep the native API.
- **Library sync uses local files.** An optional acquisition policy lets authorized users discover and play covered catalog music in Subsonic searches, artist and album pages, and playlists.
- **Separate credentials.** Classic Subsonic auth needs a recoverable password, so users generate revocable app passwords, stored encrypted. The `apiKey` extension is supported too.
- **XML and JSON responses,** plus synthesized folder browsing for older clients.
- **Mappings:** star ↔ likes, scrobble ↔ plays, `replayGain`, `musicBrainzId` and `isrc` on songs, lyrics by song ID, play queue ↔ session queue.

## Acquisition providers

Off by default. This is a generic interface for a service that can supply missing music; the repo names no sources and ships only clean adapters.

- **Separate services,** registered by URL and shared secret. No third-party code loads into the server.
- **Three calls:** `capabilities`, `resolve` (returns offers with format and quality), `acquire` (starts a job).
- **Delivery reuses the import endpoint,** so files go through the normal identify-and-file pipeline.
- **Verify before linking.** Check identifiers, title, artist and duration against the request. A mismatch is never linked to it: the file stays in the library as what it is, marked with the provider it came from, and the request fails.
- **Playback.** An `on_demand` track enters `preparing`, and the socket announces when it is ready. The server prefetches the next queue entries.
- **Holdings.** A provider that keeps music the operator owns can list it, and the operator can count it as part of the collection: its albums are in everyone's lists as if on disk, playing a song fetches it for anyone, and the copy is cache, deleted under the quota while the song stays in the collection.
- **Policy on the server:** who may trigger fetches, preferred formats, storage quota, audit log.
- **Reference adapters:** cold storage and a mock.

Purchasing (priced offers, caps, budgets) is deferred. The protocol reserves an optional `price` field, and the server ignores priced offers until that work lands.

## Clients

**Mobile**

- Connect and login screens, with the token in SecureStore.
- TanStack Query with a persisted cache; artwork is a URL plus color and placeholder.
- A native audio engine (`modules/audio-engine`, Core Audio on iOS/tvOS and Media3 on Android) follows the session, plays gaplessly with EQ, crossfade and a true-peak limiter, and drives lock-screen controls.
- A real devices sheet.
- Offline downloads: files through `expo-file-system`, an index in `expo-sqlite`, and a Wi-Fi-only option.
- Android shares the Expo client, library and playback session with iOS. Its [Material 3 controls](./android-design.md), Media3 playback and system Back navigation follow Android conventions.

**Apple TV**

- Bonjour discovery and QR sign-in approved from a phone, with manual connection and password sign-in where supported.
- Laid out and moving like the system's music app: the sidebar, shelves of covers that lift with focus, long-press menus, tvOS 17 and later.
- Remote-first browsing, search and Now Playing with lyrics, queue and playback transfer.
- Settings for the account, playback and the library; scrobbling services are connected from the phone or the web.
- Shares the iOS app record in TestFlight. Streams from the same Squirmy server and joins the same playback session.

**Speaker**

- A headless Connect device for a Raspberry Pi or any Linux computer with a sound card ([server/speaker.md](./server/speaker.md)): paired from a phone or the web like a TV, listed in every device picker, playing what is transferred to it gaplessly and, with normalization and software volume off, bit-perfect.
- One small Node service with no native modules: ffmpeg decodes, `aplay` or `pacat` plays. A Docker image and a systemd unit.

**Web**

- On wide screens a collapsible sidebar frames the main view above the player bar, with Now Playing holding lyrics and the queue. Phones keep Home, Library and Search below the mini-player, with other destinations in a drawer.
- Library: a combined view with sorting, a grid or list, and search within it. Filter chips narrow the view to playlists, mixes, albums, artists or songs.
- On this server: all of the server's music in the Library's view (albums, artists, songs), from Home's Recently added.
- Search: a search page, and a quick search dialog from any page.
- Settings in a dialog. Appearance is light, dark or the system's, with a choice of color themes, kept per browser.
- Audio: `HTMLAudioElement`, the Media Session API, and Web Audio gain.
- Admin: setup wizard, library roots, job status, review queue, organize preview, users and approvals, providers, everyone's uploads.
- Upload by dragging in a folder or zip; Your uploads lists and deletes what you uploaded.

## Accounts and security

- First run creates the admin; others sign up with a username and password and wait for an admin to approve them (or join at once, as the admin chooses). Roles are admin and member, with flags for uploading and for triggering acquisition. People can delete their own accounts.
- The server's collection is shared: everyone can find and play all of it, and Home lists it. Each user's library is what they hearted (their uploads included) and their playlists, plus the whole collection for a user who turns that on in their settings. Saves, playlists, history and the session are per user.
- Uploaders manage what they uploaded (**Your uploads**) and admins manage everyone's (**Admin → Uploads**): deleting an upload removes its files from the server for everyone.
- argon2 passwords and opaque session tokens stored hashed. Cookie on web, bearer token on mobile, the same token on the socket.
- Login rate limiting and CSRF protection.
- Provider secrets and app passwords are encrypted at rest.

## Packaging

- Two containers: `postgres`, and one `app` image with API, worker, built web, ffmpeg and `fpcalc`, for amd64 and arm64. An env var splits API and worker for bigger installs.
- Two volumes: the music, and a data folder for artwork, transcodes, staging and the generated secret. Transcodes and resized artwork rebuild themselves, and original artwork is rebuilt from the files and URLs it came from when it can be; the secret is not.
- Backup is a database dump, the music, and the data folder's `secret.key` and `assets/` ([backup guide](./server/backup.md)).

## Milestones

1. **Foundations.** Monorepo, contracts, shared reducer, CI, release tooling.
2. **Your files, playing.** Server, auth, setup wizard, scan, tags-only library, streaming and the transcode cache, loudness, real audio on phone and web.
3. **Connect.** Server-held session, device list, transfer, remote control, reconnect rule, live invalidations.
4. **Identify and reorganize.** MusicBrainz matching, review queue, enrichment, merges, then managed roots with preview, undo and tag writing.
5. **OpenSubsonic.** Router, app passwords, client test pass.
6. **Search everything.** Library search, Deezer and MusicBrainz search providers, gray-out, artist and album pages, wantlist.
7. **Add and take.** Web upload, inbox folder, fingerprinting, offline downloads.
8. **Providers and extras.** Acquisition protocol and reference adapters, external scrobbling, autoplay and mixes from similar-artist data and sonic analysis, local search index, docs site.
9. **Apple TV.** A remote-first streaming client, backed by Squirmy Connect, with a tvOS TestFlight build.
10. **Playback core.** A native iOS and tvOS audio engine (sample-exact gapless, crossfade, normalization with a limiter, EQ, speed, AirPlay 2), gapless and seekable transcodes, transcode priorities, a gapless web engine, and queue diffs for Connect ([audio-engine.md](./audio-engine.md)).
