import XCTest

/**
 * Walks every screen and state the UI foundation draws and saves a screenshot of each, for
 * reviewing the design on each watch size. It runs only when asked, against a test server with
 * something in the session:
 *
 * ```sh
 * TEST_RUNNER_SQUIRMY_SHOTS=<folder> TEST_RUNNER_SQUIRMY_SHOTS_PREFIX=46mm \
 * TEST_RUNNER_SQUIRMY_SERVER=… TEST_RUNNER_SQUIRMY_USERNAME=… TEST_RUNNER_SQUIRMY_PASSWORD=… \
 * xcodebuild test -only-testing:SquirmyWatchUITests/TourUITests …
 * ```
 *
 * `TEST_RUNNER_SQUIRMY_SHOTS_TEXT=<UIContentSizeCategory>` draws it at another text size,
 * `TEST_RUNNER_SQUIRMY_SHOTS_ONLY=<a,b>` takes only the named parts, and
 * `TEST_RUNNER_SQUIRMY_SHOTS_ALBUM=<title>` picks the album page and song menu (default "Pale Fruit").
 */
final class TourUITests: XCTestCase {
  private let environment = ProcessInfo.processInfo.environment
  private var folder: URL!
  private var prefix = ""

  override func setUpWithError() throws {
    continueAfterFailure = true
    guard let shots = environment["SQUIRMY_SHOTS"] else { throw XCTSkip("Set TEST_RUNNER_SQUIRMY_SHOTS to a folder.") }
    guard environment["SQUIRMY_SERVER"] != nil else { throw XCTSkip("Set TEST_RUNNER_SQUIRMY_SERVER and the account.") }
    folder = URL(fileURLWithPath: shots)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    prefix = environment["SQUIRMY_SHOTS_PREFIX"].map { "\($0)-" } ?? ""
  }

