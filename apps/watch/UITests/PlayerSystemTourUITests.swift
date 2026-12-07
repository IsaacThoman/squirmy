import XCTest

/**
 * Screenshots of Playing Next, the output page, lyrics, settings, signing in and Now Playing's
 * Always On and volume states, for reviewing the design on each watch size. Runs only when
 * asked, like `TourUITests`, against a test server with the demo library:
 *
 * ```sh
 * TEST_RUNNER_SQUIRMY_SHOTS=<folder> TEST_RUNNER_SQUIRMY_SHOTS_PREFIX=46mm \
 * TEST_RUNNER_SQUIRMY_SERVER=… TEST_RUNNER_SQUIRMY_USERNAME=… TEST_RUNNER_SQUIRMY_PASSWORD=… \
 * xcodebuild test -only-testing:SquirmyWatchUITests/PlayerSystemTourUITests …
 * ```
 *
 * `TEST_RUNNER_SQUIRMY_SHOTS_TEXT=<UIContentSizeCategory>` draws it at another text size,
 * `TEST_RUNNER_SQUIRMY_SHOTS_ONLY=<a,b>` takes only the named parts (queue, devices, lyrics,
 * player, detail, toasts, settings, onboarding), and `TEST_RUNNER_SQUIRMY_DEVICE=<name>` adds the output page
 * while that Connect device plays. Onboarding runs last: it signs the watch out.
 */
final class PlayerSystemTourUITests: XCTestCase {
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

