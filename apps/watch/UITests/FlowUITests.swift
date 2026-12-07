import XCTest

/**
 * The main flows, walked at a person's pace for screen recordings (design review and the
 * evidence for judging). Runs only with `TEST_RUNNER_SQUIRMY_FLOW=<flow,…>` and the server
 * variables. Record with `xcrun simctl io <udid> recordVideo` meanwhile;
 * `TEST_RUNNER_SQUIRMY_FLOW_MARKS=<file>` gets a line `<flow> <start> <end>` (seconds since 1970)
 * per flow, to cut the recording at.
 *
 * Flows: launch, slow (through a slow proxy), player, menu, queue, devices (needs
 * `TEST_RUNNER_SQUIRMY_DEVICE`), home, album, artist, library, search, downloads, offline,
 * signin. `TEST_RUNNER_SQUIRMY_SHOTS=<folder>` also saves a screenshot at each named moment.
 */
final class FlowUITests: XCTestCase {
  private let environment = ProcessInfo.processInfo.environment
  private var server: TestServer!

  override func setUpWithError() throws {
    continueAfterFailure = true
    guard environment["SQUIRMY_FLOW"] != nil else { throw XCTSkip("Set TEST_RUNNER_SQUIRMY_FLOW to the flows to walk.") }
    server = try XCTUnwrap(TestServer.configured, "Set TEST_RUNNER_SQUIRMY_SERVER and the account.")
  }

  @MainActor func testFlows() throws {
    let flows = (environment["SQUIRMY_FLOW"] ?? "").split(separator: ",").map(String.init)
    for flow in flows {
      let start = Date()
      switch flow {
      case "launch": try launchFlow()
      case "slow": try slowFlow()
      case "player": try playerFlow()
      case "menu": try menuFlow()
      case "queue": try queueFlow()
      case "devices": try devicesFlow()
      case "home": try homeFlow()
      case "album": try albumFlow()
      case "artist": try artistFlow()
      case "library": try libraryFlow()
      case "search": try searchFlow()
      case "downloads": try downloadsFlow()
      case "offline": try offlineFlow()
      case "signin": try signInFlow()
      default: XCTFail("no flow \(flow)")
      }
      mark(flow, start, Date())
    }
  }

  // MARK: Flows

  /// A cold launch while music plays: the root, then Now Playing opens by itself.
  @MainActor private func launchFlow() throws {
    let album = try server.albumId(titled: "Pale Fruit")
    let warm = launch(route: "now-playing", intent: "play:album:\(album)")
    _ = warm.buttons["playPause"].waitForExistence(timeout: 30)
    pause(3)
    warm.terminate()
    pause(1)
    let app = launch(route: nil)
    _ = app.staticTexts["nowPlayingTitle"].waitForExistence(timeout: 20)
    pause(3)
    shot("launch-opened-now-playing")
    tapClose(app)
    pause(2)
    shot("launch-root")
  }

  /// A slow server (run it with `TEST_RUNNER_SQUIRMY_SERVER` pointing at a proxy that holds each
  /// new connection a few seconds, and something playing, for example on the stack's TV): the
  /// wearer goes to Home while the app still reaches the server, and Now Playing does not open
  /// over Home when the server answers. Then a launch left alone, for comparison.
  @MainActor private func slowFlow() throws {
    let app = launch(route: nil)
    let home = app.buttons["root-home"]
    XCTAssertTrue(home.waitForExistence(timeout: 10))
    shot("slow-connecting")
    home.tap()
    pause(10)
    shot("slow-stayed-home")
    XCTAssertFalse(app.staticTexts["nowPlayingTitle"].exists, "Now Playing opened over Home")
    XCTAssertTrue(app.staticTexts["Home"].exists, "not on Home")
    app.terminate()
    pause(1)
    let untouched = launch(route: nil)
    XCTAssertTrue(untouched.staticTexts["nowPlayingTitle"].waitForExistence(timeout: 25),
                  "Now Playing did not open after the first confirmed session")
    shot("slow-untouched")
  }