  @MainActor func testTour() {
    if wants("root") {
      let app = launch("")
      _ = app.buttons["root-home"].waitForExistence(timeout: 30)
      pause(1.5)
      shot("root")
      app.swipeUp()
      app.swipeUp()
      shot("root-foot")
    }
    if wants("player") {
      let app = launch("now-playing")
      ensurePlaying(app)
      pause(2)
      shot("player")
      pause(10)
      shot("player-idle")
      app.tap()
      pause(1)
      // The simulator delivers a crown turn late, so this one shows the volume only sometimes.
      XCUIDevice.shared.rotateDigitalCrown(delta: -0.3)
      pause(0.5)
      shot("player-volume")
      XCUIDevice.shared.rotateDigitalCrown(delta: 0.3)
    }
    if wants("menu") {
      let app = launch("now-playing")
      ensurePlaying(app)
      openMenu(app)
      shot("menu")
      for page in 2...3 {
        XCUIDevice.shared.rotateDigitalCrown(delta: 0.45)
        pause(1)
        shot("menu-\(page)")
      }
      // The rare entries, a More away.
      if app.openMenuMore() {
        pause(1.5)
        shot("menu-more")
        XCUIDevice.shared.rotateDigitalCrown(delta: 0.45)
        pause(1)
        shot("menu-more-2")
      }
    }
    if wants("steps") {
      for (item, name) in [("playlist", "menu-playlist"), ("sleep", "menu-sleep"), ("share", "menu-share")] {
        let app = launch("now-playing")
        openMenu(app)
        if tapMenuItem(app, item) {
          pause(0.5)
          shot("\(name)-0")
          pause(2)
          shot(name)
        }
      }
    }
    if wants("pages") {
      for (item, name) in [("output", "page-devices"), ("queue", "page-queue"), ("lyrics", "page-lyrics")] {
        let app = launch("now-playing")
        openMenu(app)
        if tapMenuItem(app, item) {
          pause(2.5)
          shot(name)
        }
      }
    }
    if wants("toast") {
      let app = launch("now-playing")
      openMenu(app)
      if tapMenuItem(app, "heart") {
        _ = app.descendants(matching: .any)["toast"].firstMatch.waitForExistence(timeout: 3)
        pause(0.3)
        shot("toast")
        // Back as it was.
        openMenu(app)
        _ = tapMenuItem(app, "heart")
        pause(1)
      }
    }
    if wants("screens") {
      for route in ["home", "radio", "library", "search", "downloads", "settings", "liked", "playlists", "artists", "albums", "songs"] {
        _ = launch(route)
        pause(4)
        shot("screen-\(route)")
      }
    }
    if wants("browse"), let server = TestServer.configured {
      // The browsing screens: the Library's tiles, Search before and after a query, Liked Songs'
      // actions, an artist's latest release, and Downloads with its storage (and with little room left).
      let library = launch("library")
      _ = library.buttons["library-liked"].waitForExistence(timeout: 30)
      pause(2)
      shot("lib-0")
      for step in 1...3 {
        XCUIDevice.shared.rotateDigitalCrown(delta: 0.4)
        pause(1.2)
        shot("lib-\(step)")
      }
      _ = launch("search")
      pause(4)
      shot("search-idle")
      let results = launch("search/\(environment["SQUIRMY_SEARCH"] ?? "Pale")")
      _ = results.buttons["topResult-0"].waitForExistence(timeout: 30)
      pause(1.5)
      shot("search-results")
      // A result opened is remembered: Search's first screen lists it.
      results.buttons["topResult-0"].tap()
      pause(2)
      let scrolled = launch("search/\(environment["SQUIRMY_SEARCH"] ?? "Pale")")
      _ = scrolled.buttons["topResult-0"].waitForExistence(timeout: 30)
      pause(1.5)
      XCUIDevice.shared.rotateDigitalCrown(delta: 0.4)
      pause(1.2)
      shot("search-results-1")
      _ = launch("search")
      pause(4)
      shot("search-recent")
      _ = launch("liked", extra: ["SQUIRMY_DETAIL_PAGE": "1"])
      pause(4)
      shot("liked-page")
      for name in ["Glass Orchard", "Neon Harbor"] {
        if let artist = try? server.artistId(named: name) {
          _ = launch("artist/\(artist)", extra: ["SQUIRMY_DETAIL_PAGE": "1"])
          pause(4)
          shot("artist-\(name.prefix(4).lowercased())")
          XCUIDevice.shared.rotateDigitalCrown(delta: 0.4)
          pause(1.2)
          shot("artist-\(name.prefix(4).lowercased())-1")
        }
      }
      _ = launch("downloads")
      pause(4)
      shot("downloads")
      _ = launch("downloads", extra: ["SQUIRMY_FREE_BYTES": "300000000"])
      pause(4)
      shot("downloads-low")
      _ = launch("settings")
      pause(3)
      shot("settings")
    }
    if wants("dl"), let server = TestServer.configured, let album = try? server.albumId(titled: environment["SQUIRMY_SHOTS_ALBUM"] ?? "Afterglow Drive") {
      // Downloading from an album's "…": too big for the free space (a toast offers to free some up),
      // then as it fits: the header shows the progress, no toast over the title; then Downloads, and Downloads low on room.
      var app = launch("album/\(album)", extra: ["SQUIRMY_FREE_BYTES": "1000000"])
      if app.buttons["pageMore"].waitForExistence(timeout: 30) {
        app.buttons["pageMore"].tap()
        if tapMenuItem(app, "download") {
          pause(1)
          shot("dl-noroom")
          pause(1)
        }
      }
      app = launch("album/\(album)")
      if app.buttons["pageMore"].waitForExistence(timeout: 30) {
        app.buttons["pageMore"].tap()
        if tapMenuItem(app, "download") {
          pause(0.4)
          shot("dl-start")
          pause(1.2)
          shot("dl-header")
          pause(8)
          shot("dl-done")
        }
      }
      _ = launch("downloads")
      pause(5)
      shot("downloads-full")
      _ = launch("downloads", extra: ["SQUIRMY_FREE_BYTES": "300000000"])
      pause(5)
      shot("downloads-lowroom")
    }
    if wants("widgets") {
      _ = launch("settings")
      let list = XCUIApplication()
      let row = list.buttons["setting-widgetGallery"]
      for _ in 0..<12 where !(row.exists && row.isHittable) {
        XCUIDevice.shared.rotateDigitalCrown(delta: 0.5)
        pause(1)
      }
      if row.exists {
        row.tap()
        pause(2)
        shot("widgets-0")
        for step in 1...16 {
          XCUIDevice.shared.rotateDigitalCrown(delta: 0.5)
          pause(1.2)
          shot("widgets-\(step)")
        }
      }
    }
    if wants("shortcuts") {
      // The watch's Shortcuts app, scrolled through: Squirmy's phrases are App Shortcuts, which it lists.
      let shortcuts = XCUIApplication(bundleIdentifier: "com.apple.shortcuts.watch")
      shortcuts.launch()
      pause(4)
      shot("shortcuts-0")
      for step in 1...5 {
        XCUIDevice.shared.rotateDigitalCrown(delta: 0.5)
        pause(1)
        shot("shortcuts-\(step)")
      }
      // Every shortcut, with what the apps offer.
      let all = shortcuts.buttons["See All"].firstMatch
      if all.waitForExistence(timeout: 5) || shortcuts.staticTexts["See All"].waitForExistence(timeout: 2) {
        (all.exists ? all : shortcuts.staticTexts["See All"]).tap()
        pause(2)
        shot("shortcuts-all-0")
        for step in 1...16 {
          XCUIDevice.shared.rotateDigitalCrown(delta: 0.5)
          pause(1)
          shot("shortcuts-all-\(step)")
        }
      }
    }
    if wants("long"), let server = TestServer.configured,
       let song = try? server.songId(titled: environment["SQUIRMY_SHOTS_LONG_SONG"] ?? "The Train Timetable We Kept on the Refrigerator for Eleven Consecutive Years"),
       let album = try? server.albumId(titled: environment["SQUIRMY_SHOTS_LONG_ALBUM"] ?? "An Exhaustively Detailed Map of Every Place We Ever Meant to Visit Together"),
       let japanese = try? server.albumId(titled: environment["SQUIRMY_SHOTS_CJK_ALBUM"] ?? "夜明けの庭") {
      // The demo's longest names, and one in Japanese: Now Playing, its menu, Up next and the album pages.
      let app = launch("now-playing", intent: "play:song:\(song)")
      ensurePlaying(app)
      pause(2)
      shot("long-player")
      pause(2.5)
      shot("long-player-scrolled")
      openMenu(app)
      shot("long-menu")
      let player = launch("queue")
      _ = player.buttons["queue-current"].waitForExistence(timeout: 20)
      pause(1.5)
      shot("long-queue")
      _ = launch("album/\(album)")
      pause(4)
      shot("long-album")
      _ = launch("album/\(japanese)")
      pause(4)
      shot("cjk-album")
    }
    if wants("album"), let album = try? TestServer.configured?.albumId(titled: environment["SQUIRMY_SHOTS_ALBUM"] ?? "Pale Fruit") {
      let app = launch("album/\(album)")
      pause(4)
      shot("album")
      let row = app.buttons["track-0"].firstMatch
      if row.waitForExistence(timeout: 10) {
        XCUIDevice.shared.rotateDigitalCrown(delta: 0.2)
        pause(0.8)
        row.press(forDuration: 0.8)
        pause(1.5)
        shot("menu-track")
      }
    }
  }

