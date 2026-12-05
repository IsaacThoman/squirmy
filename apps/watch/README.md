# Squirmy for Apple Watch

A native watchOS 26 app (SwiftUI, Swift 6, no dependencies) that talks to the Squirmy server itself. It is a
Squirmy Connect device of kind `watch`: it plays on its own speaker or headphones, controls the other devices,
and downloads music for offline listening. The iPhone app signs it in, sends downloads to it and shows its status
over WatchConnectivity; it carries no music or tokens.

```
apps/watch
├── SquirmyKit/        Swift package: models, REST and socket clients, session client and reducer, response cache,
│                      offline index, ThumbHash and backdrop colours, formatting. Compiled into the app module.
├── App/
│   ├── Core/          AppModel (state and actions), account and Keychain, settings, network, haptics, routes,
│   │                  Loader, ArtworkLoader, test hooks, the widgets' now-playing feed
│   ├── Playback/      AVFoundation engine and the audio session / Now Playing / remote commands
│   ├── Downloads/     background URLSession downloads and offline files
│   ├── Connectivity/  the WatchConnectivity link to the iPhone app
│   ├── Design/        theme and components (the UI's)
│   └── Features/      screens; Features/Debug is a placeholder UI over AppModel, not meant to ship
├── Shared/            compiled into the app and the widgets (App Group, SharedNowPlaying)
├── Widgets/           complications and Smart Stack widgets
├── UITests/           XCUITest smoke tests
├── project.json       the XcodeGen spec, the one list of targets and settings
└── scripts/generate.sh  writes SquirmyWatch.xcodeproj (git-ignored) from project.json
```

SquirmyKit is compiled into the app module, so the app never writes `import SquirmyKit`, and a free function in
the kit must not share a name with a method that calls it.

## Building and testing

```sh
cd apps/watch
scripts/generate.sh                                  # needs xcodegen
xcodebuild -project SquirmyWatch.xcodeproj -scheme SquirmyWatch \
  -destination 'platform=watchOS Simulator,name=<your simulator>' build
```

On a simulator build without a team, add `CODE_SIGN_IDENTITY=- CODE_SIGN_STYLE=Manual DEVELOPMENT_TEAM=` rather
than `CODE_SIGNING_ALLOWED=NO`: an unsigned app has no Keychain access, so the sign-in is lost on relaunch.

**Kit tests** run on macOS with Swift Testing:

```sh
cd SquirmyKit && swift test
```

**Live tests** read every route the watch uses with its models, and run the socket and session clients over
long-polling against a real server. They change the session and like then unlike one song, so point them at a
test server only. Skipped unless `SQUIRMY_TEST_SERVER` is set:

```sh
SQUIRMY_TEST_SERVER=http://127.0.0.1:4710 SQUIRMY_TEST_USERNAME=watch SQUIRMY_TEST_PASSWORD=… \
  swift test --filter LiveTests
```

**UI tests** (`UITests/SmokeUITests.swift`): `testLaunches` runs anywhere. The rest need a server with a library
and get it through xcodebuild's `TEST_RUNNER_` prefix:

| Variable | What it enables |
|---|---|
| `TEST_RUNNER_SQUIRMY_SERVER`, `_USERNAME`, `_PASSWORD` | sign in and play an album, download one, sign out |
| `TEST_RUNNER_SQUIRMY_DEVICE=<name>` | hand playback to that Connect device, control it, take it back |
| `TEST_RUNNER_SQUIRMY_DOWNLOAD_ALBUM=<id>` | the album to download (Discovery in the demo library) |
| `TEST_RUNNER_SQUIRMY_OFFLINE=1` | with the server stopped: play the downloaded album offline |
| `TEST_RUNNER_SQUIRMY_PAIRED_PHONE=1` | the `PairingUITests`, on a watch simulator paired with an iPhone one (below) |

### Testing with a paired iPhone

Pair a watch simulator with an iPhone one (`xcrun simctl pair <watch> <iphone>`), boot both, build the iOS app
(which embeds this one) and sign it in to a test server. `PairingUITests` then signs the watch in with the iPhone
and moves playback to it; whether the iPhone app is in front, in the background or not running is yours to set up.
What simulators do not do as devices do:

- **Installing.** The paired watch may not install the embedded app by itself (`appconduitd` reports no free space
  there). Install it with `xcrun simctl install <watch> <Squirmy.app>/Watch/SquirmyWatch.app`.
- **Queued transfers.** The Simulator does not support `transferUserInfo`, so a download or sign-out from the
  iPhone arrives only through the message sent while the watch app is open.
- **A backgrounded iPhone app that plays nothing** is killed about a second after leaving the foreground:
  the Simulator does not suspend an app with background audio, so WatchConnectivity reconnects in an app the
  system believes suspended, and `filecoordinationd` kills it (`launchd_sim` logs who sent the signal). The next
  message from the watch launches it again in the background. To keep it running there, have it playing.

## Test hooks (DEBUG builds only)

Launch environment variables, read by `App/Core/TestHooks.swift`:

| Variable | Effect |
|---|---|
| `SQUIRMY_RESET=1` | signs out on the server and wipes the account, settings, caches and downloads first |
| `SQUIRMY_SERVER`, `SQUIRMY_USERNAME`, `SQUIRMY_PASSWORD` | sign in with a password (skipped when already signed in there as that user) |
| `SQUIRMY_TWO_FACTOR_CODE` | answers the two-factor question that sign-in asks |
| `SQUIRMY_PAIR=1` with `SQUIRMY_SERVER` | shows a pairing code and QR instead |
| `SQUIRMY_ROUTE=<route>` | opens a screen once signed in |
| `SQUIRMY_FOREGROUND_DOWNLOADS=1` | downloads in-process instead of on the background session |
| `SQUIRMY_PHONE=sign-in` or `wake` | signs in through the paired iPhone, or wakes it and moves playback there |

With `simctl`, prefix them with `SIMCTL_CHILD_`. With XCUITest, set them in `launchEnvironment`.

## Routes

`Route` names a screen for deep links (`squirmy-watch://<route>`, which widgets and intents open through
`onOpenURL`), `SQUIRMY_ROUTE`, and notifications. The root view watches `app.route`, navigates and sets it back to
nil.

| Route | Screen |
|---|---|
| `home`, `radio`, `library`, `search`, `search?q=<text>` | the root's sections |
| `downloads`, `settings`, `sign-in` | |
| `now-playing`, `queue`, `devices`, `lyrics` | the player's pages |
| `liked` (or `liked-songs`), `playlists`, `artists`, `albums`, `songs` | library lists |
| `album/<id>`, `artist/<id>`, `playlist/<id>`, `mix/<id>` | detail pages |

`xcrun simctl openurl` cannot open a custom scheme on the watch simulator (error 115), so use `SQUIRMY_ROUTE`
there.

## Architecture for UI

Everything a screen reads or does goes through one `@Observable` object, `AppModel`, in the environment:

```swift
@Environment(AppModel.self) private var app
```

`SquirmyWatchApp` makes it, calls `launch()`, forwards `onOpenURL` to `app.open(url)` and the scene phase to
`becameActive()` / `enteredBackground()`, and hands the background URLSession events to the downloads. Screens
never make clients of their own.

### The app's state

| Property | Meaning |
|---|---|
| `phase` | `.launching`, `.signedOut`, `.ready` |
| `account`, `user` | who is signed in: server, username, display name, role; `user` once `/auth/me` answers |
| `connection`, `isOffline` | `.online`, `.connecting`, `.offline`; offline still browses the cache and plays downloads |
| `signIn` | the sign-in screen's state (below) |
| `notice` | a toast to show (`message`, `kind` info/success/error); set it back to nil once shown |
| `route` | a screen to open (above) |
| `settings` | `WatchSettings`: `streamQuality`, `cellularQuality`, `downloadQuality`, `streamOnCellular`, `downloadOnCellular`, `autoOpenNowPlaying`, `normalization`, `recentSearches`; changes save themselves |
| `network` | `NetworkMonitor`: `isOnline`, `isCellular`, `path` |
| `downloads` | `DownloadService` (see Downloads) |
| `phone` | `PhoneLink`: `isReachable`, `isCompanionInstalled`, `context` (what the phone said about itself) |
| `snapshot` | the playback session (see Now Playing) |

