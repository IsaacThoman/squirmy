import XCTest

/**
 * Playing Next, the output page, lyrics, settings and signing in with a pairing code, against a
 * test server with the demo library, given as for `SmokeUITests`:
 *
 * ```sh
 * TEST_RUNNER_SQUIRMY_SERVER=http://127.0.0.1:4710 TEST_RUNNER_SQUIRMY_USERNAME=demo \
 * TEST_RUNNER_SQUIRMY_PASSWORD=… xcodebuild test -only-testing:SquirmyWatchUITests/PlayerSystemUITests …
 * ```
 *
 * `TEST_RUNNER_SQUIRMY_DEVICE=<name>` names a Squirmy Connect device for the transfer test (the
 * demo stack's `second-device.mjs --tv` is "Living Room TV"). The tests start what they need
 * playing through the DEBUG `SQUIRMY_INTENT` hook, as Siri would, so they play out loud: the demo
 * library's songs are quiet tones.
 */
final class PlayerSystemUITests: XCTestCase {
  private let environment = ProcessInfo.processInfo.environment
  /// The demo library's song Pale Fruit has lyrics timed word by word.
  private var lyricsSongTitle: String { environment["SQUIRMY_LYRICS_SONG"] ?? "Pale Fruit" }

  override func setUpWithError() throws {
    continueAfterFailure = false
    guard environment["SQUIRMY_SERVER"] != nil, environment["SQUIRMY_USERNAME"] != nil, environment["SQUIRMY_PASSWORD"] != nil else {
      throw XCTSkip("Set TEST_RUNNER_SQUIRMY_SERVER, _USERNAME and _PASSWORD to run against a server.")
    }
  }

  // MARK: Playing Next

  /// The toggles, playing a song next, clearing the queue, removing a song and jumping to one.
  @MainActor func testQueue() throws {
    let album = try firstAlbum()
    let app = signedIn(route: "queue", intent: "play:album:\(album)")
    XCTAssertTrue(app.buttons["queue-current"].waitForExistence(timeout: 30), "no current song")
    XCTAssertTrue(app.buttons["queue-upNext-0"].waitForExistence(timeout: 20), "the album's songs never came")

    // Shuffle and Autoplay switch on and back off; Repeat goes all, one, off.
    for id in ["toggle-shuffle", "toggle-autoplay"] {
      let toggle = app.buttons[id]
      let before = toggle.value as? String
      toggle.tap()
      XCTAssertTrue(waitUntil(5) { toggle.value as? String != before }, "\(id) did not switch")
      toggle.tap()
      XCTAssertTrue(waitUntil(5) { toggle.value as? String == before }, "\(id) did not switch back")
    }
    let repeatToggle = app.buttons["toggle-repeat"]
    var seen: [String] = []
    for _ in 0..<3 {
      repeatToggle.tap()
      RunLoop.current.run(until: Date().addingTimeInterval(0.6))
      seen.append(repeatToggle.value as? String ?? "")
    }
    XCTAssertEqual(Set(seen).count, 3, "repeat should step through three states: \(seen)")
    XCTAssertEqual(seen.last, "Off")

    // A swipe removes a song.
    let second = row(app, "upNext", 1)
    let removed = second.label
    second.swipeLeft()
    let remove = app.buttons["Remove"]
    XCTAssertTrue(remove.waitForExistence(timeout: 5), "no Remove swipe action")
    remove.tap()
    XCTAssertTrue(waitUntil(10) { app.buttons["queue-upNext-1"].label != removed }, "the song stayed")

    // Another plays a song next: it moves up to "Next in queue", which Clear empties.
    let third = row(app, "upNext", 2)
    let title = third.label
    third.swipeRight()
    let playNext = app.buttons["Play Next"]
    XCTAssertTrue(playNext.waitForExistence(timeout: 5), "no Play Next swipe action")
    playNext.tap()
    let queued = row(app, "manual", 0)
    XCTAssertTrue(queued.waitForExistence(timeout: 10), "the song did not move up")
    XCTAssertTrue(queued.label.hasPrefix(title.components(separatedBy: ",").first ?? title))
    let clear = app.buttons["queue-clear-Next in queue"]
    XCTAssertTrue(clear.waitForExistence(timeout: 5))
    reveal(app, clear)
    clear.tap()
    XCTAssertTrue(waitUntil(10) { !app.buttons["queue-manual-0"].exists }, "Clear left the queue")
    XCTAssertTrue(app.buttons["queue-current"].exists || app.buttons["queue-upNext-0"].exists, "Clear left Playing Next")

    // Tapping a song plays it and closes the sheet.
    let first = row(app, "upNext", 0)
    let next = first.label.components(separatedBy: ",").first ?? first.label
    first.tap()
    let nowPlaying = app.staticTexts["nowPlayingTitle"]
    XCTAssertTrue(nowPlaying.waitForExistence(timeout: 15), "the sheet stayed")
    XCTAssertTrue(waitUntil(15) { nowPlaying.label == next }, "playing \(nowPlaying.label), not \(next)")
  }

