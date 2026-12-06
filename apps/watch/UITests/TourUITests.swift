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
      for page in 2...4 {
        XCUIDevice.shared.rotateDigitalCrown(delta: 0.45)
        pause(1)
        shot("menu-\(page)")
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

  @MainActor private func launch(_ route: String, intent: String? = nil) -> XCUIApplication {
    let app = XCUIApplication()
    app.launchEnvironment = [
      "SQUIRMY_SERVER": environment["SQUIRMY_SERVER"] ?? "", "SQUIRMY_USERNAME": environment["SQUIRMY_USERNAME"] ?? "",
      "SQUIRMY_PASSWORD": environment["SQUIRMY_PASSWORD"] ?? "", "SQUIRMY_ROUTE": route,
    ]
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
    let item = app.buttons["menu-\(id)"].firstMatch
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