### Signing in

`signIn` is one of:

- `.idle`
- `.working(text)`: a request is on its way; show `text` with a spinner.
- `.twoFactor` / `.twoFactorFailed(message:)`: ask for a code; on a failure, show the message and ask again.
- `.pairing(PairingInfo)`: show `userCode`, `verificationURL` and the QR. Draw `qr` (a `QRMatrix`: `size`,
  `isDark(row:column:)`) with a `Canvas`, dark modules on white with its quiet zone. If `viaPhone` is set, the
  phone is approving it and the watch only waits.
- `.failed(message)`

Actions:
- `signInWithPhone()`: the paired iPhone names its server and approves the watch's pairing code.
- `startPairing(server:)`: a code to approve on the web or the phone.
- `signIn(server:username:password:)`, then `submitTwoFactor(code:)` when asked.
- `cancelSignIn()`, `signOut()`.

`AppModel.serverURL(_:)` accepts `music.example.com` and adds `https://`.

### A screen's data

Every read goes through the per-account response cache: the saved answer shows at once (offline too), and the
server's replaces it. A screen keeps a `Loader` in `@State` and starts it from `.task`:

```swift
struct AlbumScreen: View {
  @Environment(AppModel.self) private var app
  let id: String
  @State private var album = Loader<AlbumDetail>()

  var body: some View {
    content
      .task { await album.load(app, .album(id)) }
      .refreshable { await album.load(app, .album(id), refresh: true) }
  }
}
```

`Loader` has:
- `value`, the data shown;
- `error`, set only when there is nothing to show; show `error.userMessage`;
- `isLoading`;
- `isStale`, true when the value is the saved one and the server has not answered;
- `savedAt`;
- `update { … }`, for an optimistic edit.

`maxAge` (60 s by default) decides when the saved answer is old enough to ask the server again. Socket
`invalidate` and `changes` events refresh cached pages, hearts and summaries by themselves.

Endpoints (`Endpoint<Response>`, in `SquirmyKit/API/Endpoint.swift`) cover every route the watch uses:
- **Home and library:** `.home()`, `.libraryItems()`, `.libraryAlbums()`, `.collectionAlbums()`, `.likedAlbums()`, `.libraryArtists()`, `.likedArtists()`, `.libraryTracks()`, `.likedTracks()`, `.playlists()`.
- **Detail pages:** `.album(id)`, `.artist(id)`, `.artistReleases(id, section:)`, `.playlist(id)`, `.mix(id)`, `.trackMix(id)`, `.albumMix(id)`, `.track(id)`.
- **Search and lyrics:** `.search(text)`, `.lyrics(trackId)`.
- **Settings:** `.settings`.

Lists take `limit` and `cursor`; `Page<Item>` has `items` and `nextCursor`.

**Covers.** Use `await app.artwork(artwork, points: 40)`, which returns a `UIImage` sized for this watch's screen:
from memory, then a download's kept copy, then the disk cache, then the server.

Until the image arrives, draw `Backdrop.of(artwork)`:
- `mesh` (for a `MeshGradient`), `top`, `bottom` and `average` colours from the ThumbHash;
- the cover's `color` when there is no ThumbHash.

`ArtworkText.of(.dark)` gives text colours that read on it.

### Playing a list with its context

```swift
app.play(album.tracks, from: index, context: .album(album.summary))        // a row
app.play(album.tracks, context: .album(album.summary), shuffle: true)       // Shuffle
app.play(likedPage.items, from: index, context: .liked)
app.play(playlist.tracks, context: .playlist(playlist.summary))
app.play(results, from: index, context: .search(query))
```

- Pass every song of the list, not just the one tapped: unplayable songs are skipped, and `from` is the index tapped.
- Draw a row gray when `!app.canPlay(track)` (blocked, or catalog-only without request rights).
- `play` returns false and sets a notice when nothing can play.
- With `settings.autoOpenNowPlaying`, it also sets `route = .nowPlaying`.

