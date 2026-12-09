import XCTest

/**
 * Smoke tests. `testLaunches` runs anywhere. The others need a test server with the demo
 * library and run only when it is given, through xcodebuild's `TEST_RUNNER_` prefix:
 *
 * ```sh
 * TEST_RUNNER_SQUIRMY_SERVER=http://127.0.0.1:4710 TEST_RUNNER_SQUIRMY_USERNAME=watch \
 * TEST_RUNNER_SQUIRMY_PASSWORD=… xcodebuild test -scheme SquirmyWatch -destination …
 * ```
 *
 * `TEST_RUNNER_SQUIRMY_ALBUM=<title>` names the album to play (default "Afterglow Drive", the
 * first by title in the demo library), `TEST_RUNNER_SQUIRMY_DOWNLOAD_ALBUM=<title>` the one to
 * download (default "Porchlight"). `TEST_RUNNER_SQUIRMY_DEVICE=<name>` also hands playback to
 * that Squirmy Connect device and back.
 */
final class SmokeUITests: XCTestCase {
  private let environment = ProcessInfo.processInfo.environment

  override func setUp() {
    continueAfterFailure = false
  }

  @MainActor func testLaunches() {
    let app = XCUIApplication()
    app.launch()
    XCTAssertTrue(app.staticTexts["Squirmy"].waitForExistence(timeout: 30))
  }

  @MainActor func testSignsInAndPlaysAnAlbum() throws {
    let app = try signedIn(route: "albums", reset: true)
    let album = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", environment["SQUIRMY_ALBUM"] ?? "Afterglow Drive")).firstMatch
    XCTAssertTrue(album.waitForExistence(timeout: 30))
    album.tap()
    let play = app.buttons["playAlbum"]
    XCTAssertTrue(play.waitForExistence(timeout: 30))
    play.tap()

    // Now Playing names the first song and plays it here, then the session moves on.
    let playing = try signedIn(route: "now-playing")
    let title = playing.staticTexts["nowPlayingTitle"]
    XCTAssertTrue(title.waitForExistence(timeout: 30))
    XCTAssertTrue(waitUntil { title.label != "Not playing" && title.label != "Loading…" })
    XCTAssertTrue(playsHere(playing))
    let first = title.label
    // The demo library's songs run 30–90 seconds.
    XCTAssertTrue(waitUntil(100) { title.label != first }, "the next song never started")
    pause(playing)
  }

