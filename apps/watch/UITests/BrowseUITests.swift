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
    XCTAssertTrue(waitUntil { title.label != "Not Playing" && title.label != "Loading…" })
    pause(app)
  }

  /// A search typed into the field shows Top Results and each kind; See All lists every song; a song plays from there.
  @MainActor func testSearchesAndPlaysASong() throws {
    let query = environment["SQUIRMY_SEARCH"] ?? "Pale"
    let app = try signedIn(route: "search")
    // Typed, as a person does: `.searchable` on watchOS is a text field labelled with its
    // prompt, and opens the system's text input with a Search button.
    let field = app.textFields["Search"]
    XCTAssertTrue(field.waitForExistence(timeout: 30), "no search field")
    field.tap()
    app.typeText(query)
    let submit = app.buttons.matching(NSPredicate(format: "label IN {'Search', 'Done'}")).firstMatch
    XCTAssertTrue(submit.waitForExistence(timeout: 5), "no Search button on the keyboard")
    submit.tap()
    XCTAssertTrue(app.buttons["topResult-0"].waitForExistence(timeout: 30), "no Top Results")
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
    XCTAssertTrue(waitUntil { title.label != "Not Playing" && title.label != "Loading…" })
    pause(app)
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
    XCTAssertTrue(waitUntil { title.label != "Not Playing" && title.label != "Loading…" })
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
      "home", "radio", "library", "playlists", "artists", "albums", "songs", "search/\(environment["SQUIRMY_SEARCH"] ?? "Pale")",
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
  @MainActor private func find(_ app: XCUIApplication, _ element: XCUIElement, turns: Int = 30) -> Bool {
    for _ in 0..<turns {
      if element.exists && element.isHittable { return true }
      XCUIDevice.shared.rotateDigitalCrown(delta: 0.25)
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
  @MainActor private func signedIn(route: String, page: Int? = nil, text: String? = nil) throws -> XCUIApplication {
    guard let server = environment["SQUIRMY_SERVER"], let username = environment["SQUIRMY_USERNAME"], let password = environment["SQUIRMY_PASSWORD"] else {
      throw XCTSkip("Set TEST_RUNNER_SQUIRMY_SERVER, _USERNAME and _PASSWORD to run against a server.")
    }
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