  /// Now Playing: pause and play, next, holding next to scrub, resting after eight seconds, waking.
  @MainActor private func playerFlow() throws {
    let album = try server.albumId(titled: "Afterglow Drive")
    let app = launch(route: "now-playing", intent: "play:album:\(album)")
    let play = app.buttons["playPause"]
    XCTAssertTrue(play.waitForExistence(timeout: 30))
    pause(2.5)
    shot("player-playing")
    play.tap()
    pause(1.5)
    shot("player-paused")
    play.tap()
    pause(1.5)
    app.buttons["next"].tap()
    pause(2.5)
    app.buttons["next"].press(forDuration: 2.5)
    pause(1.5)
    shot("player-after-scrub")
    pause(10)
    shot("player-resting")
    app.tap()
    pause(2)
  }

  /// The "…" menu, scrolled through; Save to Library answers with a toast; then undone.
  @MainActor private func menuFlow() throws {
    let app = launch(route: "now-playing", intent: "resume")
    openMore(app)
    pause(1.5)
    shot("menu-top")
    scroll(app, 3)
    shot("menu-scrolled")
    scroll(app, -4)
    let heart = app.buttons["menu-heart"].firstMatch
    if heart.waitForExistence(timeout: 5) {
      reveal(app, heart)
      heart.tap()
      _ = app.descendants(matching: .any)["toast"].firstMatch.waitForExistence(timeout: 4)
      pause(0.4)
      shot("menu-toast")
      pause(2.5)
      openMore(app)
      let again = app.buttons["menu-heart"].firstMatch
      if again.waitForExistence(timeout: 5) {
        reveal(app, again)
        shot("menu-heart-undo")
        again.tap()
        pause(2.5)
      }
    }
  }

  /// Playing Next from the menu: the toggles, a swipe, jumping to a song.
  @MainActor private func queueFlow() throws {
    let album = try server.longestAlbum()
    let app = launch(route: "now-playing", intent: "play:album:\(album)")
    _ = app.buttons["playPause"].waitForExistence(timeout: 30)
    pause(2)
    openMore(app)
    let queue = app.buttons["menu-queue"]
    if queue.waitForExistence(timeout: 5) { queue.tap() }
    XCTAssertTrue(app.buttons["queue-upNext-0"].waitForExistence(timeout: 20))
    pause(2)
    shot("queue")
    app.buttons["toggle-shuffle"].tap()
    pause(1.5)
    app.buttons["toggle-shuffle"].tap()
    pause(1)
    app.buttons["toggle-repeat"].tap()
    pause(1.2)
    shot("queue-repeat")
    app.buttons["toggle-repeat"].tap()
    app.buttons["toggle-repeat"].tap()
    pause(1)
    scroll(app, 1)
    let row = app.buttons["queue-upNext-2"]
    if row.waitForExistence(timeout: 5) {
      // A swipe that starts while the list still moves scrolls it instead: try once more.
      let remove = app.buttons["Remove"]
      row.swipeLeft()
      if !remove.waitForExistence(timeout: 2) { row.swipeLeft() }
      pause(1.5)
      shot("queue-swipe")
      // A tap on the row closes its actions; one on another row would play that song.
      if remove.exists { row.tap() }
      pause(1)
      if row.exists { row.tap() }
      pause(3)
    }
  }

  /// The output page, a Connect device taken over, Now Playing as its remote, and back.
  @MainActor private func devicesFlow() throws {
    let name = try XCTUnwrap(environment["SQUIRMY_DEVICE"], "Set TEST_RUNNER_SQUIRMY_DEVICE.")
    let app = launch(route: "now-playing", intent: "resume")
    _ = app.buttons["playPause"].waitForExistence(timeout: 30)
    pause(2)
    openMore(app)
    let output = app.buttons["menu-output"]
    if output.waitForExistence(timeout: 5) { output.tap() }
    _ = app.descendants(matching: .any)["devices-current"].waitForExistence(timeout: 10)
    pause(2)
    shot("devices")
    let card = app.buttons["device-\(name)"]
    for _ in 0..<4 where !(card.waitForExistence(timeout: 3) && card.isHittable) { app.swipeUp(); pause(1) }
    shot("devices-card")
    card.tap()
    pause(4)
    shot("devices-remote-player")
    app.buttons["next"].tap()
    pause(2.5)
    openMore(app)
    if output.waitForExistence(timeout: 5) { output.tap() }
    pause(2)
    shot("devices-remote-output")
    let watch = app.buttons["device-This Watch"]
    for _ in 0..<4 where !(watch.waitForExistence(timeout: 3) && watch.isHittable) { app.swipeUp(); pause(1) }
    watch.tap()
    pause(4)
  }

