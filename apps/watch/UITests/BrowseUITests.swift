import XCTest

/**
 * The browsing flows: an album from the Library, played; a search, its See All and a song from
 * it; a download from an album's page, listed in Downloads and removed; and the downloads
 * played with the server gone. They need a test server with the demo library, as the smoke
 * tests do:
 *
 * ```sh
 * TEST_RUNNER_SQUIRMY_SERVER=… TEST_RUNNER_SQUIRMY_USERNAME=… TEST_RUNNER_SQUIRMY_PASSWORD=… \
 * xcodebuild test -only-testing:SquirmyWatchUITests/BrowseUITests …
 * ```
 *
 * `TEST_RUNNER_SQUIRMY_SEARCH=<text>` is what to search for (default "Pale", which finds an
 * album, its artist and its songs in the demo library). `TEST_RUNNER_SQUIRMY_DOWNLOAD_ALBUM=<title>`
 * is the album to download (default the demo library's "Afterglow Drive"). For
 * `testPlaysDownloadsOffline`, run `testDownloadsAnAlbumFromItsPage` first, stop the server and
 * set `TEST_RUNNER_SQUIRMY_OFFLINE=1`.
 */
final class BrowseUITests: XCTestCase {
  private let environment = ProcessInfo.processInfo.environment

  override func setUp() {
    continueAfterFailure = false
  }

  /// The album to download, found by its title: ids change with every seeded server.
  private func downloadAlbum() throws -> String {
    try XCTUnwrap(TestServer.configured, "no server").albumId(titled: environment["SQUIRMY_DOWNLOAD_ALBUM"] ?? "Afterglow Drive")
  }

  /// Library → Albums → an album → Play: its first song plays here.
  @MainActor func testOpensAnAlbumFromTheLibraryAndPlays() throws {
    let app = try signedIn(route: "library")
    XCTAssertTrue(app.buttons["library-liked"].waitForExistence(timeout: 30))
    // The list draws its rows as they scroll into view.
    let albums = app.buttons["library-albums"]
    XCTAssertTrue(find(app, albums), "no Albums row")
    albums.tap()
    let album = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", environment["SQUIRMY_ALBUM"] ?? "Afterglow Drive")).firstMatch
    XCTAssertTrue(album.waitForExistence(timeout: 30) || find(app, album))
    album.tap()
    let play = app.buttons["playAlbum"]
    XCTAssertTrue(play.waitForExistence(timeout: 30))
    // The page's "…" is there too.
    XCTAssertTrue(app.buttons["pageMore"].exists)
    play.tap()
    let title = app.staticTexts["nowPlayingTitle"]
    XCTAssertTrue(title.waitForExistence(timeout: 30))
    XCTAssertTrue(waitUntil { title.label != "Not playing" && title.label != "Loading…" })
    pause(app)
  }

  /// A search typed into the field shows Top results and each kind; See all lists every song; a song plays from there.
  @MainActor func testSearchesAndPlaysASong() throws {
    let query = environment["SQUIRMY_SEARCH"] ?? "Pale"
    let app = try signedIn(route: "search")
    // Typed, as a person does: `.searchable` on watchOS is a text field labelled with its
    // prompt, and opens the system's text input with a Search button.
    let field = app.textFields["Search"]
    XCTAssertTrue(field.waitForExistence(timeout: 30), "no search field")
    // The system's text input sometimes drops the first keys or the submit: try again, as a person would.
    let results = app.buttons["topResult-0"]
    for _ in 0..<3 where !results.exists {
      if field.exists && field.isHittable { field.tap() }
      // Type once the system's text input is up: before, nothing has the keyboard's focus.
      let submit = app.buttons.matching(NSPredicate(format: "label IN {'Search', 'Done'}")).firstMatch
      if !submit.waitForExistence(timeout: 8) && field.exists { field.tap() }
      guard submit.waitForExistence(timeout: 8) else { continue }
      app.typeText(query)
      submit.tap()
      _ = results.waitForExistence(timeout: 20)
    }
    XCTAssertTrue(results.waitForExistence(timeout: 10), "no Top Results")
    let song = app.buttons["songs-0"]
    XCTAssertTrue(find(app, song), "no songs")
    let seeAll = app.buttons["seeAll-songs"]
    if find(app, seeAll, turns: 3) {
      seeAll.tap()
      XCTAssertTrue(app.buttons["playAll"].waitForExistence(timeout: 30))
      XCTAssertTrue(app.buttons["songs-0"].waitForExistence(timeout: 10))
      app.buttons["songs-0"].tap()
    } else {
      song.tap()
    }
    let title = app.staticTexts["nowPlayingTitle"]
    XCTAssertTrue(title.waitForExistence(timeout: 30))
    XCTAssertTrue(waitUntil { title.label != "Not playing" && title.label != "Loading…" })
    pause(app)
  }

