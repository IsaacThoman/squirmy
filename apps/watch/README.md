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
│   ├── Design/        theme and the shared components (see "Screens and components"), Menu/ the "…" menu
│   └── Features/      screens, one folder per area: Root (navigation), NowPlaying, Home, Library,
│                      Search, Album, Artist, Playlist, Mix, Downloads, Queue, Devices, Lyrics, Onboarding, Settings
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
| `TEST_RUNNER_SQUIRMY_SERVER`, `_USERNAME`, `_PASSWORD` | sign in and play an album; Now Playing (play, scrub, the menu, a toast, Up next as the page below it); download an album; sign out |
| `TEST_RUNNER_SQUIRMY_ALBUM=<title>` | the album to play (default "Afterglow Drive", the first by title in the demo library) |
| `TEST_RUNNER_SQUIRMY_DEVICE=<name>` | hand playback to that Connect device, control it, take it back |
| `TEST_RUNNER_SQUIRMY_DOWNLOAD_ALBUM=<title>` | the album to download (default "Porchlight" in the smoke tests, "Afterglow Drive" in the browsing ones) |
| `TEST_RUNNER_SQUIRMY_OFFLINE=1` | with the server stopped: play the downloaded album offline |
| `TEST_RUNNER_SQUIRMY_PAIRED_PHONE=1` | the `PairingUITests`, on a watch simulator paired with an iPhone one (below) |