  // MARK: Output

  /// Hands playback to a Connect device, then back to the watch.
  @MainActor func testTransfer() throws {
    guard let name = environment["SQUIRMY_DEVICE"] else { throw XCTSkip("Set TEST_RUNNER_SQUIRMY_DEVICE to a device's name.") }
    var app = signedIn(route: "devices", intent: "resume")
    let start = app.descendants(matching: .any)["devices-current"]
    XCTAssertTrue(start.waitForExistence(timeout: 30))
    // Start from the watch.
    if start.label == "Playing on \(name)" {
      move(app, to: "This Apple Watch")
      app = signedIn(route: "devices")
    }
    move(app, to: name)

    let back = signedIn(route: "devices")
    let there = back.descendants(matching: .any)["devices-current"]
    XCTAssertTrue(there.waitForExistence(timeout: 20))
    XCTAssertTrue(waitUntil(10) { there.label == "Playing on \(name)" }, there.label)
    // The device's volume shows while it plays.
    XCTAssertTrue(back.descendants(matching: .any)["devices-volume"].exists, "no volume for \(name)")

    move(back, to: "This Apple Watch")
    let again = signedIn(route: "devices")
    let here = again.descendants(matching: .any)["devices-current"]
    XCTAssertTrue(here.waitForExistence(timeout: 20))
    XCTAssertFalse(here.label.contains(name), here.label)
  }

  // MARK: Lyrics

  /// The sung line follows the song; tapping a line plays from it; scrolling stops following
  /// until Now brings it back.
  @MainActor func testLyrics() throws {
    let song = try songId(titled: lyricsSongTitle)
    let app = signedIn(route: "lyrics", intent: "play:song:\(song)")
    let first = app.buttons["lyrics-line-0"]
    XCTAssertTrue(first.waitForExistence(timeout: 30), "no synced lyrics")
    let sung = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'lyrics-line-' AND selected == true")).firstMatch
    XCTAssertTrue(sung.waitForExistence(timeout: 30), "no line is sung")

    // Two lines on from the one sung.
    let sungIndex = Int(sung.identifier.replacingOccurrences(of: "lyrics-line-", with: "")) ?? 0
    let target = app.buttons["lyrics-line-\(sungIndex + 2)"]
    XCTAssertTrue(target.waitForExistence(timeout: 5), "no line after \(sung.identifier)")
    target.tap()
    XCTAssertTrue(waitUntil(8) { target.isSelected }, "tapping a line did not play from it")

    // A drag (the simulator delivers crown turns seconds late; both scroll the same way).
    app.swipeDown()
    let now = app.buttons["lyrics-now"]
    XCTAssertTrue(now.waitForExistence(timeout: 5), "scrolling did not stop following")
    now.tap()
    XCTAssertTrue(waitUntil(5) { !now.exists }, "Now stayed up")
  }

  // MARK: Settings

