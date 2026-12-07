import XCTest

/**
 * Now Playing's layout on this watch and text size: the cover's share of the screen, the text
 * and toasts kept clear of it, resting and waking, the seek control, and the "…" menu's
 * one-line items. Needs a test server with the demo library, like `SmokeUITests`;
 * `TEST_RUNNER_SQUIRMY_SHOTS_TEXT=<UIContentSizeCategory>` runs it at another text size.
 */
final class NowPlayingLayoutUITests: XCTestCase {
  private let environment = ProcessInfo.processInfo.environment

  override func setUpWithError() throws {
    continueAfterFailure = false
    guard TestServer.configured != nil else { throw XCTSkip("Set TEST_RUNNER_SQUIRMY_SERVER, _USERNAME and _PASSWORD to run against a server.") }
  }

  /// Playing here: no device chip, a cover of at least 45 % of the width with the song's
  /// position on it, and the title and a toast clear of it.
  @MainActor func testCoverTextAndToastStayClear() throws {
    let app = try playing()
    let seek = app.descendants(matching: .any)["nowPlayingSeek"].firstMatch
    let title = app.staticTexts["nowPlayingTitle"]
    XCTAssertTrue(waitUntil { title.exists && title.label != "Loading…" && seek.exists })
    pause(1)
    XCTAssertGreaterThanOrEqual(seek.frame.width, app.frame.width * 0.45 - 1, "the cover is \(seek.frame.width) of \(app.frame.width)")
    XCTAssertFalse(seek.frame.intersects(title.frame), "the title runs over the cover")
    XCTAssertFalse(app.descendants(matching: .any)["playerStatus"].exists, "a device chip while the watch plays")
    let position = seek.value as? String ?? ""
    XCTAssertNotNil(position.range(of: #"^\d+:\d\d of \d+:\d\d$"#, options: .regularExpression), "seek value \(position)")

    // A toast takes the transport's place: clear of the cover and the text, on the screen.
    let saving = try toggleHeart(app)
    let toast = app.descendants(matching: .any)["toast"].firstMatch
    XCTAssertTrue(toast.waitForExistence(timeout: 5), "no toast")
    pause(0.6)
    XCTAssertFalse(toast.frame.intersects(seek.frame), "the toast covers the cover")
    XCTAssertFalse(toast.frame.intersects(title.frame), "the toast covers the title")
    let artist = app.staticTexts["nowPlayingArtist"]
    if artist.exists { XCTAssertFalse(toast.frame.intersects(artist.frame), "the toast covers the artist") }
    XCTAssertTrue(app.frame.insetBy(dx: -1, dy: -1).contains(toast.frame), "the toast runs off the screen")
    XCTAssertLessThanOrEqual(toast.frame.height, 52, "the toast wraps")
    toastGone(app)
    // Back as it was.
    XCTAssertEqual(try toggleHeart(app), !saving)
    toastGone(app)
  }

  /// At rest the controls leave and the cover grows; a tap anywhere, the clock's band
  /// included, wakes it.
  @MainActor func testRestsAndWakesFromATapAnywhere() throws {
    let app = try playing()
    let more = app.buttons["nowPlayingMore"].firstMatch
    let seek = app.descendants(matching: .any)["nowPlayingSeek"].firstMatch
    XCTAssertTrue(more.waitForExistence(timeout: 30) && seek.waitForExistence(timeout: 10))
    XCTAssertTrue(waitUntil(20) { !(more.exists && more.isHittable) }, "never rested")
    pause(1)
    XCTAssertFalse(app.buttons["playPause"].exists && app.buttons["playPause"].isHittable, "the transport stayed at rest")
    XCTAssertGreaterThanOrEqual(seek.frame.width, app.frame.width * 0.6, "the resting cover is \(seek.frame.width) of \(app.frame.width)")
    // Beside the clock, where the close button was.
    app.coordinate(withNormalizedOffset: CGVector(dx: 0.14, dy: 0.08)).tap()
    XCTAssertTrue(waitUntil(5) { more.exists && more.isHittable }, "a tap on the clock's band did not wake it")
    XCTAssertTrue(waitUntil(5) { app.buttons["playPause"].isHittable }, "the transport did not come back")
  }

  /// The menu's titles keep to one line at the default text size (a subtitle adds a second).
  @MainActor func testMenuItemsFitOneLine() throws {
    if let text = environment["SQUIRMY_SHOTS_TEXT"], text.contains("Accessibility") { throw XCTSkip("Titles wrap at accessibility sizes.") }
    let app = try playing()
    tapMore(app)
    XCTAssertTrue(app.buttons["menu-output"].waitForExistence(timeout: 10))
    var seen: [String: CGFloat] = [:]
    // The first screen, then the rare entries behind More.
    for screen in 0..<2 {
      if screen == 1 { XCTAssertTrue(app.openMenuMore(), "no More in the Now Playing menu") }
      for _ in 0..<(screen == 0 ? 8 : 4) {
        for item in app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'menu-'")).allElementsBoundByIndex where item.exists {
          let subtitled = !((item.value as? String) ?? "").isEmpty
          let height = item.frame.height
          seen[item.identifier] = height
          XCTAssertLessThanOrEqual(height, subtitled ? 64 : 52, "\(item.identifier) (\(item.label)) wraps: \(height) pt")
        }
        nudge(app)
      }
    }
    XCTAssertGreaterThanOrEqual(seen.count, 9, "only reached \(seen.keys.sorted())")
  }

  // MARK: Helpers

  /// Now Playing with Pale Fruit, an album in the demo library, playing on this watch.
  @MainActor private func playing() throws -> XCUIApplication {
    let server = try XCTUnwrap(TestServer.configured)
    let album = try server.albumId(titled: environment["SQUIRMY_LIBRARY_ALBUM"] ?? "Pale Fruit")
    let app = XCUIApplication()
    app.launchEnvironment = [
      "SQUIRMY_SERVER": environment["SQUIRMY_SERVER"]!, "SQUIRMY_USERNAME": environment["SQUIRMY_USERNAME"]!,
      "SQUIRMY_PASSWORD": environment["SQUIRMY_PASSWORD"]!, "SQUIRMY_ROUTE": "now-playing", "SQUIRMY_INTENT": "play:album:\(album)",
      // Toasts stay long enough to measure.
      "SQUIRMY_SLOW_TOASTS": "1",
    ]
    app.launchArguments = environment["SQUIRMY_SHOTS_TEXT"].map { ["-UIPreferredContentSizeCategoryName", $0] } ?? []
    app.launch()
    XCTAssertTrue(app.buttons["playPause"].waitForExistence(timeout: 30), "Now Playing never showed")
    XCTAssertTrue(waitUntil { app.buttons["playPause"].label == "Pause" }, "never played")
    return app
  }

  /// Saves the playing song to the library, or removes it; true when it saved.
  @MainActor private func toggleHeart(_ app: XCUIApplication) throws -> Bool {
    tapMore(app)
    let heart = app.buttons["menu-heart"].firstMatch
    XCTAssertTrue(heart.waitForExistence(timeout: 10), "no heart on the menu")
    let saving = heart.label.hasPrefix("Save")
    heart.tap()
    return saving
  }

  /// Opens the menu, waking the player first if it is at rest.
  @MainActor private func tapMore(_ app: XCUIApplication) {
    let more = app.buttons["nowPlayingMore"].firstMatch
    if !(more.waitForExistence(timeout: 2) && more.isHittable) { app.tap() }
    XCTAssertTrue(waitUntil(5) { more.exists && more.isHittable })
    more.tap()
  }

  @MainActor private func toastGone(_ app: XCUIApplication) {
    let toast = app.descendants(matching: .any)["toast"].firstMatch
    XCTAssertTrue(waitUntil(15) { !toast.exists }, "the toast stayed")
  }

  /// Scrolls a little further down the menu, slowly, so it stops where the finger does.
  @MainActor private func nudge(_ app: XCUIApplication) {
    let from = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.7))
    let to = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.35))
    from.press(forDuration: 0.05, thenDragTo: to, withVelocity: 250, thenHoldForDuration: 0.2)
    pause(0.6)
  }

  private func pause(_ seconds: TimeInterval) {
    RunLoop.current.run(until: Date().addingTimeInterval(seconds))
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