  /// Now Playing's controls and its "…" menu: play and pause, holding a skip button to scrub,
  /// a library change that answers with a toast, and closing.
  @MainActor func testNowPlayingAndMenu() throws {
    let app = try signedIn(route: "now-playing")
    let play = app.buttons["playPause"]
    if !play.waitForExistence(timeout: 30) {
      // Nothing in the session: shuffle Liked Songs.
      let shuffle = app.buttons["shuffleLiked"]
      XCTAssertTrue(shuffle.waitForExistence(timeout: 10))
      shuffle.tap()
      XCTAssertTrue(play.waitForExistence(timeout: 30))
    }
    if play.label == "Play" { play.tap() }
    XCTAssertTrue(waitUntil { play.label == "Pause" }, "never played")

    // Holding Next scrubs forward; letting go seeks there. From the song's start, so the scrub
    // can't run past its end into the next song (each run leaves the song further along).
    app.buttons["previous"].tap()
    XCTAssertTrue(waitUntil(5) { self.seconds(play.value as? String) < 5 }, "previous did not restart the song")
    let before = seconds(play.value as? String)
    app.buttons["next"].press(forDuration: 2.5)
    XCTAssertTrue(waitUntil(5) { self.seconds(play.value as? String) >= before + 10 }, "scrub did not move: \(play.value ?? "")")

    // The menu: the output, the song's frequent actions and More. The heart answers with a toast.
    tapMore(app)
    XCTAssertTrue(app.buttons["menu-output"].waitForExistence(timeout: 10))
    XCTAssertFalse(app.buttons["menu-queue"].exists, "Up next is on the menu's first screen as well as under the player")
    let heart = app.buttons["menu-heart"].firstMatch
    XCTAssertTrue(heart.waitForExistence(timeout: 5))
    let saving = heart.label.hasPrefix("Save")
    heart.tap()
    XCTAssertTrue(app.descendants(matching: .any)["toast"].firstMatch.waitForExistence(timeout: 5), "no toast")
    XCTAssertFalse(app.buttons["menu-output"].exists, "the menu stayed up")
    // Back as it was.
    tapMore(app)
    let again = app.buttons["menu-heart"].firstMatch
    XCTAssertTrue(again.waitForExistence(timeout: 10))
    XCTAssertEqual(again.label.hasPrefix("Save"), !saving)
    again.tap()

    // Up next is the page below Now Playing: the menu's More still offers it, closes the menu and
    // turns the player to it; the playing song's row turns back.
    tapMore(app)
    XCTAssertTrue(app.buttons["menu-output"].waitForExistence(timeout: 10))
    let queue = app.rareMenuItem("queue")
    XCTAssertTrue(queue.waitForExistence(timeout: 10), "no Up next under More")
    queue.tap()
    let current = app.buttons["queue-current"]
    XCTAssertTrue(waitUntil(10) { current.exists && current.isHittable }, "Up next did not open")
    XCTAssertFalse(app.buttons["menu-output"].exists, "the menu stayed up")
    current.tap()
    XCTAssertTrue(waitUntil(10) { play.exists && play.isHittable && !current.isHittable }, "the row did not turn back to Now Playing")
    // A swipe up reaches it too, and a drag down from the top of its list comes back (a short
    // flick only bounces the list, as on Apple's pages).
    app.swipeUp()
    XCTAssertTrue(waitUntil(10) { current.exists && current.isHittable }, "a swipe did not reach Up next")
    app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3)).press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.95)))
    XCTAssertTrue(waitUntil(10) { play.isHittable }, "a drag did not come back")

    play.tap()
    tapClose(app)
    XCTAssertTrue(app.buttons["root-home"].waitForExistence(timeout: 10))
  }

  /// The album the download tests save, by title: ids change with every seeded server.
  private var downloadAlbum: String { environment["SQUIRMY_DOWNLOAD_ALBUM"] ?? "Porchlight" }

  @MainActor func testDownloadsAnAlbum() throws {
    // Downloaded on the background session.
    let id = try XCTUnwrap(TestServer.configured, "no server").albumId(titled: downloadAlbum)
    let app = try signedIn(route: "album/\(id)")
    let download = app.buttons["download"]
    let state = app.staticTexts["downloadState"]
    // The row is under the songs, on the album's second page: turn the crown down to it (a swipe flings past it).
    XCTAssertTrue(app.buttons["playAlbum"].waitForExistence(timeout: 30))
    app.swipeUp()
    for _ in 0..<30 where !(download.exists || state.exists) {
      XCUIDevice.shared.rotateDigitalCrown(delta: 0.25)
      RunLoop.current.run(until: Date().addingTimeInterval(0.5))
    }
    XCTAssertTrue(waitUntil(30) { download.exists || state.exists })
    if download.exists { download.tap() }
    // Its progress shows under the button.
    XCTAssertTrue(waitUntil(30) { !download.exists })
    // Bring it on screen a little at a time, steering by where it is. Past it (Similar Songs, at
    // the page's end, is showing), keep backing up; above it (the buttons show but not the row),
    // go down. A list leaves rows off the screen out of the accessibility tree, and on the
    // 49 mm watch a turn much under 0.2 does not scroll it.
    let screen = app.frame
    let onScreen = { state.exists && screen.contains(CGPoint(x: state.frame.midX, y: state.frame.midY)) }
    var step = 0.2
    for _ in 0..<24 where !onScreen() {
      if state.exists { step = state.frame.midY < screen.midY ? -0.2 : 0.2 }
      else if app.buttons["similar-0"].exists || app.buttons["seeAll-similar"].exists { step = -0.2 }
      else if app.buttons["shuffle"].exists { step = 0.2 }
      XCUIDevice.shared.rotateDigitalCrown(delta: step)
      RunLoop.current.run(until: Date().addingTimeInterval(0.5))
    }
    XCTAssertTrue(waitUntil(120) { state.exists && (state.value as? String ?? "").hasPrefix("done") }, "download stuck at \(state.exists ? state.value as? String ?? "" : "nothing")")
    // The downloads index is written a moment after a change: let it land before the next launch.
    RunLoop.current.run(until: Date().addingTimeInterval(2))
  }

  /// With `TEST_RUNNER_SQUIRMY_OFFLINE=1`, after `testDownloadsAnAlbum` and with the server stopped:
  /// the album comes from the cache and plays from the watch's files.
  @MainActor func testPlaysADownloadOffline() throws {
    guard environment["SQUIRMY_OFFLINE"] == "1" else { throw XCTSkip("Stop the server and set TEST_RUNNER_SQUIRMY_OFFLINE=1.") }
    // The server is away: the album is found in Downloads, by its title.
    let app = try signedIn(route: "downloads")
    let row = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'download-album-' AND label BEGINSWITH %@", downloadAlbum)).firstMatch
    XCTAssertTrue(app.descendants(matching: .any)["storage"].firstMatch.waitForExistence(timeout: 30), "Downloads did not open")
    let now = app.buttons["nowPlayingButton"].firstMatch
    XCTAssertTrue(now.waitForExistence(timeout: 5))
    let value = try XCTUnwrap(now.value as? String)
    XCTAssertFalse(value.hasSuffix(", playing"), "Offline toolbar shows the saved remote playback")
    // A list leaves rows below the screen out of the accessibility tree: turn the crown down to it.
    for _ in 0..<30 where !(row.exists && row.isHittable) {
      XCUIDevice.shared.rotateDigitalCrown(delta: 0.25)
      RunLoop.current.run(until: Date().addingTimeInterval(0.6))
    }
    XCTAssertTrue(row.exists, "\(downloadAlbum) is not in Downloads")
    row.tap()
    let play = app.buttons["playAlbum"]
    XCTAssertTrue(play.waitForExistence(timeout: 30))
    play.tap()
    // Playing opens Now Playing.
    let title = app.staticTexts["nowPlayingTitle"]
    XCTAssertTrue(title.waitForExistence(timeout: 30))
    XCTAssertTrue(waitUntil { title.label != "Not playing" && title.label != "Loading…" })
    XCTAssertTrue(playsHere(app))
    let first = title.label
    // The demo library's songs run 30–90 seconds.
    XCTAssertTrue(waitUntil(100) { title.label != first }, "the next song never started")
    pause(app)
  }

  @MainActor func testHandsPlaybackToAnotherDevice() throws {
    guard let name = environment["SQUIRMY_DEVICE"] else { throw XCTSkip("Set TEST_RUNNER_SQUIRMY_DEVICE to a device's name.") }
    let app = try signedIn(route: "devices")
    let other = app.buttons["device-\(name)"]
    XCTAssertTrue(other.waitForExistence(timeout: 30))
    // The cards page vertically under the current output.
    for _ in 0..<4 where !other.isHittable { app.swipeUp() }
    other.tap()

    let playing = try signedIn(route: "now-playing")
    let output = playing.buttons["nowPlayingMore"].firstMatch
    XCTAssertTrue(output.waitForExistence(timeout: 30))
    XCTAssertTrue(waitUntil { output.value as? String == name }, "still \(output.value ?? "")")
    // The watch is a remote now: its controls drive the other device.
    playing.buttons["next"].tap()
    playing.buttons["playPause"].tap()

    let back = try signedIn(route: "devices")
    let watch = back.buttons["device-This Watch"]
    for _ in 0..<4 where !(watch.waitForExistence(timeout: 5) && watch.isHittable) { back.swipeUp() }
    XCTAssertTrue(watch.waitForExistence(timeout: 30))
    watch.tap()
    // The sheet goes and Now Playing shows the watch playing.
    XCTAssertTrue(playsHere(back))
  }

  @MainActor func testSignsOut() throws {
    let app = try signedIn(route: "settings")
    // The list draws its rows as they scroll into view.
    let signOut = app.buttons["signOut"]
    for _ in 0..<10 where !(signOut.exists && signOut.isHittable) { app.swipeUp() }
    signOut.tap()
    // It asks first; the dialog's buttons go by their names on watchOS.
    XCTAssertTrue(app.staticTexts["Sign out of Squirmy?"].waitForExistence(timeout: 5))
    let confirm = app.buttons.matching(NSPredicate(format: "label == 'Sign out' AND identifier != 'signOut'")).firstMatch
    XCTAssertTrue(confirm.waitForExistence(timeout: 5))
    confirm.tap()
    XCTAssertTrue(app.buttons["signInWithCode"].waitForExistence(timeout: 15))
  }

  /// Now Playing's output is this watch: its button names the watch's own output, not a device.
  @MainActor private func playsHere(_ app: XCUIApplication) -> Bool {
    let here = app.buttons.matching(NSPredicate(format: "identifier == 'nowPlayingMore' AND (value == 'This Watch' OR value CONTAINS 'AirPods')")).firstMatch
    for _ in 0..<3 {
      if here.waitForExistence(timeout: 5) { return true }
      // At rest the player hides its toolbar; a tap brings it back.
      app.tap()
    }
    return false
  }

  /// Pauses from Now Playing, waking it first if it is at rest.
  @MainActor private func pause(_ app: XCUIApplication) {
    let play = app.buttons["playPause"]
    if !play.waitForExistence(timeout: 2) { app.tap() }
    XCTAssertTrue(play.waitForExistence(timeout: 5))
    play.tap()
  }

  /// Opens Now Playing's menu, waking the player first if it is at rest.
  /// The player's Close (each page has one; the one on screen).
  @MainActor private func tapClose(_ app: XCUIApplication) {
    let close = app.buttons.matching(NSPredicate(format: "label == 'Close'")).allElementsBoundByIndex.first { $0.isHittable }
    XCTAssertNotNil(close, "no Close on screen")
    close?.tap()
  }

  @MainActor private func tapMore(_ app: XCUIApplication) {
    let more = app.buttons["nowPlayingMore"].firstMatch
    if !more.waitForExistence(timeout: 2) { app.tap() }
    XCTAssertTrue(more.waitForExistence(timeout: 5))
    more.tap()
  }

  /// "1:05 of 3:20" → 65.
  private func seconds(_ text: String?) -> Int {
    guard let time = text?.components(separatedBy: " of ").first else { return 0 }
    return time.split(separator: ":").reduce(0) { $0 * 60 + (Int($1) ?? 0) }
  }

  /// Launches signed in through the DEBUG hooks, on `route`.
  @MainActor private func signedIn(route: String, reset: Bool = false) throws -> XCUIApplication {
    guard let server = environment["SQUIRMY_SERVER"], let username = environment["SQUIRMY_USERNAME"], let password = environment["SQUIRMY_PASSWORD"] else {
      throw XCTSkip("Set TEST_RUNNER_SQUIRMY_SERVER, _USERNAME and _PASSWORD to run against a server.")
    }
    let app = XCUIApplication()
    app.launchEnvironment = ["SQUIRMY_SERVER": server, "SQUIRMY_USERNAME": username, "SQUIRMY_PASSWORD": password, "SQUIRMY_ROUTE": route]
    if reset { app.launchEnvironment["SQUIRMY_RESET"] = "1" }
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
