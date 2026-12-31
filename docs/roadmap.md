# Roadmap

Status of the milestones in [plan.md](./plan.md). Update this file in the pull request that changes a status.

## 1. Foundations

- [x] Monorepo: `apps/desktop`, `apps/mobile`, `apps/server`, `apps/web`, `apps/watch`, `apps/speaker`, `packages/contracts`, `packages/client-core`
- [x] Contracts for auth, catalog, playback, sessions, search, user data, settings, library
- Search supports composite catalog queries, fuzzy non-Latin names, visible playlist names, stored lyric excerpts and composer or producer credits. The web results can filter by file quality, release decade and likes.
- [x] Database schema for every milestone, initial migration, test harness
- [x] CI: lint, typecheck, build, tests against Postgres
- [x] semantic-release on `main`
- [x] Shared session reducer and session client in `client-core`
- [x] Docker image and `compose.yaml`

## 2. Your files, playing

- [x] Server core: auth, users, sign-up with approval, settings, jobs, realtime transport
- [x] Library scan, tag reading, local-only catalog rows
- [x] Recording credits, classical works and file advisories in the catalog and web app
- [x] Artwork store and renditions
- [x] Library and catalog read API, home
- [x] Streaming: playback descriptor, signed URLs, Range, transcode cache
- [x] Loudness measurement and normalization values
- [x] Likes, ratings, playlists, history, user settings
- [x] Translated and romanized lyrics from TTML and LRC, with Now Playing toggles on the web, phone and Apple TV
- [x] Lyrics: embedded, sidecar and LRCLIB, shown on web and iOS, word by word from Enhanced LRC and TTML
- [x] Web app: setup, login, library, album and artist pages, player, queue
- [x] Web app on a desktop: multi-select in song lists and the queue, dragging songs and cards to playlists, the queue and the player, right-click menus on cards and the player, a command palette, keyboard shortcuts, a pop-out player
- [x] Now Playing's turning cover colors (web and iPhone), covers that crossfade, a lean-back full screen on the web and a Compact density
- [x] The [Liquid music visualizer](./use/web.md#visualizers) on web and Apple TV, with live levels for Connect and Listen Together, including the headless speaker
- [x] Mobile app: connect, login, real data, real audio, lock-screen controls

## 3. Connect

- [x] Server-held session with command log and versions
- [x] Device list, transfer, remote control
- [x] Reconnect rule and device-lost handling
- [x] Device presence: only devices that are open and answering the heartbeat are listed
- [x] Live invalidations on web and mobile
- [x] Signal path: each device reports what it plays; format pill and Track info on web, iOS and Apple TV
- [x] Sleep timer held by the session: set anywhere, enforced by the server, faded out on the device that plays
- [x] Queue changes as small diffs against a queue version, with the whole queue as a checkpoint
- [x] Next in queue: songs queued by hand in a list of their own ahead of the context ("Next from: …"), kept when something new plays, and Continue from here for the song playing seen in another list (web, iOS and Apple TV)
- [x] [Listen together](./server/playback.md#listening-together) with a QR code or link, silent guest remotes, optional names, the host’s Library with guest editing on by default, shared queue and playback controls, catalog search and on-demand playback under the host's permissions. Web works on every server, with an optional iOS App Clip for associated domains.
- [x] Squirmy speaker: a headless Connect device for a Raspberry Pi or Linux box, paired like a TV, gapless and bit-perfect through ALSA or PulseAudio/PipeWire, with a Docker image and a systemd unit

## 4. Identify and reorganize

- [x] Metadata clients with cache and rate limits
- [x] Album matching tiers, review queue, fix match, merges
- [x] Album editions: each owned edition keeps its own release, the album format picker on web and iOS picks which edition and quality plays by default, and Track info switches one song's copy
- [x] Enrichment: covers, artist images, bios, lyrics, external ids
- [x] Managed roots: preview, apply, journal, undo (server and API)
- [x] Admin screens (web): library folders, review queue, Fix match, Organize, users and approvals, server settings, jobs
- [x] Tag writing with verification
- [x] Admin tag editor, duplicate and bitrate review, and scheduled file health checks

## 5. OpenSubsonic

- [x] [Client connections to OpenSubsonic, Jellyfin, Plex and Emby](./other-music-servers.md), including phone downloads, lyrics, favorites and playlists

- [x] `/rest` router with XML and JSON ([subsonic.md](./server/subsonic.md))
- [x] App passwords and API keys
- [x] Browsing, search, streaming, cover art, stars, playlists, scrobble, play queue, lyrics
- [x] Opt-in on-demand search and playback for Subsonic clients, with local-only library sync
- [x] Enhanced lyrics, playback timelines, negotiated transcoding, sonic similarity and BPM and mood metadata
- [x] Client test pass: py-opensonic, py-sonic, subsonic-api (Node) and Airsonic Refix

## 6. Search everything

- [x] Library search
- [x] Deezer and MusicBrainz search providers, stub rows, stub cleanup
- [x] Resolve stubs on open (enrichment)
- [x] Artist and album pages for music you do not own
- [x] Similar artists on artist pages, genre pages
- [x] New-release feed on Home (server, web and iOS)
- [x] Wantlist (server, iOS add, web), opt-in behind `wantlistEnabled`
- [x] Wantlist: hidden on the web while `wantlistEnabled` is off, the switch in Admin → Server settings, and removing a want on iOS
- [x] Gray-out on web
- [x] Gray-out on mobile
- [x] One heart: hearting a song, album or artist is what saves it to the library, on web, iOS and Subsonic (stars); the web Library is one combined view like the phone's
- [x] iOS as a streaming app: one playable rule from client-core, one merged search list, a fetch shown as buffering ("Still loading…" after 8 s), what playback has to say (a failed song, an outage) in the player's status line rather than a toast, and a library that only the heart changes

## 7. Add and take

- [x] Imports: upload API, inbox folder, staging, zip extraction, duplicates, filing into a managed root (server)
- [x] Upload screen in the web app: folders, files and zips with progress, pause and cancel; the imports list and detail; import settings
- [x] iPhone Library categories for playlists, albums, artists and songs
- [x] A personal library: the library is what you heart (uploads hearted for their uploader), the server's music on Home and On this server, an opt-in to include all of it; Your Uploads to manage uploaded music (web and iOS), and Admin → Uploads on the web
- [x] Fingerprinting for untagged files
- [x] Offline downloads on mobile, with lyrics and search over what the phone holds while offline
- [x] Web PWA offline app shell, song, album and playlist downloads with lyrics, and offline storage management
- [x] Several accounts on one phone or Apple TV: a switcher, and each account's downloads, streaming cache and saved library kept on the device for switching back
- [x] iPhone CarPlay browsing, playback and Siri media requests ([iOS guide](./use/ios.md#carplay))

## 8. Providers and extras

- [x] Acquisition provider protocol, on-demand playback, policy ([provider-protocol.md](./provider-protocol.md)), the web Providers admin screen, and fetching the selected format on play
- [x] Reference adapters: cold storage and mock (`adapters/`)
- [x] Managed providers: under the desktop app, adapters that ship with it are added from Admin → Providers and run by it, and a provider can take its settings from the admin page ([guide](./server/acquisition.md#managed-providers))
- [x] Provider holdings in the collection: a provider that keeps the operator's own music lists it, the operator can count it as part of the collection, and its songs play for everyone, fetched when played, in the apps and in Subsonic (server, protocol, kit, cold-storage adapter; [guide](./server/acquisition.md#music-a-provider-holds))
- [ ] Admin → Providers: the include-in-collection option, its sync status and Sync now on a provider's card (web)
- [x] A song the provider doesn't have is skipped with a light notice and playback goes on; only an outage, or nothing left that is available, stops it (server, web and iOS)
- [x] Gray out songs a provider lacks before they are played: resolve ahead of the queue and on album pages for `assume_available` providers
- [x] Listening history import and export (web Settings)
- [x] Scrobbling to ListenBrainz and Last.fm, compatible ListenBrainz destinations and optional two-way heart sync
- [x] Webhooks, MQTT with Home Assistant discovery and scoped native API tokens
- [x] Autoplay and Subsonic similar songs (server, API, web and iOS)
- [x] A personal Home: Jump back in, daily mixes (Made for you) with their own page, Similar to (an artist), Your top artists, Rediscover, ordered by the time of day (server, web, iOS and Apple TV; iOS and tvOS not yet checked on a device)
- [x] Recommended albums on genre pages, new to the listener and mostly by artists like the ones they play in the genre, on demand included for requesters (server, web, iOS and Apple TV; tvOS not yet checked on a device)
- [x] Sonic analysis: tempo, key, energy, danceability, intro and outro, and timbre vectors from Squirmy's own DSP; tempo, key and mood tags; Deezer's tempo as a fallback. Mixes and autoplay rank with it ([playback.md](./server/playback.md#sonic-analysis))
- [x] Tempo and key in Track info on Apple TV
- [x] Mixes and DJ-style transitions from the sonic analysis: artists that sound alike share a mix, mixes ordered for tempo, key and energy, crossfades past the silence and Smart transitions on the web and the native engine ([Sonic analysis](./architecture.md#sonic-analysis))
- [x] **Similar songs** from a song, album or artist: a mix led by how the seed sounds, kept to its genres and made at most once a day, in place of **Songs that sound like this** (server, web, iOS and Apple TV; iOS and tvOS not yet checked on a device)
- [x] Save mixes (**Made for you**, **Most played**, **Rediscover** and **Similar songs**) to the library with the heart, pin them, browse them in **Library → All** and **Mixes**, and download them on Apple Watch
- [x] Beat-matched crossfades with Smart transitions when tempos are within 6%
- [x] Detached playback: web and iOS devices can play their own queue and rejoin the shared session later ([detached-playback-ui.md](./detached-playback-ui.md))
- [x] Local search index: importer, search and admin routes ([local-search-index.md](./local-search-index.md)), offered as the first search provider, and its admin screen
- [x] Custom mixes: multi-source recipes (Discover, Library, New releases, Trending, Listening history, Seeds, New on this server), filters and sonic bounds, repeat cooldowns, scheduled refreshes, taste exclusion, past-run restore and snapshot to playlist across web, iOS, Android and Apple TV ([web.md](./use/web.md#custom-mixes))
- [x] Mix presets and discovery: 120+ lazy preset mixes (moods, activities, genres, decades, discovery lenses) plus dynamic server-genre mixes and synthesized artist mixes surfaced in Library → Mixes and Search across web, iOS, Android and Apple TV ([web.md](./use/web.md#playlists-and-custom-mixes))
- [x] Collaborative playlists with edit or add-only access, personal folders, custom artwork, file import and export, and duplicate removal ([web.md](./use/web.md#organizing-and-sharing-playlists), [ios.md](./use/ios.md#using-it), [subsonic.md](./server/subsonic.md#how-it-maps-onto-squirmy))
- [x] Documentation site ([docs/](./index.md), built with VitePress)
- [x] Docker health check on `/ready`, and the image reports its source version
- [x] Sessions list and sign-out, TOTP two-factor with recovery codes (server, web, iOS and Apple TV sign-in) ([authentication.md](./server/authentication.md))
- [x] Passkeys on the web and associated iOS builds: add, rename, remove, and username-less sign-in ([iOS associated domains](./server/authentication.md#ios-associated-domains))
- [x] Listening now on web and iOS, with a per-account opt-in and explicit content filtering
- [x] Optional Discord Rich Presence for the headless speaker over local Discord IPC
- [x] OpenID Connect single sign-on (server, web, admin settings, iOS sign-in), linking accounts, and turning password sign-in off
- [x] Sign-up with a username and password on web and iOS, with admin approval (or open, or off) in place of invites, and deleting your own account from Settings
- [x] Explicit content controls: a per-user switch an admin can enforce, explicit songs gray and kept out of queues, mixes, autoplay, search, Home and Subsonic, and known clean versions in their place (server, web, iOS and Apple TV)
- [x] Artist blocking: per-user artist blocks that gray out and skip songs everywhere (including queues, mixes, autoplay and downloads), exclude blocked artists from mix artwork, and show a blocked banner with Unblock on artist profiles (server, web, iOS and Apple TV)
- [x] Song blocking: **Block song** in every song's menu grays out and skips that one song everywhere, as an artist block does (server, web, iOS and Apple TV)
- [x] iOS outside the app: Now Playing and Jump back in widgets on the Home and Lock Screen, Siri, Shortcuts and Spotlight through App Intents, opt-in SiriKit Lock Screen and Control Center media suggestions, and a downloads Live Activity ([ios.md](./use/ios.md#widgets-siri-and-shortcuts))
- [ ] A Live Activity while another device plays, which needs the server to push updates
- [x] Public share links to albums, playlists and songs: expiring and revocable, a public page with previews or whole songs as the admin allows, managed in Settings and Admin → Sharing (server, web, and Share on iOS)

## 9. Apple TV

- [x] tvOS target and TestFlight upload pipeline under the existing Squirmy bundle ID
- [x] Rebuilt on Expo Router (`tv-app/`) for tvOS 17, with the system sidebar, context menus, search field and focus effects through native modules
- [x] Manual server connection and password sign-in, remote navigation and library browsing
- [x] Bonjour server discovery and phone-approved QR sign-in
- [x] [Direct connections to OpenSubsonic, Jellyfin, Plex and Emby](./use/apple-tv.md#other-music-servers), with library selection and saved profiles
- [x] Now Playing, lyrics, queue and Connect playback transfer, and AirPlay from the playback device panel
- [x] Seek from synced lyrics with the remote, with automatic return to the sung line
- [x] Shift Now Playing artwork and labels slightly during idle playback when Reduce Motion is off
- [x] Settings in the system's style: account, playback, library, scrobbling state and streaming cache controls
- [x] Layered app icon and Top Shelf images
- [ ] First tvOS TestFlight distribution

## 10. Playback core

Designed in [audio-engine.md](./audio-engine.md); each item is a pull request from its [implementation plan](./audio-engine.md#implementation-plan).

- [x] Design, with measurements of today's gaps and spikes of the new engine and formats
- [x] S1. Transcode priorities and cancelling abandoned encodes
- [x] S2. Exact lengths and priming per file, estimated gains for unmeasured files
- [x] S3. Fragmented MP4 profiles (FLAC, Opus, AAC) with exact gapless numbers, and seeking live transcodes
- [x] C1. Queue diffs with checkpoints on the session socket
- [x] C2. Undoing queue edits
- [x] M1. The native iOS and tvOS engine, behind a setting
- [x] M2. Streaming to the cache in one pass
- [x] M3. Fragmented MP4 transcodes and live seeking on iOS
- [x] M4. Normalization with boost and a true-peak limiter, with a target setting
- [x] M5. Equalizer, with presets on the phone and the TV and a custom curve on the phone
- [x] [Synced EQ profiles](./use/ios.md#equalizer), editable on iOS and the web, selectable on Android and Apple TV, with saved output assignments on iOS and the web
- [x] Parametric EQ (up to 20 peaking, low-shelf and high-shelf biquad filters) across iOS, tvOS, Android and web, with Equalizer APO `.txt` import/export and a searchable offline AutoEq headphone preset catalog with live A/B auditioning and output-name suggestions
- [x] M6. Crossfade, never within an album played in order
- [x] Android native Media3 engine, streaming cache, EQ, crossfade and system playback controls ([audio engine](./audio-engine.md#android-engine))
- [ ] Android Auto validation, full library browsing and playback resumption
- [x] M7. Playback speed, with the rate in the session
- [x] M8. AirPlay 2 buffering (receiver verification pending)
- [x] M9 step 1. The native engine by default on Apple builds with the native module, with Classic available in development and TestFlight for one release
- [x] M9 step 2. Verify the TestFlight rollout and remove Classic and `expo-audio`
- [x] [Adaptive streaming quality](./audio-engine.md#adaptive-streaming-quality) on web and mobile
- [x] W1. Ramped gain changes on the web
- [x] W2. Gapless web playback through Media Source Extensions (Chromium; Firefox and Safari keep today's engine)
- [x] W3. Limiter, equalizer and output device on the web
- [x] W4. Crossfade on the web

## 11. Apple Watch

- [x] Device kind `watch` and Apple Watch pairing, approved from the phone or the web's `/pair`, with a watch icon on every client
- [x] The watch app embedded in the iOS build from its XcodeGen spec, behind `SQUIRMY_IOS_WATCH` for TestFlight, with the phone's side of WatchConnectivity: one-tap sign-in with the phone's account, waking the phone's session, Download to Apple Watch and Settings → Apple Watch ([watch.md](./use/watch.md))
- [x] The watchOS app itself: browsing, Now Playing, Connect, standalone playback and downloads
- [ ] First TestFlight build with the watch app

## 12. Desktop apps and optional relay

Server supervisor designed in [tray-and-relay.md](./tray-and-relay.md); guides in [Install Squirmy Server](./server/desktop.md), [Desktop app](./use/desktop.md) and [Remote access](./server/relay.md).

- [x] Electron desktop client (`apps/desktop`) for macOS (`arm64`, `x64`) and Windows (`x64`, `arm64`): Bonjour server discovery, saved server switcher, OS keychain session storage, loopback LAN proxy for mixed-content HTTP servers, native Mini Player window, platform menus/Dock/system tray/Windows taskbar thumbar controls, background playback preference, `squirmy://` deep links, signed & notarized macOS builds, Azure Artifact Signed Windows builds, and auto-updates
- [x] Native Squirmy Server tray controller (`apps/tray`) for macOS, Windows and Linux, with `--headless` mode and `systemd --user` support
- [x] Self-contained runtime bundler (`scripts/bundle-runtime`) packaging Node 24, PostgreSQL 17 (`pg_trgm`), FFmpeg/FFprobe, `fpcalc`, server and web app
- [x] Cross-platform process supervision (Win32 Job Objects, Unix process groups, `SQUIRMY_SUPERVISED=1` stdin shutdown, crash backoff, sleep inhibition and wake reconnect)
- [x] Loopback-only authenticated control panel with first-run onboarding, LAN/QR Connect view, Backup & Restore, live Logs & Diagnostics, Start at Login and external `DATABASE_URL` override
- [x] Signed runtime updates (`manifest-envelope.json`, Ed25519 + SHA-256 verification) with automatic rollback on `/ready` failure, and native installers (`.dmg`, Inno Setup `.exe`/`.zip`, `.deb`, `.rpm`, `.AppImage`, `.tar.gz`)
- [x] Optional remote access relay (`apps/relay`, `packages/relay-go`): Ed25519-authenticated WebSocket + `yamux` tunnels, unbuffered streaming and WebSocket passthrough, `token`/`allowlist`/`open` modes, admin API, `squirmy-relay connect` Docker sidecar and multi-arch container image

## Deferred

- Purchasing through acquisition providers (priced offers, caps, budgets)