Where it plays: on this watch if nothing plays on another device the user can see, else on that device (pass
`here: true` to force the watch). Radio: `await app.startRadio(.track(id))`, `.artist(id)` or
`.preset(.mood("chill"))`, `.preset(.decade(1990))`, `.preset(.deepCuts)`. `RadioPreset.moods` lists the moods
and each preset has a `title`.

### Now Playing

`app.snapshot` (`SessionClientSnapshot`) is the shared session as this watch sees it, with its own unacknowledged
commands applied.

**What plays**
- `snapshot.session.current`: a `QueueEntry` (`id`, `trackId`, `albumId`, `durationMs`, and `state`: ready,
  preparing or failed).
- `app.summary(of: entry)`: its `TrackSummary` (title, artists, album and cover, liked). It is nil until fetched;
  reading it observes the arrival.
- `snapshot.session.playing`, `.stalled` (show "Still loading…"), `.rate`, `.shuffle`, `.repeat`, `.autoplay`,
  `.context` (where it started: show "Playing from …").

**Position**
- Read `app.positionMs()` inside a `TimelineView(.periodic(from: .now, by: 0.5))`. It comes from the engine
  when the watch plays, else from the session clock.
- `formatDuration`, `formatRemaining(positionMs:durationMs:)`.

**Where it plays**
- `app.playsHere`, or `app.remoteDevice` (a `DeviceInfo`: `name`, `kind`). Use `deviceKindSymbol(kind)` and
  `deviceKindLabel(kind)`.

**Controls**
- `app.togglePlay()`, `next()`, `previous()` (restart, or go back near the start), `seek(to:)`.
- `setShuffle(_)`, `setRepeat(_)`, `setAutoplay(_)`, `setRate(_)` (when `snapshot.canSetRate`).
- Heart: `await app.setLiked(.track, id, !liked)`.

**Sleep timer**
- `app.sleepTimerMenu` (choices with `label` and `request`), `app.sleepTimerChosen`.
- `app.setSleepTimer(choice.request)`; `nil` turns it off.
- `app.sleepTimerText()` while one runs; poll it like the position.

**Format**
- `audioFormatLabel(snapshot.signal)`, e.g. "FLAC 24-bit", "AAC 256kbps".

**Trouble**
- `snapshot.outage`: the session paused on a song that failed (`trackId`, `kind`, `reason`).
- `snapshot.connection`: show calm "offline" states, not errors.

The audio session, Now Playing info (with the cover), lock-screen and AirPods commands (including like) are handled
by `PlaybackService`. Screens do nothing for them.

### Song menus

Per song:
- Play Next: `app.playNext([track])`.
- Add to Queue: `app.addToQueue([track])`.
- Heart: `await app.setLiked(.track, id, liked)`.
- Add to Playlist: list `await app.editablePlaylists()`, then `await app.addToPlaylist(playlistId, [track])`.
- Start Radio: `await app.startRadio(.track(id))`.
- Go to Album or Artist: `app.route = .album(id)`, or push the route.
- Download: `await app.download(.track, id)`.
- Share: `await app.shareLink(.track, id, albumId:)` gives the URL for a `ShareLink`.

Albums, playlists and artists:
- Heart (`.album`, `.playlist`, `.artist`).
- Pin to the library: `await app.setPinned(kind, id, true)`.
- Download (`.album`, `.playlist`, `.mix`, or `.liked` with `likedSongsId`).
- Start Radio for an artist.

Every action reports its own success or failure through `notice` and haptics.

### Devices and transfer

- `snapshot.devices` lists every Connect device (`id`, `name`, `kind`, `canPlay`, `isActive`, and `detached` with
  its own `playing` and `trackId` when it plays apart). This watch is `app.deviceId`. Show what a device plays from
  `snapshot.session.current` when it `isActive`.
- `app.transfer(to: device.id)` moves playback there (`app.deviceId` brings it back), keeping play or pause.
- When the iPhone is not in the list but `app.phone.isReachable`, offer it anyway: `await app.playOnPhone()`
  wakes its session over WatchConnectivity, then transfers to it once it connects.