`UITests/BrowseUITests.swift` needs the same three variables and covers browsing: an album from the Library,
played; a search typed into the field (the system keyboard: `.searchable` is a text field labelled "Search"),
its See All and a song from it; the All and Library scopes; Similar songs from an album's menu and page and from an
artist's page; titles
kept whole at accessibility text sizes; a download from an album's page, listed in Downloads, and a
swipe that removes it. `TEST_RUNNER_SQUIRMY_SEARCH=<text>` is what it searches for (default "Pale") and
`TEST_RUNNER_SQUIRMY_DOWNLOAD_ALBUM=<title>` the album it downloads (default the demo library's "Afterglow Drive").
Tests name albums, artists and songs by title and look their ids up over the API (`UITests/TestServer.swift`), so
they run against any freshly seeded demo server.
For `testPlaysDownloadsOffline`, run `testDownloadsAnAlbumFromItsPage`, stop the server, then run it with
`TEST_RUNNER_SQUIRMY_OFFLINE=1`: it plays the downloaded songs and searches them offline.

`UITests/PlayerSystemUITests.swift` takes the same server variables and covers Playing Next (shuffle, repeat,
autoplay, Remove, Play next, Clear, jumping to a row, Undo on a removal's toast), pinning the playing album from the
Now Playing menu (`TEST_RUNNER_SQUIRMY_LIBRARY_ALBUM`, default Pale Fruit), lyrics (a line, tapping one, the Now button), settings
(a switch, signing out) and signing in with a pairing code that the test approves over the API. With
`TEST_RUNNER_SQUIRMY_DEVICE` it also moves playback to that device from the output page and back. The tests play
through `SQUIRMY_INTENT` (below), which is also how they exercise the Siri intents.

For offline relaunch tests, build the simulator app with `CODE_SIGN_IDENTITY=- CODE_SIGN_STYLE=Manual DEVELOPMENT_TEAM=`
so it has its Keychain entitlements. Download an album on the same simulator before taking the server offline.

For transfer failures, run the demo stack's `second-device.mjs` with `--serve` on your own demo server. Start a normal TV playing an album, then start one receiver for each row below. From the repository root, prefix the fixture command with `SQUIRMY_REPO="$PWD" SQUIRMY_HANDOFF_FIXTURE=<mode>` and run `node --import ./apps/watch/scripts/handoff-fixture.mjs <stack>/second-device.mjs --instance <instance> --serve --name '<name>'`.

| Mode | Receiver name |
| --- | --- |
| `reject` | A Receiver Rejects |
| `stall` | B Receiver Stalls |
| `disconnect` | C Receiver Quits |
| `slow` | D Receiver Slow (ready after `SQUIRMY_HANDOFF_SLOW_MS`, 6000 by default; the song-end test waits for a song's last seconds) |

Run `HandoffUITests` with `TEST_RUNNER_SQUIRMY_HANDOFF=1` and `TEST_RUNNER_SQUIRMY_DEVICE` set to the playing TV.
A stalled handoff ends at the server's 12 s window, or later when the TV's song ends meanwhile (the handoff follows
the new song with a fresh window, never past the watch's 26 s deadline), so the tests wait 32 s for its failure.
To check the source engine in addition to the confirmed session clock, run the TV with
`SQUIRMY_HANDOFF_FIXTURE=source SQUIRMY_HANDOFF_TRACE=<file>` using the same preload and pass that file to the
runner as `TEST_RUNNER_SQUIRMY_HANDOFF_TRACE`. Start the TV playing before the run. To test losing the established
output, run `testDisconnectedOutputRequiresAnExplicitChoice` by itself with `SQUIRMY_HANDOFF_DROP_FILE` on the source
and `TEST_RUNNER_SQUIRMY_HANDOFF_DROP_FILE` pointing at the same nonexistent file. The test creates it after seeing
the source playing, and the fixture disconnects. Delete the file before restarting the fixture.
Use `TEST_RUNNER_SQUIRMY_TEST_CROWN=1` to measure the volume after a half turn, with only the source fixture
serving. Run the kit's live handoff tests with `SQUIRMY_TEST_HANDOFF=1`. Run the suites separately and restart the
disconnect fixture between them.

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

`UITests/NowPlayingLayoutUITests.swift` takes the same server variables and checks Now Playing's layout on the
simulator's watch size: no device chip while the watch plays, a cover at least 45 % of the width (60 % at rest) with
the title and a toast clear of it, the title and artist on two lines, a lost device's line under the title and whole,
the seek control's value, a tap on the clock's band waking the resting player, and the "…" menu's labels on one line.
With `TEST_RUNNER_SQUIRMY_DEVICE` naming a device that already plays (start the stack's TV first), it checks that
Now Playing names it in text: on the chip, or in the artist's place as it opens and wakes where the chip has no room,
and that the crown's volume indicator is clear of the page dots, the cover, the title and the "…" button.
`TEST_RUNNER_SQUIRMY_SHOTS_TEXT=<UIContentSizeCategory>` runs it at another text size.

`UITests/BrowsePagesUITests.swift` (the same three variables) covers the finer points of browsing: Search opening on
recents or suggestions and listing three results on the first screen of the larger watches, what Search remembers
and Clear, Continue from here (offered for the song playing from another list, not in the list that plays it),
Play and Shuffle on Liked Songs, an artist's latest release, one shape for the Library's tiles, a download's progress
in the page's header and no toast over the title (`SQUIRMY_HOLD_DOWNLOADS`), a download that would not fit
(`SQUIRMY_FREE_BYTES`: "Needs …" on one line) and the storage warning, the manual sign-in's full-size button and
server choices, the welcome screen's first way in on the first screen at any text size, and, at accessibility sizes,
a title the bar would clip shown whole in the content.

`UITests/TourUITests.swift` screenshots every screen and state for design review, only when
`TEST_RUNNER_SQUIRMY_SHOTS=<folder>` is set (see the file for its other variables). Its `browse`, `dl` and `widgets`
parts take the Library, Search, Liked Songs, artist and Downloads screens, a download's progress and the DEBUG
widget gallery (Settings › Widget gallery, every complication family in its states, the inline one included); `shortcuts`
scrolls the watch's Shortcuts app, which lists Squirmy's App Shortcuts. Toolbar buttons with a lone
symbol (the close buttons) take the symbol's name as their identifier on watchOS, so tests find those by label
("Close").

`UITests/PlayerSystemTourUITests.swift` does the same for Playing Next, the output page, lyrics, settings,
onboarding, a detail page's toast, toasts at the foot of a cover page and a list (`toasts`), and Now Playing awake, at rest, with its menu, a toast, a lost device, in Always On
and with the volume. `TEST_RUNNER_SQUIRMY_SHOTS_TEXT=<UIContentSizeCategory>`
draws it at another text size and `TEST_RUNNER_SQUIRMY_SHOTS_ONLY=queue,devices,…` takes only some parts.

`UITests/FlowUITests.swift` walks whole flows as a person would, for screen recordings: only when
`TEST_RUNNER_SQUIRMY_FLOW=launch,slow,player,menu,queue,devices,home,album,artist,library,search,downloads,offline,signin`
(any of them) is set. `TEST_RUNNER_SQUIRMY_FLOW_MARKS=<file>` gets each flow's start and end time, to cut a
recording (`xcrun simctl io <watch> recordVideo`) into one clip per flow; with `TEST_RUNNER_SQUIRMY_SHOTS` it also
takes screenshots. `offline` needs the server stopped after `downloads`; `devices` needs
`TEST_RUNNER_SQUIRMY_DEVICE`; `slow` needs the server behind a proxy that holds each new connection a few
seconds (it checks that a tap while the app connects keeps Now Playing from opening over the wearer).

On watchOS a `confirmationDialog` button drops its `accessibilityIdentifier`, so tests find those by label, and a
parent's identifier replaces its children's unless the parent is `.accessibilityElement(children: .contain)`.
The simulator delivers `rotateDigitalCrown` a few seconds late: swipe where a test needs to scroll now.

## Test hooks (DEBUG builds only)

Launch environment variables, read by `App/Core/TestHooks.swift` (the last two by `LostOutput.swift` and `Toast.swift`):

| Variable | Effect |
|---|---|
| `SQUIRMY_RESET=1` | signs out on the server and wipes the account, settings, caches and downloads first |
| `SQUIRMY_SERVER`, `SQUIRMY_USERNAME`, `SQUIRMY_PASSWORD` | sign in with a password (skipped when already signed in there as that user) |
| `SQUIRMY_TWO_FACTOR_CODE` | answers the two-factor question that sign-in asks |
| `SQUIRMY_PAIR=1` with `SQUIRMY_SERVER` | shows a pairing code and QR instead |
| `SQUIRMY_ROUTE=<route>` | opens a screen once signed in |
| `SQUIRMY_DETAIL_PAGE=1` | album, playlist, mix, Liked Songs and artist pages open on their second page (the songs) |
| `SQUIRMY_FOREGROUND_DOWNLOADS=1` | downloads in-process instead of on the background session |
| `SQUIRMY_PHONE=sign-in` or `wake` | signs in through the paired iPhone, or wakes it and moves playback there |
| `SQUIRMY_INTENT=<name>` | once online, runs a Siri intent: `liked`, `shuffle`, `pause`, `resume`, `next`, `heart`, or `play:<entity id>` (`play:album:<id>`); a toast says if it failed, then `SQUIRMY_ROUTE` comes back on top |
| `SQUIRMY_HOLD_DOWNLOADS=1` | songs wait as if for Wi-Fi, so a download's progress stays on screen ("Wi-Fi needed" in the page's header) |
| `SQUIRMY_FREE_BYTES=<bytes>` | the free space the watch reports (Downloads' storage bar, the room a download needs), for showing the low-space warning |
| `SQUIRMY_SHOW_VOLUME=1` | keeps Now Playing's crown volume indicator up |
| `SQUIRMY_ALWAYS_ON=1` | draws Now Playing as Always On does |
| `SQUIRMY_LOST_OUTPUT=<name>`, `<name>\|<kind>` or `<name>\|<kind>\|reconnecting` | Now Playing shows that device (a TV unless a `DeviceKind` follows) as disconnected, with Try again and Play here, or as reconnecting |
| `SQUIRMY_SLOW_TOASTS=1` | toasts stay four times as long, for tests that measure or screenshot one |

With `simctl`, prefix them with `SIMCTL_CHILD_`. With XCUITest, set them in `launchEnvironment`.

## Routes

`Route` names a screen for deep links (`squirmy-watch://<route>`, which widgets and intents open through
`onOpenURL`), `SQUIRMY_ROUTE`, and notifications. The root view watches `app.route`, navigates and sets it back to
nil.

| Route | Screen |
|---|---|
| `home`, `library`, `search`, `search?q=<text>` | the root's sections |
| `downloads`, `settings`, `sign-in` | |
| `now-playing`, `queue`, `devices`, `lyrics` | the player's pages |
| `liked` (or `liked-songs`), `playlists`, `artists`, `albums`, `songs` | library lists |
| `album/<id>`, `artist/<id>`, `playlist/<id>`, `mix/<id>` | detail pages |
| `search/<text>` | Search with that text searched (the form `SQUIRMY_ROUTE` takes) |
| `home/<section id>` | a Home section's See All |
| `search/<songs\|artists\|albums\|playlists>?q=<text>` | every search result of one kind |
| `artist/<id>/songs`, `artist/<id>/releases/<section>`, `artist/<id>/similar` | an artist's top songs, one kind of release, similar artists |
| `similar/track/<id>`, `similar/album/<id>`, `similar/artist/<id>` | Similar songs: the server's mix of songs like a song, an album or an artist |
| `downloads/songs` | every downloaded song |

The last six are `Route.browse(BrowseRoute)` (`Features/Browse/BrowseRoute.swift`), shown by `BrowseDestination`.

The player's routes open Now Playing over whatever is showing (`queue` turns it to Up next, the page below it;
`devices` and `lyrics` open over it); the root's sections start the stack afresh; the others push onto it.

`xcrun simctl openurl` cannot open a custom scheme on the watch simulator (error 115), so use `SQUIRMY_ROUTE`
there.

## Screens and components

`Features/Root` owns navigation; `Design` holds what every screen shares. A new screen is a view in
`Features/<Area>` reached by a `Route` (add the case to `RouteDestination` in `RootView.swift`). The browsing
screens share the pieces in `Features/Browse` (below).

### Navigation

`Navigator` (in the environment: `@Environment(Navigator.self) private var navigator`):

| Call | Does |
|---|---|
| `navigator.open(route)` | goes to a route: pushes it, starts a section afresh, or opens the player (closing a menu or the player first when one covers the stack; the push waits for them to finish going) |
| `NavigationLink(value: Route.album(id))` | the usual push; every destination gets the Now Playing button |
| `navigator.openPlayer()`, `openPlayer(.queue)` | Now Playing, turned to Up next with `.queue`, or with devices or lyrics over it |
| `navigator.showNowPlaying()` | turns the player back from Up next to Now Playing |
| `navigator.showMenu(subject)` | the "…" menu, over the top layer (inside a sheet it pushes) |
| `navigator.show(.devices)` | a player page over the top layer |
| `navigator.dismissSheet()`, `closePlayer()` | close them |

Deep links, widgets and `SQUIRMY_ROUTE` set `app.route`, which `MainView` follows. With `settings.autoOpenNowPlaying`
on, the first confirmed playing session opens Now Playing at launch if the wearer has left the root alone.
This also works on slow connections. Starting music from the watch opens it too.

Layers: the root stack, the player (a full-screen cover: Now Playing and, a swipe or a crown turn below it, Up next,
as vertical pages over one cover backdrop), and one sheet over either (the menu or a player page, with an X at the
top left). Each is a `presentationLayer()`; a toast shows on the top one (in Now Playing's transport, clear of its title
and cover; at the bottom elsewhere, Up next included, over a soft scrim that blurs what lies there while the page's
backdrop stays, and a detail page's cover moves up for a tall one). Covers report their dismissal (`coverDidDismiss`), and a push waits for it
rather than a fixed delay. Don't present sheets of your own for these; use the navigator.

### The "…" menu

`MenuSubject` says what the menu is about: `.nowPlaying`, `.track(track, shownOn:)`, `.album(album, pinned:)`,
`.playlist(playlist, pinned:)`, `.mix(mix, pinned:)`, `.artist(artist, pinned:)`, `.liked(pinned:)`. Pass `pinned` when the
screen knows it (Library items do); otherwise the menu offers Pin or Unpin from `app.pinBook`, every pin as the
Library's first page lists them (read at sign-in and again as each menu opens), and whether the item is in the
Library from the item itself (an album from its page). Now Playing offers to pin the song's album. Pass
`shownOn` on an album or artist page so the menu leaves out "Go to" that page.

- `MenuButton(subject)`: the round "…" button (cards, bottom bars, page headers).
- `.actionMenu(subject)` on a row or card: long press opens it, a trailing swipe offers More, VoiceOver gets a More
  action.
- `navigator.showMenu(subject)` from anywhere else.

`MenuBuilder` (in `Design/Menu/MenuModel.swift`) decides the items, with the iPhone's wording and symbols: Play,
Shuffle, Play next, Add to queue, Save to / Remove from library (the one heart), Add to playlist (a picker with
New playlist), Download / Remove download / Cancel download, Similar songs, Sleep timer, Share (makes a
share link), Go to album / artist, Pin / Unpin, Block / Unblock song. Actions close the menu at once and answer with a
toast. The menu's pills are flat platters (`CoverPlatterStyle`) and its secondary lines take the cover's palette.

A long menu keeps its first screen short: items marked `rare` (Up next on Now Playing; Similar songs, a
sleep timer not yet running, Share and Block song on a song; Pin, Similar songs and Share on an album) move behind a
**More** row, which pushes `SheetStep.more(subject)` with the rest (`MenuBuilder.items(for:on: .more)`). It nests only
when there are at least two rare items and more than `MenuBuilder.firstScreenLimit` (8) in all. Continue from here
stays first. In UI tests, `app.openMenuMore()` and `app.rareMenuItem(id)` (`UITests/MenuHelpers.swift`) reach them.

### Components

| Component | Use |
|---|---|
| `Theme` | colours (`accent` #CBC1FF, `surface`, `secondary`, `danger`…) and radii; `ScreenSize` (`isCompact` 40–41 mm, `isRegular` 42–44 mm, `isSmallOrRegular` 40–44 mm, `isLarge` 45–49 mm, `isShort` `height < 230`) |
| `CoverView(artwork:points:cornerRadius:circle:symbol:)` | a cover from `app.artwork`, with its ThumbHash or colour while it loads and a glyph tile when there is none |
| `ArtworkPalette.of(artwork)` | a cover's colours from SquirmyKit's `CoverPalette`: `mesh` (muted), `tint` (artist lines, small labels; 4.5:1 over the mesh), `secondary` (white at the opacity that reaches 4.5:1), `glass` (controls over it) |
| `CoverPlatter`, `CoverPlatterStyle` | a flat translucent fill for rows and pills over a cover backdrop (solid with Reduce Transparency) |
| `ArtworkBackdrop(palette:animated:)` | the drifting cover mesh behind a page: `.containerBackground(for: .navigation) { ArtworkBackdrop(…) }` |
| `.nowPlayingButton()` | the Now Playing toolbar button (bars in a progress ring); pushed screens already have it |
| `TintedCard(artwork:title:subtitle:…menu:)` | Home's big card tinted from its cover, with its "…" |
| `SongRow(track:leading:subtitle:)` | a song: cover or number (bars on the one playing), explicit badge, download glyph, gray when it can't play; at accessibility sizes on 40 and 41 mm the cover goes above the title |
| `NavigationRow(title:symbol:detail:)`, `SectionHeader`, `SeeAllButton` | list rows and headers |
| `EqualizerBars(playing:)`, `ProgressRing(progress:)`, `ExplicitBadge()`, `DownloadGlyph(state:)` | indicators; `app.downloadState(of: track)` or `app.downloadState(kind, id)` gives the glyph's state |
| `MarqueeText(text:explicit:passes:)` | one line that scrolls when it does not fit, stopping after `passes` (Now Playing at rest); still with Reduce Motion and in Always On |
| `GlassCircleButton(symbol:label:action:)`, `GlassCircleStyle(tint:prominent:)` | round glass buttons |
| `EmptyStateView(title:message:symbol:action:)`, `.failed(error, retry:)` | empty and error states with the worm |
| `SkeletonRows(count:compact:)`, `SkeletonCard()`, `.shimmering()` | placeholders for a first load and a next page |
| `OfflineNote()` | the quiet "Offline · showing downloads" line |
| `WormMark(size:bobbing:)` | the mascot |
| `Motion.snappy/spring/arrive(reduceMotion)`, `.edgeScaling()` | animations that respect Reduce Motion; the scale-and-fade cards do at the list's edges |

Toasts: set `app.notice = Notice("Added to Golden Hour", kind: .success, symbol: "text.badge.plus")`; the top
layer shows it as a pill for two seconds and VoiceOver reads it. With `action: Notice.Action(title: "Undo") { … }` it
carries a button (`toastAction`) and stays for four and a half. The button sits beside the message while the whole
message fits there (or its `short` form, which must still say what matters); otherwise the message takes the lines it
needs above a full-width button, at any size. A toast at the bottom has its own band: the layer draws a `ToastScrim` there
(blurred and darkened, rising from a soft edge, never a straight cut), a detail page's cover moves up to clear a tall
toast (`toastInset`), and Up next's list fades out above its `ToastSlot` (`ToastFadeMask`, which the lyrics' Now button
uses too), so a toast never sits over a row; at accessibility sizes its rows also fade out just above the list's frame,
under the X and History (`BarFadeMask`). A message with no button keeps to one line, else its `short` form on one
line, else either whole on two lines (an error or a note); a message whose whole sentence needs more gives a `short`
form, and VoiceOver hears `spoken`. Give a message with figures a `spoken` form when its few words leave
something out ("Needs 14 MB" says the rest to VoiceOver); SquirmyKit's `formatBytes`, `formatTotalDuration` and
`plural` join a figure to its unit with a no-break space.

### Browsing pieces

`Features/Browse` holds what Home, Library, Search, the detail pages and Downloads share:

| Piece | Use |
|---|---|
| `.browseTitle(_:inContent:)`, `.pageTitle(_:)`, `ContentTitle(_:)` | a screen's large white title, as Apple's "Music"; with `inContent` (and `pageTitle`, for a menu's pickers) the title moves out of the bar at accessibility text sizes and the screen's `ContentTitle` row shows it whole; at those sizes the list's top edge is hard (`largeTextScrollEdge()`), so rows never read under the bar's title and buttons |
| `DetailPager(palette:hero:content:)`, `HeroPage(…)`, `HeroSkeleton(round:)` | a detail page: a vertical-page `TabView` whose first page is the cover (or round portrait) with Play bottom-left (`playAlbum`), the marquee title and the "…" (`pageMore`), and whose second page is the songs and sections. From the xxxLarge text size the first page stacks and scrolls: Play, the art (sized from what the measured title leaves) and the "…" in a row, then the whole title and subtitle |
| `MixView(source:)`, `SimilarSongsSection(seed:id:)` | a mix page, for a mix or Similar songs (of a song, an album or an artist); the first of an album's similar songs under its page |
| `SongsPage(items:context:download:footer:empty:paged:)` | a playlist's, mix's or Liked Songs' second page: songs, then Shuffle and Download, progress and details (Liked Songs, whose list is long, puts Play, Shuffle and Download first) |
| `ContinueList`, `app.tapSong(_:at:context:)`, `.actionMenu(.track(_:in:at:context:shownOn:))` | a song row in a list: tapping the playing song of the same list pauses or resumes it, tapping another starts the list from it; while another list plays, the song's menu begins with "Continue from here" (the rest of this list plays after the current song, `.continueFrom` in the session) |
| `RecentResults.shared` | what Search's first screen lists as Recently viewed: the last results opened or played, per account (`SearchResult`, twelve kept) |
| `CollectionRow(title:subtitle:…art:)`, `CollectionArt` | an album, artist (round), playlist (mosaic) or Liked Songs row; gray when it can't play |
| `PagedLoader { .endpoint(cursor: $0) }`, `LoadMoreRow(loader:)` | a cursor-paged list that loads its next page as the crown nears its end; `reset` re-sorts |
| `LoadState(isLoading:error:isEmpty:empty:retry:)`, `EmptyStateView.loadFailed(_:retry:)` | a list's skeleton, empty and failed states ("Can't reach your server" when the server does not answer) |
| `BrowseHeader`, `SeeAllLink(route:subject:)`, `.platter()` | section headers, the See all capsule, a list platter for rows outside a `List` |
| `HeroPage(download:)` | while the collection downloads, the page's subtitle gives way to its progress ("3 of 12", "Waiting", "Wi-Fi needed", "No room"), so no toast covers the title |
| `PageActionButton`, `HeartButton`, `DownloadButton`, `DownloadStatusRow`, `PlayShuffleButtons` | a page's action row and its download progress (`shuffle`, `heart`, `download`/`downloading`/`downloaded`, `downloadState`, `playAll`) |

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
| `phase` | `.launching`, `.signedOut`, `.ready`; with a saved account the app reads its saved session and songs before the first frame and starts `.ready` on the cached root, connecting behind it (no launch screen) |
| `account`, `user` | who is signed in: server, username, display name, role; `user` once `/auth/me` answers |
| `connection`, `isOffline` | `.online`, `.connecting`, `.offline`; offline still browses the cache and plays downloads |
| `signIn` | the sign-in screen's state (below) |
| `notice` | a toast to show (`message`, `kind` info/success/error, optional SF Symbol); the top layer shows it and sets it back to nil |
| `route` | a screen to open (above) |
| `settings` | `WatchSettings`: `streamQuality`, `cellularQuality`, `downloadQuality`, `streamOnCellular`, `downloadOnCellular`, `autoOpenNowPlaying`, `normalization`; changes save themselves |
| `network` | `NetworkMonitor`: advisory `isCellular` and `path` (from `URLSessionTaskTransactionMetrics` and satisfied `NWPathMonitor` updates; never marks offline per TN3135) |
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

The manual sign-in lists the servers to pick instead of typing (`ServerChoices`): the paired iPhone's, those found on the local
network, then the last three used (`OnboardingMemory`). `ServerDiscovery` browses `_squirmy._tcp` with Network.framework (`NetService`
is not on watchOS); a server advertises it when `SQUIRMY_LAN_DISCOVERY` is on, and the instance name `Name (machine:port)` says
where it is. `Info.plist` lists the Bonjour service and says why the local network is used. On a watch, Network.framework is
for apps in an active audio session only (Apple's TN3135; the SDK headers mark `NWBrowser` available and say nothing of it,
and the Simulator does not enforce it), so at sign-in browsing may find nothing on hardware. Nothing waits on it: there is
no "searching" row or spinner, the list shows only what is known, and a browser that fails or is refused is cancelled.
Signing in with the iPhone (`PhoneLink`) waits up to 10 s for the phone to become reachable, as it may not be yet just
after the watch app opens, and sends a request again once when WatchConnectivity says it never left.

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
- **Detail pages:** `.album(id)`, `.artist(id)`, `.artistReleases(id, section:)`, `.playlist(id)`, `.mix(id)`, `.trackMix(id)`, `.albumMix(id)`, `.artistMix(id)`, `.track(id)`.
- **Search and lyrics:** `.search(text, limit:, scope:, type:, offset:, catalog:)` (`scope` "server" or "library",
  `catalog: false` to leave the catalog out; `type` and `offset` page one kind, the server stops at offset 450),
  `.lyrics(trackId)`. Search's All and Library pills (`scope-all`, `scope-library`, remembered) pick between the
  first two; its See All pages 30 at a time.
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
- Draw a row gray when `!app.canPlay(track)`: its artist or the song blocked, explicit with explicit content off for
  the account, or catalog-only without request rights. `app.grayReason(track)` says which, in the iPhone's words
  ("Artist blocked", "Song blocked", "Explicit content is off", "Not available"). A gray row tapped says why and plays nothing.
- `play` returns false and sets a notice when nothing can play.
- With `settings.autoOpenNowPlaying`, it also sets `route = .nowPlaying`.

Where it plays: on this watch if nothing plays on another device the user can see, else on that device (pass
`here: true` to force the watch). Songs like a song, an album or an artist are a Similar songs mix:
`navigator.open(.browse(.similarSongs(.artist, id)))` opens it (`.track`, `.album` too).

### Now Playing

`app.snapshot` (`SessionClientSnapshot`) is the shared session as this watch sees it, with its own unacknowledged
commands applied.

**What plays**
- `snapshot.session.current`: a `QueueEntry` (`id`, `trackId`, `albumId`, `durationMs`, and `state`: ready,
  preparing or failed).
- `app.summary(of: entry)`: its `TrackSummary` (title, artists, album and cover, liked). It is nil until fetched;
  reading it observes the arrival.
- `app.playingNow` for play/pause buttons. Remote playback counts while the remote output and this watch's
  server connection are both live. The toolbar drops the remote progress and track accessibility value while
  offline. Local playback still shows while offline.
- `snapshot.session.playing`, `.stalled` (show "Still loading…"), `.rate`, `.shuffle`, `.repeat`, `.autoplay`,
  `.context` (where it started: show "Playing from …").

**Position**
- Read `app.positionMs()` inside a `TimelineView(.periodic(from: .now, by: 0.5))`. It comes from the engine
  when the watch plays, else from the session clock.
- `formatDuration`, `formatRemaining(positionMs:durationMs:)`.

**Where it plays**
- `app.playsHere`, or `app.remoteDevice` (a `DeviceInfo`: `name`, `kind`). Use `deviceKindSymbol(kind)` and
  `deviceKindLabel(kind)`.
- `app.disconnectedOutput` holds the last remote output lost during the current song, including after the server's
  grace period. While `reconnecting` (the server's 20 s grace, plus a little, unless it ends sooner) Now Playing and
  Devices say “Reconnecting…” with a spinner; after it, Now Playing says “<name> disconnected” and offers **Play here**
  (`await app.playHereAfterDisconnect()`) or **Try again** (`await app.retryDisconnectedOutput()`).
- `handoffFailureMessage(reason, device:)` (`Features/Devices/HandoffFailure.swift`) is the one wording of a refused or
  failed handoff, used by Devices and by Now Playing's lost device.
  Both return `SessionMoveResult`. Starting a new song or getting a confirmed output clears the notice.
- The device picker uses `DeviceIdentity.localName` for **This Watch** and shows the current song and cover for each
  output that has one. Task cancellation sends `session:handoffCancel` while the receiver is preparing.
  Confirmed handoff plays the receiver at zero gain until the new output is committed.
- Use `AppModel.remoteCrownVolumeStep` with low sensitivity and haptics enabled for the remote crown. A turn
  covers roughly the full volume range, the same on every size.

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
- Similar songs: `navigator.open(.browse(.similarSongs(.track, id)))`.
- Go to Album or Artist: `navigator.open(.album(id))`.
- Download: `await app.download(.track, id)`.
- Share: `await app.shareLink(.track, id, albumId:)` gives the URL for a `ShareLink`.
- Block or unblock: `await app.setBlocked(track, true)`; it stops playing and leaves the lists.
- New playlist with songs: `await app.createPlaylist(named:adding:)`.

`await app.fetch(endpoint)` loads one value outside a screen's `Loader` (a menu playing an album's songs), with a
toast on failure. The "…" menu (above) already offers all of these.

Albums, playlists, mixes and artists:
- Heart (`.album`, `.artist`, `.mix`: a hearted mix is saved to the Library, where it lists with the albums and playlists).
- Pin to the library: `await app.setPinned(kind, id, true)`.
- Download (`.album`, `.playlist`, `.mix`, or `.liked` with `likedSongsId`).
- Similar songs for an album or an artist (`.similarSongs(.album, id)`, `.similarSongs(.artist, id)`).

Every action reports its own success or failure through `notice` and haptics.

### Devices and transfer

- `snapshot.devices` lists every Connect device (`id`, `name`, `kind`, `canPlay`, `isActive`, and `detached` with
  its own `playing` and `trackId` when it plays apart). This watch is `app.deviceId`. Show what a device plays from
  `snapshot.session.current` when it `isActive`.
- `await app.transfer(to: device.id)` moves playback there (`app.deviceId` brings it back), keeping play or pause. The server replies after the receiving engine is ready. It restores the source on a refusal, receiver disconnect or timeout when the source is still available.
- When the iPhone is not in the list but `app.phone.isReachable`, offer it anyway: `await app.playOnPhone()`
  wakes its session over WatchConnectivity, then transfers to it once it connects.
- The output page (`Features/Devices`) shows the current output and named Squirmy Connect devices first, then remote volume and Bluetooth headphones. A tap on the volume's bar or either of its buttons gives it the crown for a moment. A move that works says "Playing on …" in a toast, except back on Now Playing, which names the device itself (VoiceOver hears it). What a failed move says, and the words for a device that dropped out ("Living Room TV disconnected", or the device's name by the warning glyph where a line has no room), are in `HandoffFailure.swift`, for the output page and Now Playing alike. The device row identifiers are `device-<name>` (`device-This Apple Watch` for the watch).
- Headphones for the watch itself: playing on the watch activates the `.longFormAudio` session, and watchOS shows
  its own headphone picker when no route is ready. If the user dismisses it, `notice` says so and the session
  stays paused.

### Volume

Now Playing does both (`Features/NowPlaying`):
- While the watch plays (`app.playsHere`), the crown is the system volume through WatchKit's
  `WKInterfaceVolumeControl` (SwiftUI has none on watchOS), shown by the crown as the level changes.
- While another device plays, the crown is bound to `app.volume(of: id)` / `app.setVolume(value, of: id)` (0–1)
  with `.digitalCrownRotation`, and a speaker and bar show beside the page dots, whose place watchOS gives to its
  own crown bar while the crown turns. The volume's bar ends above the title (`PlayerLayout.volumeBar`), so it is
  shorter where the title sits higher.

### Queue (Playing Next)

`snapshot.queue` has these parts, in play order:
- `manual`: "Next in Queue".
- `queue`: "Next from <context>".
- `autoplayQueue`: "Autoplay", shown when `snapshot.session.autoplay` is on.
- `history`: already played, newest last.

Rows are `QueueEntry`s. Get their titles with `app.summary(of:)`.

Actions:
- `app.jump(to: entry.id)` plays the entry, from the queue or the history.
- `removeFromQueue(entry.id)`, `moveInQueue(entry.id, to: index)`, `clearQueue()`; Up next uses
  `removeFromQueueOfferingUndo` and `clearQueueOfferingUndo`, whose toast undoes the command by its id.

Up next is the player's second page (`Features/Queue`): the device the music plays on when it isn't this watch
(`queue-output`, opening the devices), Shuffle, Repeat and Autoplay (`toggle-shuffle` is at the top otherwise), the
playing song (`queue-current`, a tap turns back to Now Playing), then the parts.
Rows that can move show a grip; holding one lifts it.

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
| `pausedReason` | `.offline`, `.cellular` or `.storage` (downloads wait for Wi-Fi unless `settings.downloadOnCellular`; `.storage` when no room is left) |
| `freeBytes`, `DeviceStorage` | the watch's real free space; `Downloads` shows a bar of the whole storage, Squirmy's share and what is free, and warns below 1 GB |

Actions:
- `await app.download(kind, id, title:)` and `app.removeDownload(kind, id)`. Before it starts, the songs not already saved are
  estimated from their length and the download quality (`estimatedDownloadBytes`); if they would not fit in the free space (less a
  16 MB reserve), nothing starts, and a toast says how much is needed and offers "Free up space" (opens Downloads).
- `app.downloads.removeAll()`, `retryFailed()`, `await sync(force:)`.

Playlists, mixes and Liked Songs stay in sync by themselves: on launch, on the foreground, and when the server says
they changed. A downloaded song plays from its file, offline or not. Removing a download also deletes the covers
kept for it that no other download shows.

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

The extension (`Widgets/`, views in `Shared/NowPlayingWidgetViews.swift`) has these widgets and a control:

| Kind | Families | Shows |
|---|---|---|
| `SquirmyNowPlaying` | rectangular, circular, corner, inline | the cover, song and artist, a progress bar or ring that runs by itself, the device it plays on, and a play/pause button (rectangular); the Smart Stack offers it by itself (its provider's `relevance()`) when headphones connect, during a workout, and until the song ends (15 minutes when paused), once something has played |
| `SquirmyLauncher` | circular, corner | the worm, opening the app |
| `SquirmyPlayPause` | control (Control Center, the Action button) | a `ControlWidgetToggle` that plays or pauses through `PlayPauseControlIntent` |

- It is the only widget that declares relevance: a second one (a `RelevanceConfiguration` of the same view, say)
  makes the Smart Stack show Squirmy twice.
- `NowPlayingPublisher` invalidates its relevance and reloads the control as the song or play state changes.
  Settings › Widget gallery (DEBUG) draws the suggestion and a mock of the control, every row within a 40 mm screen
  (`BrowsePagesUITests/testWidgetGalleryFitsTheScreen`).

- The play/pause button is `Button(intent: PlayPauseIntent(play:))` (`Shared/PlayPauseIntent.swift`, in both
  targets). The system runs it in the app's process, where `AppModel.serveIntents()` sets its handler.
- A timeline playing has a second entry at the song's end, so the bar does not sit full when nothing reloads it.
- WidgetKit refuses images larger than the family's size in pixels (about 122 px for circular complications; the
  log says `imageTooLarge` and the widget draws a placeholder). Covers are downsampled to 100 px with ImageIO.
- Each view marks its accent parts with `widgetAccentable` and the cover with `widgetAccentedRenderingMode`, so
  tinted faces draw it desaturated.

### Siri and Shortcuts

`App/Intents` mirrors the iPhone app's intents and phrases ("Play my liked songs on Squirmy", "Resume Squirmy",
"Play <album, playlist, artist or song> on Squirmy", "Shuffle my library in Squirmy",
"Pause Squirmy", "Next song in Squirmy") and adds "Heart this song in Squirmy". `MusicEntity` names albums,
artists, playlists, mixes, songs and Liked Songs (ids such as `album:<id>`); its query searches the server and
suggests what was played lately. Each intent plays where the session plays.

The system performs an intent in the app's process, launching it without a window if needed: `IntentHost.app` is
the model (AppIntents' `@Dependency` is not set up when an intent runs that way). An intent waits for the saved
account (`readyForIntent`), for the server's word on what plays before Pause or Resume decides anything
(`confirmedForIntent`), and before returning for the server to take its commands (`settleIntent`).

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
| watch → phone | `{t:"signIn.approve", userCode, accountKey}` | `{ok}` or `{ok:false, error:"account_changed"}` if the account changed |
| watch → phone | `{t:"phone.wake"}` | `{ok, deviceId, name}` once the phone's session is connected |
| watch → phone (context) | `{t:"watch.status", signedIn, accountKey, serverUrl, username, deviceId, deviceName, downloads:[{kind,id,title,done,total,bytes,state}], storageBytes}` | |
| phone → watch (context) | `{t:"phone.context", signedIn, accountKey, serverUrl, userId, username, deviceId, deviceName}` | a watch signed in through the phone signs out with it |
| phone → watch (user info, and a message while the watch app is open) | `{t:"download.add", accountKey, kind, id, title, sentAt, deliveryId}`, `{t:"download.remove", accountKey, kind, id, title, sentAt, deliveryId}`, `{t:"signOut", accountKey, sentAt, deliveryId}` | ignored for another account |
| watch → phone (user info, and a message when reachable) | `{t:"watch.delivery", deliveryId, result}` (`accepted`, `held` or `ignored`) | |

The watch sends the account from `signIn.server` with the code. The phone checks it before lookup and again
before approval. Older watches omit the key, so the phone checks that its account stays the same during lookup.
The watch also checks the session returned by polling, since older phones ignore the key.

The two copies of a command carry the same `sentAt` (seconds since 1970). `PhoneInbox` carries out each one once
and drops one older than what it already took for the same item, so a queued download cannot undo a later removal. The iPhone outbox keeps the same `deliveryId` and `sentAt` when it retries.
Downloads that arrive while the watch is signed out wait for their account to sign in; those for another account
than the one signed in are ignored. A download whose song list cannot be read yet (offline, or the app launched
just to receive it) is kept and read later (`DownloadService.request`). `phone.context` also names the watch app's
installation (`watchInstallation`, which the watch ignores), so a reinstalled watch app is sent a context again.