  /// Home from the root: cards scrolled, one opened (its cover grows into place), back; then Now Playing.
  @MainActor private func homeFlow() throws {
    let app = launch(route: nil)
    let home = app.buttons["root-home"]
    XCTAssertTrue(home.waitForExistence(timeout: 30))
    // With something playing, Now Playing opens over the root at launch: close it to browse.
    pause(4.5)
    closePlayer(app)
    home.tap()
    pause(3)
    shot("home")
    scroll(app, 4)
    shot("home-scrolled")
    scroll(app, -5)
    let card = app.descendants(matching: .any).matching(identifier: "homeCard").firstMatch
    if card.waitForExistence(timeout: 5) {
      card.tap()
      pause(3)
      shot("home-opened")
      back(app)
      pause(2)
    }
    // The Now Playing button opens the player as a full-screen cover; the X closes it.
    let button = app.buttons["nowPlayingButton"].firstMatch
    if button.waitForExistence(timeout: 5) {
      button.tap()
      pause(3)
      shot("home-now-playing")
      tapClose(app)
      pause(2)
    }
  }

  /// An album: its cover page, the songs, a song played from the list.
  @MainActor private func albumFlow() throws {
    let album = try server.albumId(titled: "Afterglow Drive")
    let app = launch(route: "album/\(album)")
    XCTAssertTrue(app.buttons["playAlbum"].waitForExistence(timeout: 30))
    pause(2.5)
    shot("album")
    app.swipeUp()
    pause(2)
    shot("album-songs")
    let song = app.buttons["track-2"]
    if song.waitForExistence(timeout: 5) {
      song.tap()
      pause(3)
      shot("album-played")
      tapClose(app)
      pause(2)
      shot("album-playing-row")
    }
  }

  /// An artist: the portrait page, then every section.
  @MainActor private func artistFlow() throws {
    let artist = try server.artistId(named: "Neon Harbor")
    let app = launch(route: "artist/\(artist)")
    XCTAssertTrue(app.buttons["playAlbum"].waitForExistence(timeout: 30))
    pause(2.5)
    shot("artist")
    app.swipeUp()
    pause(2)
    shot("artist-sections")
    for step in 0..<5 {
      scroll(app, 1)
      shot("artist-sections-\(step)")
    }
  }

  /// The Library: Liked Songs, the lists, the pinned and recent covers; Liked Songs opened (its cover grows into place).
  @MainActor private func libraryFlow() throws {
    let app = launch(route: "library")
    let liked = app.buttons["library-liked"]
    XCTAssertTrue(liked.waitForExistence(timeout: 30))
    pause(2)
    shot("library")
    scroll(app, 3)
    shot("library-grid")
    scroll(app, -4)
    liked.tap()
    pause(3)
    shot("library-liked")
    app.swipeUp()
    pause(2)
    shot("library-liked-songs")
  }

  /// Search: typing into the field, the results, a song played from them.
  @MainActor private func searchFlow() throws {
    let app = launch(route: "search")
    // `.searchable` on watchOS is a text field labelled with its prompt.
    let field = app.textFields["Search"]
    XCTAssertTrue(field.waitForExistence(timeout: 30))
    pause(1.5)
    field.tap()
    pause(1.5)
    // Type once the system's text input is up: before, nothing has the keyboard's focus.
    _ = app.buttons.matching(NSPredicate(format: "label IN {'Search', 'Done'}")).firstMatch.waitForExistence(timeout: 8)
    shot("search-keyboard")
    app.typeText("Pale")
    pause(1)
    shot("search-typed")
    let done = app.buttons.matching(NSPredicate(format: "label IN {'Search', 'Done'}")).firstMatch
    if done.waitForExistence(timeout: 3) { done.tap() }
    XCTAssertTrue(app.buttons["topResult-0"].waitForExistence(timeout: 20))
    pause(2)
    shot("search-results")
    scroll(app, 3)
    shot("search-results-scrolled")
  }