  /// A setting changes and saves; signing out asks first and lands on the welcome screen.
  @MainActor func testSettings() throws {
    let app = signedIn(route: "settings")
    XCTAssertTrue(app.descendants(matching: .any)["accountCard"].waitForExistence(timeout: 30))
    let autoOpen = app.switches["setting-autoOpen"]
    XCTAssertTrue(autoOpen.waitForExistence(timeout: 10))
    let before = autoOpen.value as? String
    autoOpen.tap()
    XCTAssertTrue(waitUntil(5) { autoOpen.value as? String != before })
    autoOpen.tap()
    XCTAssertTrue(waitUntil(5) { autoOpen.value as? String == before })

    let signOut = app.buttons["signOut"]
    for _ in 0..<10 where !(signOut.exists && signOut.isHittable) { app.swipeUp() }
    signOut.tap()
    // The dialog's buttons go by their names on watchOS.
    XCTAssertTrue(app.staticTexts["Sign out of Squirmy?"].waitForExistence(timeout: 5), "signing out did not ask first")
    let confirm = app.buttons.matching(NSPredicate(format: "label == 'Sign Out' AND identifier != 'signOut'")).firstMatch
    XCTAssertTrue(confirm.waitForExistence(timeout: 5))
    confirm.tap()
    XCTAssertTrue(app.buttons["signInWithCode"].waitForExistence(timeout: 15), "not signed out")
  }

  // MARK: Signing in

  /// "Use a Code": the watch shows a code, the account approves it over the API (as the
  /// iPhone or the web app would), and the watch signs in.
  @MainActor func testSignsInWithAPairingCode() throws {
    let server = environment["SQUIRMY_SERVER"]!
    let app = XCUIApplication()
    app.launchEnvironment = ["SQUIRMY_RESET": "1"]
    // The server field remembers the last address; the argument domain fills it.
    app.launchArguments = ["-onboarding.server", server]
    app.launch()
    let useCode = app.buttons["signInWithCode"]
    XCTAssertTrue(useCode.waitForExistence(timeout: 30))
    useCode.tap()
    let getCode = app.buttons["pair"]
    XCTAssertTrue(getCode.waitForExistence(timeout: 10))
    getCode.tap()
    let codeText = app.staticTexts["pairingCode"]
    XCTAssertTrue(codeText.waitForExistence(timeout: 20), "no code")
    // Read out a character at a time: "A B C D - E F G H".
    let code = codeText.label.replacingOccurrences(of: " ", with: "")
    XCTAssertTrue(code.count >= 8, code)

    try approve(code, on: server)
    let home = app.buttons["Home"]
    let failure = app.staticTexts["signInError"]
    XCTAssertTrue(waitUntil(60) { home.exists || failure.exists }, "neither signed in nor refused")
    XCTAssertFalse(failure.exists, failure.exists ? failure.label : "")
  }

  // MARK: Helpers

  private var base: String { environment["SQUIRMY_SERVER"]!.trimmingCharacters(in: CharacterSet(charactersIn: "/")) + "/api/v1" }

  /// A session token for the test account.
  private func token() throws -> String {
    let login = try send("\(base)/auth/login", ["username": environment["SQUIRMY_USERNAME"]!, "password": environment["SQUIRMY_PASSWORD"]!], token: nil)
    return try XCTUnwrap(login["token"] as? String, "no token")
  }

  /// The library's first album with a few songs, to fill the queue.
  private func firstAlbum() throws -> String {
    let page = try send("\(base)/library/albums?limit=20", nil, token: try token())
    let albums = try XCTUnwrap(page["items"] as? [[String: Any]])
    // The longest, so the queue outlasts the test (the demo songs are short).
    let album = albums.max { ($0["trackCount"] as? Int ?? 0) < ($1["trackCount"] as? Int ?? 0) }
    return try XCTUnwrap(album?["id"] as? String, "no albums")
  }