  // MARK: Helpers

  private func wants(_ part: String) -> Bool {
    guard let only = environment["SQUIRMY_SHOTS_ONLY"], !only.isEmpty else { return true }
    return only.split(separator: ",").contains { $0 == part }
  }

  @MainActor private func launch(_ route: String, intent: String? = nil, extra: [String: String] = [:]) -> XCUIApplication {
    let app = XCUIApplication()
    app.launchEnvironment = [
      "SQUIRMY_SERVER": environment["SQUIRMY_SERVER"] ?? "", "SQUIRMY_USERNAME": environment["SQUIRMY_USERNAME"] ?? "",
      "SQUIRMY_PASSWORD": environment["SQUIRMY_PASSWORD"] ?? "", "SQUIRMY_ROUTE": route,
    ]
    app.launchEnvironment.merge(extra) { $1 }
    if let intent { app.launchEnvironment["SQUIRMY_INTENT"] = intent }
    if let text = environment["SQUIRMY_SHOTS_TEXT"] {
      app.launchArguments = ["-UIPreferredContentSizeCategoryName", text]
    }
    app.launch()
    return app
  }

  /// Plays here when the session is paused, so the player shows its playing layout.
  @MainActor private func ensurePlaying(_ app: XCUIApplication) {
    let play = app.buttons["playPause"]
    guard play.waitForExistence(timeout: 30) else { return }
    pause(1.5)
    if play.label == "Play" { play.tap() }
    pause(1)
  }

  @MainActor private func openMenu(_ app: XCUIApplication) {
    let more = app.buttons["nowPlayingMore"].firstMatch
    // At rest the player hides its controls (and the "…") until a tap wakes it: on the cover's
    // lower half, as the middle of the screen can be the device chip and the system keeps the top
    // (the clock's band) to itself.
    if !more.waitForExistence(timeout: 4) {
      app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.33)).tap()
      pause(0.8)
    }
    guard more.waitForExistence(timeout: 30) else { return }
    if !more.isHittable { app.tap(); pause(0.6) }
    more.tap()
    // At rest the first tap only wakes the player.
    if !app.buttons["menu-output"].waitForExistence(timeout: 5) {
      if !more.isHittable { app.tap(); pause(0.6) }
      more.tap()
    }
    _ = app.buttons["menu-output"].waitForExistence(timeout: 10)
    pause(1)
  }

  /// Scrolls the menu with the crown until the item sits clear of the toolbar and the screen's foot, then taps it.
  @MainActor private func tapMenuItem(_ app: XCUIApplication, _ id: String) -> Bool {
    let item = app.rareMenuItem(id).firstMatch
    guard item.waitForExistence(timeout: 5) else { return false }
    let middle = app.frame.midY
    var turn = 0.0
    for _ in 0..<12 {
      // The simulator turns the crown late, so a turn can carry the item off the screen (and out
      // of the accessibility tree): turn back half as far.
      guard item.exists else {
        turn = -turn / 2
        XCUIDevice.shared.rotateDigitalCrown(delta: turn)
        pause(1)
        continue
      }
      let y = item.frame.midY
      if abs(y - middle) < app.frame.height * 0.2 { break }
      turn = y > middle ? 0.15 : -0.15
      XCUIDevice.shared.rotateDigitalCrown(delta: turn)
      pause(1)
    }
    guard item.exists else { return false }
    shot("tap-\(id)")
    item.tap()
    return true
  }

  @MainActor private func shot(_ name: String) {
    let data = XCUIScreen.main.screenshot().pngRepresentation
    try? data.write(to: folder.appendingPathComponent("\(prefix)\(name).png"))
  }

  private func pause(_ seconds: TimeInterval) {
    RunLoop.current.run(until: Date().addingTimeInterval(seconds))
  }
}