  /// A download from an album's songs page, its progress, Downloads.
  @MainActor private func downloadsFlow() throws {
    let album = try server.albumId(titled: environment["SQUIRMY_DOWNLOAD_ALBUM"] ?? "Porchlight")
    let app = launch(route: "album/\(album)")
    XCTAssertTrue(app.buttons["playAlbum"].waitForExistence(timeout: 30))
    pause(1.5)
    app.swipeUp()
    pause(1.5)
    let download = app.buttons.matching(NSPredicate(format: "identifier IN {'download', 'downloading', 'downloaded'}")).firstMatch
    for _ in 0..<8 where !(download.exists && download.isHittable) { scroll(app, 1) }
    // Hittable can mean at the bottom edge: the crown brings it to the middle, so the progress
    // line under it shows too (a drag that short reads as a tap on a song).
    reveal(app, download)
    pause(1)
    if app.buttons["download"].exists { app.buttons["download"].tap() }
    pause(1.5)
    shot("downloads-progress")
    pause(8)
    shot("downloads-progress-later")
    let downloads = launch(route: "downloads")
    _ = downloads.descendants(matching: .any)["storage"].firstMatch.waitForExistence(timeout: 20)
    pause(3)
    shot("downloads")
  }

  /// With the server stopped: the root says so calmly, Downloads plays.
  @MainActor private func offlineFlow() throws {
    let app = launch(route: nil)
    _ = app.buttons["root-home"].waitForExistence(timeout: 30)
    pause(5)
    shot("offline-root")
    // The offline line pushes Downloads below the screen, out of the accessibility tree.
    let downloads = app.buttons["root-downloads"]
    for _ in 0..<4 where !(downloads.exists && downloads.isHittable) { scroll(app, 1) }
    pause(1)
    shot("offline-root-scrolled")
    downloads.tap()
    pause(2.5)
    shot("offline-downloads")
    let songs = app.buttons["downloadedSongs"]
    if songs.waitForExistence(timeout: 5) {
      songs.tap()
      pause(2)
      app.buttons["track-0"].tap()
      pause(4)
      shot("offline-playing")
      tapClose(app)
      pause(1.5)
    }
    let library = launch(route: "library")
    _ = library.buttons["library-liked"].waitForExistence(timeout: 20)
    pause(3)
    shot("offline-library")
  }

  /// Signing in with a code the account approves (as the iPhone or the web would).
  @MainActor private func signInFlow() throws {
    let app = XCUIApplication()
    app.launchEnvironment = ["SQUIRMY_RESET": "1"]
    app.launchArguments = ["-onboarding.servers", "(\"\(environment["SQUIRMY_SERVER"]!)\")"]
    app.launch()
    let useCode = app.buttons["signInWithCode"]
    XCTAssertTrue(useCode.waitForExistence(timeout: 30))
    pause(3)
    shot("signin-welcome")
    useCode.tap()
    pause(1.5)
    shot("signin-code-server")
    app.buttons["pair"].tap()
    let code = app.staticTexts["pairingCode"]
    XCTAssertTrue(code.waitForExistence(timeout: 20))
    pause(3)
    shot("signin-code")
    let text = code.label.replacingOccurrences(of: " ", with: "")
    let token = try server.token()
    let pairing = try server.send("/auth/tv-pairing/lookup", ["code": text], token: token)
    _ = try server.send("/auth/tv-pairing/approve", ["id": pairing["id"] as? String ?? "", "code": text], token: token)
    XCTAssertTrue(app.buttons["root-home"].waitForExistence(timeout: 30))
    pause(3)
    shot("signin-done")
  }

  // MARK: Helpers