  /// A song's id, found by searching the library.
  private func songId(titled title: String) throws -> String {
    let query = title.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? title
    let results = try send("\(base)/search?q=\(query)&limit=5", nil, token: try token())
    let tracks = (results["library"] as? [String: Any])?["tracks"] as? [[String: Any]] ?? []
    return try XCTUnwrap((tracks.first { $0["title"] as? String == title } ?? tracks.first)?["id"] as? String, "no song \(title)")
  }

  /// Approves a pairing code as the test account: signs in, finds the pairing, approves it.
  private func approve(_ code: String, on server: String) throws {
    let token = try token()
    let pairing = try send("\(base)/auth/tv-pairing/lookup", ["code": code], token: token)
    let id = try XCTUnwrap(pairing["id"] as? String, "no pairing for \(code)")
    let approved = try send("\(base)/auth/tv-pairing/approve", ["id": id, "code": code], token: token)
    XCTAssertEqual(approved["ok"] as? Bool, true)
  }

  /// POSTs `body` as JSON, or GETs when it is nil, and decodes the JSON answer.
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
    XCTAssertTrue(waitUntil(15) { result != nil }, "\(url) never answered")
    let data = try XCTUnwrap(result).get()
    return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any], String(decoding: data, as: UTF8.self))
  }

  /// Taps a device's card on the output page; the page closes once playback is there.
  @MainActor private func move(_ app: XCUIApplication, to name: String) {
    let card = app.buttons["device-\(name)"]
    // The cards page vertically under the current output.
    for _ in 0..<4 where !(card.waitForExistence(timeout: 5) && card.isHittable) { app.swipeUp() }
    XCTAssertTrue(card.exists, "no card for \(name)")
    card.tap()
    XCTAssertTrue(waitUntil(20) { !app.descendants(matching: .any)["devices"].exists }, "never arrived on \(name)")
  }

  /// Scrolls with the crown until `element` is clear of the toolbar and the screen's foot.
  @MainActor private func reveal(_ app: XCUIApplication, _ element: XCUIElement) {
    for _ in 0..<8 {
      let frame = element.frame
      if frame.minY > 56 && frame.maxY < app.frame.height - 8 { return }
      XCUIDevice.shared.rotateDigitalCrown(delta: frame.minY <= 56 ? -0.15 : 0.15)
      RunLoop.current.run(until: Date().addingTimeInterval(0.4))
    }
  }

  /// A queue row, scrolled into the middle of the screen with the crown.
  @MainActor private func row(_ app: XCUIApplication, _ part: String, _ index: Int) -> XCUIElement {
    let row = app.buttons["queue-\(part)-\(index)"]
    let screen = app.frame.height
    if row.exists && row.isHittable && row.frame.minY > 50 && row.frame.maxY < screen - 10 { return row }
    // The list draws rows near the screen only: look above first (the parts higher up), then below.
    for _ in 0..<6 where !row.exists {
      XCUIDevice.shared.rotateDigitalCrown(delta: -0.4)
    }
    for _ in 0..<10 {
      if row.exists && row.isHittable && row.frame.midY < app.frame.height * 0.75 && row.frame.minY > 50 { break }
      let down = !row.exists || row.frame.midY >= app.frame.height * 0.75
      XCUIDevice.shared.rotateDigitalCrown(delta: down ? 0.2 : -0.2)
      RunLoop.current.run(until: Date().addingTimeInterval(0.5))
    }
    return row
  }

  /// Launches signed in through the DEBUG hooks, on `route`, running an intent first when given.
  @MainActor private func signedIn(route: String, intent: String? = nil) -> XCUIApplication {
    let app = XCUIApplication()
    app.launchEnvironment = [
      "SQUIRMY_SERVER": environment["SQUIRMY_SERVER"]!, "SQUIRMY_USERNAME": environment["SQUIRMY_USERNAME"]!,
      "SQUIRMY_PASSWORD": environment["SQUIRMY_PASSWORD"]!, "SQUIRMY_ROUTE": route,
    ]
    if let intent { app.launchEnvironment["SQUIRMY_INTENT"] = intent }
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