  /// After a search, Library narrows it to the user's library and All widens it again.
  @MainActor func testSearchScope() throws {
    let query = environment["SQUIRMY_SEARCH"] ?? "Pale"
    let app = try signedIn(route: "search/\(query)")
    let all = app.buttons["scope-all"]
    let library = app.buttons["scope-library"]
    XCTAssertTrue(library.waitForExistence(timeout: 30), "no scope after the search")
    XCTAssertTrue(app.buttons["topResult-0"].waitForExistence(timeout: 30), "no Top Results")
    library.tap()
    XCTAssertTrue(waitUntil(10) { library.isSelected && !all.isSelected }, "Library was not chosen")
    XCTAssertTrue(app.buttons["topResult-0"].waitForExistence(timeout: 30), "nothing found in the library")
    all.tap()
    XCTAssertTrue(waitUntil(10) { all.isSelected }, "All was not chosen")
  }

  /// An album's "…" offers Similar songs, a mix of songs like it; its page lists them too.
  @MainActor func testOpensSimilarSongs() throws {
    let id = try downloadAlbum()
    let app = try signedIn(route: "album/\(id)")
    let more = app.buttons["pageMore"]
    XCTAssertTrue(more.waitForExistence(timeout: 30))
    more.tap()
    // Similar songs is a rare entry: under More when the album's menu is long.
    let similar = app.rareMenuItem("similar")
    XCTAssertTrue(find(app, similar, turns: 12), "no Similar songs in the album's menu")
    similar.tap()
    let title = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Similar to'")).firstMatch
    XCTAssertTrue(title.waitForExistence(timeout: 30), "the mix did not open")
    XCTAssertTrue(app.buttons["playAlbum"].waitForExistence(timeout: 10))

    // Under the album's songs, last: the first of them, then See All, which opens the mix.
    let page = try signedIn(route: "album/\(id)", page: 1)
    XCTAssertTrue(page.buttons["track-0"].waitForExistence(timeout: 30))
    let seeAll = page.buttons["seeAll-similar"]
    XCTAssertTrue(find(page, seeAll, turns: 16, delta: 0.7), "no Similar Songs under the album")
    XCTAssertTrue(page.buttons["similar-2"].exists, "See All without the songs above it")
    seeAll.tap()
    // The hook opens the mix on its songs too: the crown turns back up to its cover page.
    XCTAssertTrue(waitUntil(30) { !seeAll.exists || !seeAll.isHittable }, "See All did not open the mix")
    let mixTitle = page.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Similar to'")).firstMatch
    for _ in 0..<8 where !mixTitle.exists {
      XCUIDevice.shared.rotateDigitalCrown(delta: -1)
      RunLoop.current.run(until: Date().addingTimeInterval(1))
    }
    XCTAssertTrue(mixTitle.waitForExistence(timeout: 10), "the mix's page is not Similar to …")
  }