  @MainActor func testTour() throws {
    if wants("queue") {
      let album = try firstAlbum()
      let app = launch("queue", intent: "play:album:\(album)")
      _ = app.buttons["queue-history"].firstMatch.waitForExistence(timeout: 10)
      pause(2.5)
      shot("queue")
      XCUIDevice.shared.rotateDigitalCrown(delta: 0.5)
      pause(2)
      shot("queue-scrolled")
      let row = app.buttons["queue-upNext-1"]
      // Into full view (rows are taller on 40 mm and at accessibility sizes), so the swipe shows.
      for _ in 0..<6 where !(row.exists && row.frame.maxY < app.frame.maxY - 8) {
        nudge(app)
      }
      if row.waitForExistence(timeout: 5) {
        let remove = app.buttons["Remove"]
        row.swipeLeft()
        if !remove.waitForExistence(timeout: 2) { row.swipeLeft() }
        pause(1)
        shot("queue-swipe")
        if remove.exists {
          // Removing offers Undo on a toast; taking it puts the song back.
          remove.tap()
          let undo = app.buttons["toastAction"]
          if undo.waitForExistence(timeout: 3) {
            pause(0.4)
            shot("queue-undo")
            undo.tap()
            pause(1.2)
            shot("queue-undone")
          }
        }
        pause(0.8)
      }
      // The toolbar's clock button, wherever the list is: turning the crown back up past the top
      // would turn the player back to Now Playing, the page above.
      let history = app.buttons["queue-history"].firstMatch
      if history.waitForExistence(timeout: 5) {
        history.tap()
        pause(1.5)
        shot("queue-history")
      }
    }
    if wants("devices") {
      let app = launch("devices")
      _ = app.descendants(matching: .any)["devices-current"].waitForExistence(timeout: 30)
      pause(2)
      shot("devices")
      XCUIDevice.shared.rotateDigitalCrown(delta: 0.6)
      pause(2)
      shot("devices-cards")
      XCUIDevice.shared.rotateDigitalCrown(delta: 0.6)
      pause(2)
      shot("devices-cards-2")
      if let name = environment["SQUIRMY_DEVICE"] {
        // The simulator turns the crown seconds late: let the page settle, then go back to the
        // top, where the card shows whole (a card scrolled under the close button takes its taps).
        pause(3)
        app.swipeDown()
        app.swipeDown()
        pause(1)
        let card = app.buttons["device-\(name)"]
        for _ in 0..<4 where !(card.waitForExistence(timeout: 3) && card.isHittable) { app.swipeUp() }
        if card.exists {
          card.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.75)).tap()
          pause(0.3)
          shot("devices-moving")
          pause(5)
          let remote = launch("devices")
          _ = remote.descendants(matching: .any)["devices-volume"].waitForExistence(timeout: 20)
          pause(2)
          shot("devices-remote")
          let volume = remote.descendants(matching: .any)["devices-volume"]
          if volume.exists {
            volume.tap()
            pause(0.8)
            shot("devices-volume-crown")
          }
          let player = launch("now-playing")
          _ = player.buttons["playPause"].waitForExistence(timeout: 20)
          pause(2)
          shot("player-remote")
          pause(4.5)
          shot("player-remote-turn")
          // Back to the watch.
          let back = launch("devices")
          let watch = back.buttons["device-This Watch"]
          for _ in 0..<4 where !(watch.waitForExistence(timeout: 3) && watch.isHittable) { back.swipeUp() }
          if watch.exists { watch.tap() }
          pause(3)
        }
      }
    }
    if wants("lyrics") {
      let synced = try songId(environment["SQUIRMY_SHOTS_LYRICS_SONG"] ?? "Pale Fruit")
      let app = launch("lyrics", intent: "play:song:\(synced)")
      _ = app.buttons["lyrics-line-0"].waitForExistence(timeout: 30)
      pause(9)
      shot("lyrics")
      pause(3)
      shot("lyrics-2")
      app.swipeDown()
      pause(1.2)
      shot("lyrics-scrolled")
      if let translated = try? songId(environment["SQUIRMY_SHOTS_TRANSLATED_SONG"] ?? "Sol de Medianoche") {
        let other = launch("lyrics", intent: "play:song:\(translated)")
        _ = other.buttons["lyrics-line-0"].waitForExistence(timeout: 30)
        pause(12)
        shot("lyrics-translated")
      }
    }
    if wants("player") {
      // Awake, resting, the menu, and a toast in the transport's place.
      let library = try server.albumId(titled: environment["SQUIRMY_LIBRARY_ALBUM"] ?? "Pale Fruit")
      let app = launch("now-playing", intent: "play:album:\(library)", extra: ["SQUIRMY_SLOW_TOASTS": "1"])
      let more = app.buttons["nowPlayingMore"].firstMatch
      if more.waitForExistence(timeout: 30) {
        pause(2.5)
        shot("player")
        pause(9)
        shot("player-rest")
        app.tap()
        _ = more.waitForExistence(timeout: 5)
        pause(1)
        more.tap()
        pause(1.2)
        shot("player-menu")
        XCUIDevice.shared.rotateDigitalCrown(delta: 0.6)
        pause(2)
        shot("player-menu-2")
        app.swipeDown()
        app.swipeDown()
        pause(1)
        let heart = app.buttons["menu-heart"].firstMatch
        for _ in 0..<4 where !(heart.exists && heart.isHittable && heart.frame.minY > 50 && heart.frame.maxY < app.frame.maxY - 8) { nudge(app) }
        if heart.exists {
          heart.tap()
          pause(0.7)
          shot("player-toast")
          // Back as it was, once the toast has gone.
          toastGone(app)
          if !(more.exists && more.isHittable) { app.tap() }
          if more.waitForExistence(timeout: 5) {
            more.tap()
            let again = app.buttons["menu-heart"].firstMatch
            XCTAssertTrue(again.waitForExistence(timeout: 5), "could not put the song's heart back")
            again.tap()
          }
          toastGone(app)
        }
      }
      let lost = launch("now-playing", intent: "play:album:\(library)", extra: ["SQUIRMY_LOST_OUTPUT": "Kitchen"])
      _ = lost.buttons["lostPlayHere"].waitForExistence(timeout: 30)
      pause(2.5)
      shot("player-lost")
      // The same device while the server still waits for it.
      let reconnecting = launch("now-playing", intent: "play:album:\(library)", extra: ["SQUIRMY_LOST_OUTPUT": "Kitchen|speaker|reconnecting"])
      _ = reconnecting.descendants(matching: .any)["playerTrouble"].firstMatch.waitForExistence(timeout: 30)
      pause(2.5)
      shot("player-reconnecting")
      for (name, hook) in [("player-always-on", "SQUIRMY_ALWAYS_ON"), ("player-volume", "SQUIRMY_SHOW_VOLUME")] {
        let app = launch("now-playing", extra: [hook: "1"])
        _ = app.buttons["playPause"].waitForExistence(timeout: 30)
        pause(3)
        shot(name)
      }
    }
    if wants("detail") {
      // A toast on a detail page takes its bottom row's place.
      let album = try server.albumId(titled: environment["SQUIRMY_LIBRARY_ALBUM"] ?? "Pale Fruit")
      let app = launch("album/\(album)", extra: ["SQUIRMY_SLOW_TOASTS": "1"])
      let more = app.buttons["pageMore"].firstMatch
      if more.waitForExistence(timeout: 30) {
        pause(2)
        shot("detail")
        more.tap()
        let heart = app.buttons["menu-heart"].firstMatch
        if heart.waitForExistence(timeout: 10) {
          heart.tap()
          pause(0.7)
          shot("detail-toast")
          // Back as it was, once the toast has gone and the "…" is back in its place.
          toastGone(app)
          _ = more.waitForExistence(timeout: 5)
          pause(0.5)
          more.tap()
          let again = app.buttons["menu-heart"].firstMatch
          XCTAssertTrue(again.waitForExistence(timeout: 10), "could not put the album's heart back")
          again.tap()
          toastGone(app)
        }
      }
    }
    if wants("toasts") {
      // Toasts at the foot of other screens: a download that would not fit, on an album's cover
      // page (the cover moves up for it), then one over a list of songs (the rows fade under it).
      let album = try server.albumId(titled: environment["SQUIRMY_SHOTS_ALBUM"] ?? "Afterglow Drive")
      let page = launch("album/\(album)", extra: ["SQUIRMY_SLOW_TOASTS": "1", "SQUIRMY_FREE_BYTES": "1000000"])
      let more = page.buttons["pageMore"].firstMatch
      if more.waitForExistence(timeout: 30) {
        pause(2)
        more.tap()
        if tapMenuItem(page, "download") {
          pause(0.25)
          shot("toast-noroom-moving")
          pause(1.2)
          shot("toast-noroom")
        }
      }
      let songs = launch("album/\(album)", extra: ["SQUIRMY_SLOW_TOASTS": "1", "SQUIRMY_DETAIL_PAGE": "1"])
      let row = songs.buttons["track-2"].firstMatch
      if row.waitForExistence(timeout: 30) {
        pause(1.5)
        row.press(forDuration: 1.2)
        if tapMenuItem(songs, "next") {
          pause(1)
          shot("toast-list")
        }
      }
    }
    if wants("settings") {
      let app = launch("settings")
      _ = app.descendants(matching: .any)["accountCard"].waitForExistence(timeout: 30)
      pause(2)
      shot("settings")
      for index in 1...4 {
        XCUIDevice.shared.rotateDigitalCrown(delta: 0.45)
        pause(1.5)
        shot("settings-\(index)")
      }
      let signOut = app.buttons["signOut"]
      for _ in 0..<6 where !(signOut.exists && signOut.isHittable) { app.swipeUp() }
      if signOut.exists {
        signOut.tap()
        pause(1.5)
        shot("settings-sign-out")
        let cancel = app.buttons.matching(NSPredicate(format: "label == 'Cancel'")).firstMatch
        if cancel.exists { cancel.tap() }
      }
    }
    if wants("onboarding") {
      let app = XCUIApplication()
      app.launchEnvironment = ["SQUIRMY_RESET": "1"]
      app.launchArguments = textSize + ["-onboarding.servers", "(\"\(environment["SQUIRMY_SERVER"] ?? "")\")"]
      app.launch()
      _ = app.buttons["signInWithCode"].waitForExistence(timeout: 30)
      pause(2)
      shot("onboarding")
      app.buttons["signInWithCode"].tap()
      pause(1.5)
      shot("onboarding-code-server")
      let getCode = app.buttons["pair"]
      if getCode.waitForExistence(timeout: 5) {
        getCode.tap()
        _ = app.staticTexts["pairingCode"].waitForExistence(timeout: 20)
        pause(2)
        shot("onboarding-code")
        XCUIDevice.shared.rotateDigitalCrown(delta: 0.8)
        pause(1.5)
        shot("onboarding-code-foot")
      }
      let manual = XCUIApplication()
      manual.launchArguments = textSize + ["-onboarding.servers", "(\"\(environment["SQUIRMY_SERVER"] ?? "")\")"]
      manual.launch()
      let manually = manual.buttons["signInManually"]
      for _ in 0..<3 where !(manually.waitForExistence(timeout: 10) && manually.isHittable) { manual.swipeUp() }
      if manually.exists {
        manually.tap()
        pause(1.5)
        shot("onboarding-password")
      }
      // Signed back in for whatever runs next.
      _ = launch("home")
      pause(5)
    }
  }

  // MARK: Helpers

  private var textSize: [String] {
    environment["SQUIRMY_SHOTS_TEXT"].map { ["-UIPreferredContentSizeCategoryName", $0] } ?? []
  }

  private func wants(_ part: String) -> Bool {
    guard let only = environment["SQUIRMY_SHOTS_ONLY"], !only.isEmpty else { return true }
    return only.split(separator: ",").contains { $0 == part }
  }

  @MainActor private func launch(_ route: String, intent: String? = nil, extra: [String: String] = [:]) -> XCUIApplication {
    let app = XCUIApplication()
    app.launchEnvironment = [
      "SQUIRMY_SERVER": environment["SQUIRMY_SERVER"] ?? "", "SQUIRMY_USERNAME": environment["SQUIRMY_USERNAME"] ?? "",
      "SQUIRMY_PASSWORD": environment["SQUIRMY_PASSWORD"] ?? "", "SQUIRMY_ROUTE": route,
    ].merging(extra) { $1 }
    if let intent { app.launchEnvironment["SQUIRMY_INTENT"] = intent }
    app.launchArguments = textSize
    app.launch()
    return app
  }

  @MainActor private func shot(_ name: String) {
    let data = XCUIScreen.main.screenshot().pngRepresentation
    try? data.write(to: folder.appendingPathComponent("\(prefix)\(name).png"))
  }

  private func pause(_ seconds: TimeInterval) {
    RunLoop.current.run(until: Date().addingTimeInterval(seconds))
  }

  /// Waits out a toast (they stay four times as long with `SQUIRMY_SLOW_TOASTS`).
  @MainActor private func toastGone(_ app: XCUIApplication) {
    let toast = app.descendants(matching: .any)["toast"].firstMatch
    let deadline = Date().addingTimeInterval(25)
    while toast.exists, Date() < deadline { pause(0.5) }
  }

  /// Scrolls a little further down: slowly and held at the end, so the list stops where the finger does.
  @MainActor private func nudge(_ app: XCUIApplication) {
    let from = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.65))
    let to = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.45))
    from.press(forDuration: 0.05, thenDragTo: to, withVelocity: 250, thenHoldForDuration: 0.2)
    pause(0.8)
  }

  /// Brings a menu item to the screen's middle with the crown, then taps it.
  @MainActor private func tapMenuItem(_ app: XCUIApplication, _ id: String) -> Bool {
    let item = app.buttons["menu-\(id)"].firstMatch
    guard item.waitForExistence(timeout: 5) else { return false }
    let middle = app.frame.midY
    var turn = 0.0
    for _ in 0..<12 {
      // The simulator turns the crown late: a turn can carry the item off the screen; turn back half as far.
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
    item.tap()
    return true
  }

  private var server: TestServer { TestServer.configured! }

  private func firstAlbum() throws -> String { try server.longestAlbum() }

  private func songId(_ title: String) throws -> String { try server.songId(titled: title) }
}
