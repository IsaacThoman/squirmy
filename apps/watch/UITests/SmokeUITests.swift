import XCTest

/**
 * Smoke tests for the placeholder UI. `testLaunches` runs anywhere. The others need a test
 * server with the demo library and run only when it is given, through xcodebuild's
 * `TEST_RUNNER_` prefix:
 *
 * ```sh
 * TEST_RUNNER_SQUIRMY_SERVER=http://127.0.0.1:4710 TEST_RUNNER_SQUIRMY_USERNAME=watch \
 * TEST_RUNNER_SQUIRMY_PASSWORD=… xcodebuild test -scheme SquirmyWatch -destination …
 * ```
 *
 * `TEST_RUNNER_SQUIRMY_DEVICE=<name>` also hands playback to that Squirmy Connect device and back.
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
    let album = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Abbey Road")).firstMatch
    XCTAssertTrue(album.waitForExistence(timeout: 30))
    album.tap()
    let play = app.buttons["playAlbum"]
    XCTAssertTrue(play.waitForExistence(timeout: 30))
    play.tap()

    // Now Playing names the first song and plays it here, then the session moves on.
    let playing = try signedIn(route: "now-playing")
    let title = playing.staticTexts["nowPlayingTitle"]
    XCTAssertTrue(title.waitForExistence(timeout: 30))
    XCTAssertTrue(waitUntil { title.label != "Not playing" })
    XCTAssertEqual(playing.staticTexts["playingOn"].label, "On this watch")
    let first = title.label
    XCTAssertTrue(waitUntil(20) { title.label != first }, "the next song never started")
    playing.buttons["playPause"].tap()
  }

  @MainActor func testDownloadsAnAlbum() throws {
    // Discovery: 14 MP3 originals, downloaded on the background session.
    let app = try signedIn(route: "album/\(environment["SQUIRMY_DOWNLOAD_ALBUM"] ?? "01a2459a-ff5b-72ac-877e-0c3dc72f0e2e")")
    let download = app.buttons["download"]
    let state = app.staticTexts["downloadState"]
    XCTAssertTrue(waitUntil(30) { download.exists || state.exists })
    if download.exists { download.tap() }
    XCTAssertTrue(waitUntil(120) { state.exists && state.label.hasPrefix("done") }, "download stuck at \(state.exists ? state.label : "nothing")")
  }

  /// With `TEST_RUNNER_SQUIRMY_OFFLINE=1`, after `testDownloadsAnAlbum` and with the server stopped:
  /// the album comes from the cache and plays from the watch's files.
  @MainActor func testPlaysADownloadOffline() throws {
    guard environment["SQUIRMY_OFFLINE"] == "1" else { throw XCTSkip("Stop the server and set TEST_RUNNER_SQUIRMY_OFFLINE=1.") }
    let app = try signedIn(route: "album/\(environment["SQUIRMY_DOWNLOAD_ALBUM"] ?? "01a2459a-ff5b-72ac-877e-0c3dc72f0e2e")")
    let play = app.buttons["playAlbum"]
    XCTAssertTrue(play.waitForExistence(timeout: 30))
    play.tap()
    // Playing opens Now Playing.
    let title = app.staticTexts["nowPlayingTitle"]
    XCTAssertTrue(title.waitForExistence(timeout: 30))
    XCTAssertTrue(waitUntil { title.label != "Not playing" })
    XCTAssertEqual(app.staticTexts["playingOn"].label, "On this watch")
    let first = title.label
    XCTAssertTrue(waitUntil(20) { title.label != first }, "the next song never started")
    app.buttons["playPause"].tap()
  }

  @MainActor func testHandsPlaybackToAnotherDevice() throws {
    guard let name = environment["SQUIRMY_DEVICE"] else { throw XCTSkip("Set TEST_RUNNER_SQUIRMY_DEVICE to a device's name.") }
    let app = try signedIn(route: "devices")
    let other = app.buttons["device-\(name)"]
    XCTAssertTrue(other.waitForExistence(timeout: 30))
    other.tap()

    let playing = try signedIn(route: "now-playing")
    let on = playing.staticTexts["playingOn"]
    XCTAssertTrue(on.waitForExistence(timeout: 30))
    XCTAssertTrue(waitUntil { on.label == "On \(name)" }, "still \(on.label)")
    // The watch is a remote now: its controls drive the other device.
    playing.buttons["next"].tap()
    playing.buttons["playPause"].tap()

    let back = try signedIn(route: "devices")
    let watch = back.buttons.matching(NSPredicate(format: "label CONTAINS %@", "This Watch")).firstMatch
    XCTAssertTrue(watch.waitForExistence(timeout: 30))
    watch.tap()
    let here = try signedIn(route: "now-playing")
    XCTAssertTrue(waitUntil { here.staticTexts["playingOn"].label == "On this watch" })
  }

  @MainActor func testSignsOut() throws {
    let app = try signedIn(route: "")
    XCTAssertTrue(app.staticTexts["Squirmy"].waitForExistence(timeout: 30))
    // The list draws its rows as they scroll into view.
    let signOut = app.buttons["Sign out"]
    for _ in 0..<8 where !(signOut.exists && signOut.isHittable) { app.swipeUp() }
    signOut.tap()
    XCTAssertTrue(app.textFields["server"].waitForExistence(timeout: 15))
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