  /// An artist's page offers Similar songs beside Shuffle and the heart: the server's mix of songs like theirs.
  @MainActor func testOpensAnArtistsSimilarSongs() throws {
    let server = try XCTUnwrap(TestServer.configured, "no server")
    let artist = try server.artistId(named: environment["SQUIRMY_SHOTS_ARTIST"] ?? "Neon Harbor")
    let app = try signedIn(route: "artist/\(artist)", page: 1)
    let similar = app.buttons["similar"]
    XCTAssertTrue(find(app, similar, turns: 12), "no Similar songs on the artist's page")
    similar.tap()
    XCTAssertTrue(waitUntil(30) { !similar.exists || !similar.isHittable }, "Similar songs did not open the mix")
    // The hook opens the mix on its songs too: the crown turns back up to its cover page.
    let title = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Similar to'")).firstMatch
    for _ in 0..<8 where !title.exists {
      XCUIDevice.shared.rotateDigitalCrown(delta: -1)
      RunLoop.current.run(until: Date().addingTimeInterval(1))
    }
    XCTAssertTrue(title.waitForExistence(timeout: 10), "the artist's mix is not Similar to …")
    XCTAssertTrue(app.buttons["playAlbum"].waitForExistence(timeout: 10), "the mix has nothing to play")
  }

  /// At accessibility text sizes a long title is never cut: a list's goes into the list, and an
  /// album's page stacks the whole name under the cover.
  @MainActor func testKeepsTitlesWholeAtAccessibilitySizes() throws {
    let server = try XCTUnwrap(TestServer.configured, "no server")
    let artist = try server.artistId(named: environment["SQUIRMY_SHOTS_ARTIST"] ?? "Neon Harbor")
    let list = try signedIn(route: "artist/\(artist)/similar", text: "UICTContentSizeCategoryAccessibilityL")
    let heading = list.staticTexts["contentTitle"]
    XCTAssertTrue(heading.waitForExistence(timeout: 30), "no title in the list")
    XCTAssertEqual(heading.label, "Similar artists")
    XCTAssertLessThanOrEqual(heading.frame.maxX, list.frame.maxX + 1)

    let album = try signedIn(route: "album/\(try downloadAlbum())", text: "UICTContentSizeCategoryAccessibilityL")
    let play = album.buttons["playAlbum"]
    XCTAssertTrue(play.waitForExistence(timeout: 30))
    let name = album.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", environment["SQUIRMY_DOWNLOAD_ALBUM"] ?? "Afterglow Drive")).firstMatch
    XCTAssertTrue(name.waitForExistence(timeout: 10), "the title is not on the page")
    XCTAssertTrue(find(album, play, turns: 8), "Play is out of reach")
  }

