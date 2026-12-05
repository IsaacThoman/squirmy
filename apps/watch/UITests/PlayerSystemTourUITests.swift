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
 * settings, player, onboarding), and `TEST_RUNNER_SQUIRMY_DEVICE=<name>` adds the output page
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
      _ = app.buttons["queue-upNext-0"].waitForExistence(timeout: 30)
      pause(2.5)
      shot("queue")
      XCUIDevice.shared.rotateDigitalCrown(delta: 0.5)
      pause(2)
      shot("queue-scrolled")
      let row = app.buttons["queue-upNext-1"]
      if row.waitForExistence(timeout: 5) {
        row.swipeLeft()
        pause(1)
        shot("queue-swipe")
        app.tap()
        pause(0.8)
      }
      XCUIDevice.shared.rotateDigitalCrown(delta: -2)
      pause(1.5)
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
          let watch = back.buttons["device-This Apple Watch"]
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
      for (name, hook) in [("player-always-on", "SQUIRMY_ALWAYS_ON"), ("player-volume", "SQUIRMY_SHOW_VOLUME")] {
        let app = launch("now-playing", extra: [hook: "1"])
        _ = app.buttons["playPause"].waitForExistence(timeout: 30)
        pause(3)
        shot(name)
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
      app.launchArguments = textSize + ["-onboarding.server", environment["SQUIRMY_SERVER"] ?? ""]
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
      manual.launchArguments = textSize + ["-onboarding.server", environment["SQUIRMY_SERVER"] ?? ""]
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

  private var base: String { (environment["SQUIRMY_SERVER"] ?? "").trimmingCharacters(in: CharacterSet(charactersIn: "/")) + "/api/v1" }

  private func firstAlbum() throws -> String {
    let page = try send("\(base)/library/albums?limit=20", nil, token: try token())
    let albums = try XCTUnwrap(page["items"] as? [[String: Any]])
    let album = albums.max { ($0["trackCount"] as? Int ?? 0) < ($1["trackCount"] as? Int ?? 0) }
    return try XCTUnwrap(album?["id"] as? String, "no albums")
  }

  private func songId(_ title: String) throws -> String {
    let query = title.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? title
    let results = try send("\(base)/search?q=\(query)&limit=5", nil, token: try token())
    let tracks = (results["library"] as? [String: Any])?["tracks"] as? [[String: Any]] ?? []
    return try XCTUnwrap((tracks.first { ($0["title"] as? String)?.hasPrefix(title) == true } ?? tracks.first)?["id"] as? String, "no song \(title)")
  }

  private func token() throws -> String {
    let login = try send("\(base)/auth/login", ["username": environment["SQUIRMY_USERNAME"] ?? "", "password": environment["SQUIRMY_PASSWORD"] ?? ""], token: nil)
    return try XCTUnwrap(login["token"] as? String, "no token")
  }

  private func send(_ url: String, _ body: [String: String]?, token: String?) throws -> [String: Any] {
    var request = URLRequest(url: try XCTUnwrap(URL(string: url)))
    if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
    if let body {
      request.httpMethod = "POST"
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
      request.httpBody = try JSONSerialization.data(withJSONObject: body)
    }
    var result: Result<Data, Error>?
    URLSession.shared.dataTask(with: request) { data, _, error in
      result = data.map { .success($0) } ?? .failure(error ?? URLError(.badServerResponse))
    }.resume()
    let deadline = Date().addingTimeInterval(15)
    while result == nil && Date() < deadline { pause(0.2) }
    let data = try XCTUnwrap(result, "\(url) never answered").get()
    return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
  }
}