- Headphones for the watch itself: playing on the watch activates the `.longFormAudio` session, and watchOS shows
  its own headphone picker when no route is ready. If the user dismisses it, `notice` says so and the session
  stays paused.

### Volume

- While the watch plays (`app.playsHere`), the crown is the system volume: put a `VolumeControl` (WatchKit) on Now
  Playing.
- While another device plays, bind the crown to `app.volume(of: id)` and `app.setVolume(value, of: id)` (0–1),
  with `.digitalCrownRotation`.

### Queue (Playing Next)

`snapshot.queue` has these parts, in play order:
- `manual`: "Next in Queue".
- `queue`: "Next from <context>".
- `autoplayQueue`: "Autoplay", shown when `snapshot.session.autoplay` is on.
- `history`: already played, newest last.

Rows are `QueueEntry`s. Get their titles with `app.summary(of:)`.

Actions:
- `app.jump(to: entry.id)` plays the entry, from the queue or the history.
- `removeFromQueue(entry.id)`, `moveInQueue(entry.id, to: index)`, `clearQueue()`.

### Lyrics

```swift
@State private var lyrics = Loader<Lyrics>()
// .task(id: current?.trackId) { if let id = current?.trackId { await lyrics.load(app, .lyrics(id)) } }
```

- If `lyrics.value?.isSynced` is true, highlight `lines[lyrics.lineIndex(at: app.positionMs()) ?? -1]` and centre
  it.
- Each `LyricLine` has `startMs`, `text`, optional `words` (with `startMs` and `endMs`, for a word-by-word fill)
  and `translation`.
- Tap a line to `app.seek(to: Double(line.startMs))`.
- Otherwise show `plain`.
- A 404 means there are no lyrics. `instrumental` means the song has none. `pending` means the lookup is still
  running: ask again.

### Downloads

`app.downloads` (`DownloadService`, observable):

| Read | Meaning |
|---|---|
| `progress(kind, id)` | `CollectionProgress?`: `state` (queued, downloading, done, failed), `done`/`total` songs, `bytes` |
| `isDownloaded(kind, id)` | every song is on the watch |
| `index.orderedCollections` | the Downloads list (`title`, `kind`, `entityId`, `artwork`); `index.progress(of: collection.id)` |
| `storageBytes` | space used (`formatBytes`) |
| `pausedReason` | `.offline` or `.cellular` (downloads wait for Wi-Fi unless `settings.downloadOnCellular`) |

Actions:
- `await app.download(kind, id, title:)` and `app.removeDownload(kind, id)`.
- `app.downloads.removeAll()`, `retryFailed()`, `await sync(force:)`.

Playlists, mixes and Liked Songs stay in sync by themselves: on launch, on the foreground, and when the server says
they changed. A downloaded song plays from its file, offline or not.

### Errors and offline

- Every failure is an `APIError`; show `userMessage`. `APIError.offline` is the no-network case.
- A screen with a saved value never shows an error: show `isStale` quietly instead, if at all.
- Offline, the whole library that was ever opened still browses from the cache, and downloads play with a full
  queue.
- Commands made offline apply at once on the watch and reach the server when it is back. Plays are reported then
  too.
- `snapshot.outage` explains a paused failed song. `notice` carries action results.

### Haptics

`Haptics.tap()`, `.success()`, `.failure()`, `.start()`, `.stop()`, `.limit()`. AppModel's actions already play
theirs; use these for UI-only feedback such as reaching the end of a list.

### Widgets

The app writes `SharedNowPlaying` (in `Shared/Shared.swift`) to the App Group
`group.com.isaacthoman.squirmy.watch`, and reloads widget timelines when the song, the play state or the device
changes. A widget reads it with:
- `SquirmyShared.readNowPlaying()`;
- the cover at `SquirmyShared.nowPlayingArtworkURL` when `hasArtwork`;
- `interval`, which drives `ProgressView(timerInterval:)` without waking the app.

## Playback

- **Device.** The watch plays with `AVQueuePlayer` and is a real Connect device:
  - it reports its state and plays;
  - it preloads the next song the session predicts;
  - it sends `trackEnded`, and trims songs to their gapless frame count when the server gives it.