  /**
   * What an account can't play is gray and says why, in the iPhone's words: for an account with
   * explicit content off, the explicit song ("Explicit content is off"); with the artist blocked,
   * every song ("Artist blocked"). A gray song tapped tells why and plays nothing, not the next
   * song in its place. Runs as a new account it makes and deletes, with the demo's "Technicolor
   * Heart" by VELA (`TEST_RUNNER_SQUIRMY_EXPLICIT_ALBUM`, `_EXPLICIT_SONG`, `_EXPLICIT_ARTIST`).
   */
  @MainActor func testGraysWhatThisAccountCannotPlay() throws {
    let server = try XCTUnwrap(TestServer.configured, "no server")
    let admin = try server.token()
    let username = "gray\(Int.random(in: 10000...99999))"
    let password = "squirmy-\(username)-test"
    let user = try server.send("/admin/users", ["username": username, "password": password, "explicitRestricted": true], token: admin)
    let userId = try XCTUnwrap(user["id"] as? String, "no account made: \(user)")
    addTeardownBlock { _ = try? server.send("/admin/users/\(userId)", nil, method: "DELETE", token: admin) }
    let album = try server.albumId(titled: environment["SQUIRMY_EXPLICIT_ALBUM"] ?? "Technicolor Heart", token: admin)
    let explicitSong = environment["SQUIRMY_EXPLICIT_SONG"] ?? "Glitter Tax"

    let app = try signedIn(route: "album/\(album)", page: 1, as: (username, password))
    XCTAssertTrue(app.buttons["track-0"].waitForExistence(timeout: 30), "no songs")
    let explicit = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", explicitSong + ",")).firstMatch
    XCTAssertTrue(find(app, explicit, turns: 12), "no \(explicitSong)")
    // Up into full view: a slow, held drag stops where it ends.
    for _ in 0..<4 where explicit.frame.maxY > app.frame.height - 24 {
      let from = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.7))
      from.press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.45)), withVelocity: 250, thenHoldForDuration: 0.2)
      RunLoop.current.run(until: Date().addingTimeInterval(0.6))
    }
    XCTAssertTrue(explicit.label.hasSuffix("Explicit content is off"), explicit.label)
    let other = app.buttons["track-1"]
    XCTAssertTrue(other.exists && !other.label.contains("Explicit content is off"), "a clean song is gray: \(other.label)")
    shot("gray-explicit-off")
    explicit.tap()
    XCTAssertTrue(app.descendants(matching: .any)["toast"].firstMatch.waitForExistence(timeout: 5), "a gray song said nothing")
    shot("gray-explicit-tapped")
    XCTAssertFalse(app.buttons["playPause"].waitForExistence(timeout: 3), "tapping a gray song played something")
    app.terminate()

    let account = server.signedIn(as: username, password)
    let artist = try server.artistId(named: environment["SQUIRMY_EXPLICIT_ARTIST"] ?? "VELA", token: admin)
    try account.send("/me/blocked-artists/\(artist)", nil, method: "PUT", token: account.token())
    let blocked = try signedIn(route: "album/\(album)", page: 1, as: (username, password))
    let first = blocked.buttons["track-1"]
    XCTAssertTrue(first.waitForExistence(timeout: 30) && find(blocked, first, turns: 12), "no songs")
    XCTAssertTrue(waitUntil(10) { first.label.hasSuffix("Artist blocked") }, first.label)
    shot("gray-artist-blocked")
  }

  /// A screenshot kept with the result, and saved to `TEST_RUNNER_SQUIRMY_SHOTS` when it is set.
  @MainActor private func shot(_ name: String) {
    let screen = XCUIScreen.main.screenshot()
    let attachment = XCTAttachment(screenshot: screen)
    attachment.name = name
    attachment.lifetime = .keepAlways
    add(attachment)
    if let folder = environment["SQUIRMY_SHOTS"] {
      let prefix = environment["SQUIRMY_SHOTS_PREFIX"].map { "\($0)-" } ?? ""
      try? screen.pngRepresentation.write(to: URL(fileURLWithPath: folder).appendingPathComponent("\(prefix)\(name).png"))
    }
  }

  /// Download from the album's songs page, see it finish, then find it in Downloads with its songs.
  @MainActor func testDownloadsAnAlbumFromItsPage() throws {
    let app = try signedIn(route: "album/\(try downloadAlbum())", page: 1)
    let download = app.buttons["download"]
    // Download is under the songs.
    XCTAssertTrue(app.buttons["track-0"].waitForExistence(timeout: 30))
    XCTAssertTrue(find(app, app.buttons.matching(NSPredicate(format: "identifier IN {'download', 'downloading', 'downloaded'}")).firstMatch), "no Download button")
    if download.exists { download.tap() }
    XCTAssertTrue(waitUntil(30) { app.buttons["downloading"].exists || app.buttons["downloaded"].exists })
    let state = app.staticTexts["downloadState"]
    _ = find(app, state)
    XCTAssertTrue(waitUntil(180) { state.exists && (state.value as? String ?? "").hasPrefix("done") }, "download stuck at \(state.exists ? state.value as? String ?? "" : "nothing")")
    // The downloads index is written a moment after a change (an album already on the watch is
    // done at once): let it land before the relaunch below.
    RunLoop.current.run(until: Date().addingTimeInterval(2))

    let downloads = try signedIn(route: "downloads")
    XCTAssertTrue(downloads.descendants(matching: .any)["storage"].firstMatch.waitForExistence(timeout: 15))
    // Below the storage and Play/Shuffle: off the screen of the small watches.
    let songs = downloads.buttons["downloadedSongs"]
    XCTAssertTrue(find(downloads, songs, turns: 10), "no All Songs")
    songs.tap()
    XCTAssertTrue(downloads.buttons["track-0"].waitForExistence(timeout: 10), "no downloaded songs listed")
  }

  /// A swipe on a download removes it; the album page offers Download again.
  @MainActor func testRemovesADownload() throws {
    let downloadAlbum = try self.downloadAlbum()
    let app = try signedIn(route: "album/\(downloadAlbum)", page: 1)
    let download = app.buttons["download"]
    XCTAssertTrue(app.buttons["track-0"].waitForExistence(timeout: 30))
    XCTAssertTrue(find(app, app.buttons.matching(NSPredicate(format: "identifier IN {'download', 'downloading', 'downloaded'}")).firstMatch), "no Download button")
    if download.exists { download.tap() }
    // The download is listed once its songs are read.
    XCTAssertTrue(waitUntil(30) { app.buttons["downloading"].exists || app.buttons["downloaded"].exists })
    // The index is written a moment after a change: let it land before the relaunch.
    RunLoop.current.run(until: Date().addingTimeInterval(2))

    let downloads = try signedIn(route: "downloads")
    XCTAssertTrue(downloads.descendants(matching: .any)["storage"].firstMatch.waitForExistence(timeout: 30))
    let row = downloads.buttons["download-album-\(downloadAlbum)"]
    XCTAssertTrue(find(downloads, row), "not listed in Downloads")
    row.swipeLeft()
    let remove = downloads.buttons["Remove"].firstMatch
    XCTAssertTrue(remove.waitForExistence(timeout: 5))
    remove.tap()
    XCTAssertTrue(waitUntil { !row.exists }, "still listed")
    // The index is written a moment after a change.
    RunLoop.current.run(until: Date().addingTimeInterval(2))

    let page = try signedIn(route: "album/\(downloadAlbum)", page: 1)
    XCTAssertTrue(page.buttons["track-0"].waitForExistence(timeout: 30))
    XCTAssertTrue(find(page, page.buttons["download"]), "the page still shows it downloaded")
  }

  /// With the server stopped: Downloads lists what is saved and its songs play from the watch.
  @MainActor func testPlaysDownloadsOffline() throws {
    guard environment["SQUIRMY_OFFLINE"] == "1" else { throw XCTSkip("Stop the server and set TEST_RUNNER_SQUIRMY_OFFLINE=1.") }
    let app = try signedIn(route: "downloads/songs")
    let first = app.buttons["track-0"]
    XCTAssertTrue(first.waitForExistence(timeout: 30))
    first.tap()
    let title = app.staticTexts["nowPlayingTitle"]
    XCTAssertTrue(title.waitForExistence(timeout: 30))
    XCTAssertTrue(waitUntil { title.label != "Not playing" && title.label != "Loading…" })
    pause(app)

    // Search offline finds the downloaded songs.
    let search = try signedIn(route: "search/\(environment["SQUIRMY_OFFLINE_SEARCH"] ?? "a")")
    XCTAssertTrue(search.staticTexts.matching(NSPredicate(format: "label ENDSWITH %@", "searching downloads")).firstMatch.waitForExistence(timeout: 30))
  }

  /// With `TEST_RUNNER_SQUIRMY_SHOTS=<folder>`: each browsing screen, scrolled a screen at a time,
  /// saved as `<prefix>-browse-<screen>-<n>.png` for design review. `TEST_RUNNER_SQUIRMY_SHOTS_PREFIX`
  /// names the watch size; `TEST_RUNNER_SQUIRMY_SHOTS_TEXT=<UIContentSizeCategory>` sets the text size;
  /// `TEST_RUNNER_SQUIRMY_SHOTS_ROUTES=<a,b>` replaces the list of screens, and
  /// `TEST_RUNNER_SQUIRMY_SHOTS_ARTIST=<name>` picks the artist page (default "Neon Harbor").
  @MainActor func testScreenshotTour() throws {
    guard let shots = environment["SQUIRMY_SHOTS"] else { throw XCTSkip("Set TEST_RUNNER_SQUIRMY_SHOTS to a folder.") }
    let folder = URL(fileURLWithPath: shots)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let prefix = environment["SQUIRMY_SHOTS_PREFIX"].map { "\($0)-" } ?? ""
    let server = try XCTUnwrap(TestServer.configured, "no server")
    let routes = try environment["SQUIRMY_SHOTS_ROUTES"].map { $0.split(separator: ",").map(String.init) } ?? [
      "home", "library", "playlists", "artists", "albums", "songs", "search/\(environment["SQUIRMY_SEARCH"] ?? "Pale")",
      "downloads", "liked", "album/\(downloadAlbum())", "artist/\(server.artistId(named: environment["SQUIRMY_SHOTS_ARTIST"] ?? "Neon Harbor"))",
    ]
    for route in routes {
      let detail = route.hasPrefix("album/") || route.hasPrefix("artist/") || route.hasPrefix("playlist/") || route == "liked"
      let app = try signedIn(route: route, page: detail ? 1 : nil, text: environment["SQUIRMY_SHOTS_TEXT"])
      RunLoop.current.run(until: Date().addingTimeInterval(5))
      let name = route.split(separator: "/").first.map(String.init) ?? route
      for step in 0..<(detail ? 6 : 4) {
        try XCUIScreen.main.screenshot().pngRepresentation.write(to: folder.appendingPathComponent("\(prefix)browse-\(name)-\(step).png"))
        XCUIDevice.shared.rotateDigitalCrown(delta: 0.8)
        RunLoop.current.run(until: Date().addingTimeInterval(1.2))
      }
      app.terminate()
    }
  }

  // MARK: Helpers

  /// Turns the crown a little at a time until `element` is on screen; false after `turns` turns without it.
  @MainActor private func find(_ app: XCUIApplication, _ element: XCUIElement, turns: Int = 30, delta: CGFloat = 0.25) -> Bool {
    for _ in 0..<turns {
      if element.exists && element.isHittable { return true }
      XCUIDevice.shared.rotateDigitalCrown(delta: delta)
      RunLoop.current.run(until: Date().addingTimeInterval(0.6))
    }
    return element.exists && element.isHittable
  }

  /// Pauses from Now Playing, waking it first if it is at rest.
  @MainActor private func pause(_ app: XCUIApplication) {
    let play = app.buttons["playPause"]
    if !play.waitForExistence(timeout: 2) { app.tap() }
    if play.waitForExistence(timeout: 5), play.label == "Pause" { play.tap() }
  }

  /// Launches signed in through the DEBUG hooks, on `route`; `page` 1 opens a detail page on its songs.
  @MainActor private func signedIn(route: String, page: Int? = nil, text: String? = nil, as other: (String, String)? = nil) throws -> XCUIApplication {
    guard let server = environment["SQUIRMY_SERVER"], var username = environment["SQUIRMY_USERNAME"], var password = environment["SQUIRMY_PASSWORD"] else {
      throw XCTSkip("Set TEST_RUNNER_SQUIRMY_SERVER, _USERNAME and _PASSWORD to run against a server.")
    }
    if let other { (username, password) = other }
    let app = XCUIApplication()
    app.launchEnvironment = ["SQUIRMY_SERVER": server, "SQUIRMY_USERNAME": username, "SQUIRMY_PASSWORD": password, "SQUIRMY_ROUTE": route]
    if let page { app.launchEnvironment["SQUIRMY_DETAIL_PAGE"] = String(page) }
    if let text { app.launchArguments = ["-UIPreferredContentSizeCategoryName", text] }
    app.launch()
    return app
  }

  private func waitUntil(_ seconds: TimeInterval = 15, _ condition: () -> Bool) -> Bool {
    let deadline = Date().addingTimeInterval(seconds)
    while !condition() {
      if Date() > deadline { return false }
      RunLoop.current.run(until: Date().addingTimeInterval(0.25))
    }
    return true
  }
}