  @MainActor private func launch(route: String?, intent: String? = nil) -> XCUIApplication {
    let app = XCUIApplication()
    app.launchEnvironment = ["SQUIRMY_SERVER": server.base.replacingOccurrences(of: "/api/v1", with: ""), "SQUIRMY_USERNAME": server.username, "SQUIRMY_PASSWORD": server.password]
    if let route { app.launchEnvironment["SQUIRMY_ROUTE"] = route }
    if let intent { app.launchEnvironment["SQUIRMY_INTENT"] = intent }
    if let text = environment["SQUIRMY_SHOTS_TEXT"] { app.launchArguments = ["-UIPreferredContentSizeCategoryName", text] }
    app.launch()
    return app
  }

  @MainActor private func openMore(_ app: XCUIApplication) {
    let more = app.buttons["nowPlayingMore"].firstMatch
    if !more.waitForExistence(timeout: 2) || !more.isHittable { app.tap(); pause(0.6) }
    guard more.waitForExistence(timeout: 20) else { return }
    more.tap()
    _ = app.buttons["menu-output"].waitForExistence(timeout: 8)
    pause(0.8)
  }

  @MainActor private func tapClose(_ app: XCUIApplication) {
    let close = app.buttons["Close"].firstMatch
    if !close.waitForExistence(timeout: 2) || !close.isHittable { app.tap(); pause(0.6) }
    // A coordinate tap: the player may come to rest (its X leaves) between finding the X and tapping it.
    if close.waitForExistence(timeout: 5) { close.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap() }
  }

  /// Closes Now Playing where launch opened it, waking it first if it came to rest meanwhile.
  @MainActor private func closePlayer(_ app: XCUIApplication) {
    for _ in 0..<3 where app.staticTexts["nowPlayingTitle"].exists {
      tapClose(app)
      pause(1.5)
    }
  }

  @MainActor private func back(_ app: XCUIApplication) {
    let back = app.navigationBars.buttons.firstMatch
    if back.waitForExistence(timeout: 3) { back.tap() } else { app.swipeRight() }
  }

  /// Scrolls `pages` gentle drags down (up when negative): the simulator turns the crown seconds late.
  @MainActor private func scroll(_ app: XCUIApplication, _ pages: Int) {
    for _ in 0..<abs(pages) {
      let top = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3))
      let bottom = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.75))
      if pages > 0 { bottom.press(forDuration: 0.05, thenDragTo: top) } else { top.press(forDuration: 0.05, thenDragTo: bottom) }
      pause(1.2)
    }
  }

  /// Scrolls with the crown until the element sits in the middle third.
  @MainActor private func reveal(_ app: XCUIApplication, _ element: XCUIElement) {
    let middle = app.frame.midY
    for _ in 0..<12 {
      let y = element.frame.midY
      if abs(y - middle) < app.frame.height * 0.22 { return }
      XCUIDevice.shared.rotateDigitalCrown(delta: y > middle ? 0.15 : -0.15)
      pause(0.5)
    }
  }

  @MainActor private func shot(_ name: String) {
    guard let folder = environment["SQUIRMY_SHOTS"] else { return }
    let url = URL(fileURLWithPath: folder)
    try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
    let prefix = environment["SQUIRMY_SHOTS_PREFIX"].map { "\($0)-" } ?? ""
    try? XCUIScreen.main.screenshot().pngRepresentation.write(to: url.appendingPathComponent("\(prefix)flow-\(name).png"))
  }

  private func mark(_ flow: String, _ start: Date, _ end: Date) {
    guard let path = environment["SQUIRMY_FLOW_MARKS"] else { return }
    let line = "\(flow) \(start.timeIntervalSince1970) \(end.timeIntervalSince1970)\n"
    if let handle = FileHandle(forWritingAtPath: path) {
      handle.seekToEndOfFile()
      handle.write(Data(line.utf8))
      try? handle.close()
    } else {
      try? Data(line.utf8).write(to: URL(fileURLWithPath: path))
    }
  }

  private func pause(_ seconds: TimeInterval) {
    RunLoop.current.run(until: Date().addingTimeInterval(seconds))
  }
}