- **Audio session.** `.longFormAudio` on watchOS. Playback starts only once headphones or the speaker route is
  active, and pauses when the headphones go.
- **Background.** While audio plays in the background, the socket (engine.io long-polling, since watchOS allows
  sockets only while audio streams) keeps the session live.

### Stream formats

Streams ask for `codecs=flac,alac,aac,mp3,wav,aiff` and `engine=native`. Opus and Vorbis come in Ogg, which AVPlayer
cannot read. Tested with AVPlayer against a live server, with the 3 s demo tones:

| Source | `original` | `high` (default) | `data_saver` |
|---|---|---|---|
| FLAC | FLAC as is | AAC 256 (ADTS) | MP3 192 |
| MP3 | as is | as is (≤ 256 kbps) | as is |
| AAC (M4A) | as is | as is | as is |

- **Streaming.** Originals, ADTS AAC and MP3 transcodes play and seek, including while the server is still
  transcoding. Those live transcodes report no duration, so the descriptor's `durationMs` is used.
  - The server's fragmented MP4 transcodes (`containers=fmp4`) would carry exact gapless numbers. But AVPlayer
    refuses one the server is still making (-11850): it is sent without byte ranges. They play once cached, which
    cannot be relied on. So streams use the classic profiles.
- **Downloads** do ask for `containers=fmp4`. A file on disk plays either way, and AAC-in-MP4 downloads carry
  their gapless frame counts.
- **Default.** `high` on Wi-Fi and `data_saver` on cellular. `original` sends FLAC as is, which costs a watch
  battery and data for no audible gain.
- **Gapless.** Originals and downloads are trimmed to their frame counts. Streamed ADTS and MP3 transcodes carry
  no gapless numbers, so a few milliseconds of encoder padding remain between them.

### Covers

watchOS has no WebP decoder: ImageIO there lists JPEG, HEIC and JPEG XL. So the watch asks for
`/api/v1/art/:id/:size.jpg`. The server's art route must serve `.jpg` renditions (JPEG, ETag `"<id>-<size>-jpeg"`)
next to `.webp`.

## WatchConnectivity

Dictionaries with a type in `t`. `accountKey` is the server's address as the iPhone app writes it (no trailing
slash, scheme and host in lower case, with any path a reverse proxy serves it under), then `|`, then the user id.
The watch's side is `App/Connectivity/PhoneLink.swift`, the iPhone's `apps/mobile/modules/watch` and
`apps/mobile/src/watch`.

| Direction | Message | Answer |
|---|---|---|
| watch → phone | `{t:"signIn.server"}` | `{ok, serverUrl, userId, username, displayName}` or `{ok:false, error:"signed_out"}` |
| watch → phone | `{t:"signIn.approve", userCode}` | `{ok}`; the watch then polls its pairing |
| watch → phone | `{t:"phone.wake"}` | `{ok, deviceId, name}` once the phone's session is connected |
| watch → phone (context) | `{t:"watch.status", signedIn, accountKey, serverUrl, username, deviceId, downloads:[{kind,id,title,done,total,bytes,state}], storageBytes}` | |
| phone → watch (context) | `{t:"phone.context", signedIn, accountKey, serverUrl, userId, username, deviceId, deviceName}` | a watch signed in through the phone signs out with it |
| phone → watch (user info, and a message while the watch app is open) | `{t:"download.add", accountKey, kind, id, title, sentAt}`, `{t:"download.remove", accountKey, kind, id, sentAt}`, `{t:"signOut", accountKey, sentAt}` | ignored for another account |

The two copies of a command carry the same `sentAt` (seconds since 1970). `PhoneInbox` carries out each one once
and drops one older than what it already took for the same item, so a queued download cannot undo a later removal.
Downloads that arrive while the watch is signed out wait for their account to sign in; those for another account
than the one signed in are ignored. A download whose song list cannot be read yet (offline, or the app launched
just to receive it) is kept and read later (`DownloadService.request`). `phone.context` also names the watch app's
installation (`watchInstallation`, which the watch ignores), so a reinstalled watch app is sent a context again.
