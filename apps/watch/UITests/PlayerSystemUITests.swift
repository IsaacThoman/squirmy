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

  /// A song removed from Up next comes back with the toast's Undo.
  @MainActor func testUndoesARemoval() throws {
    let album = try firstAlbum()
    let app = signedIn(route: "queue", intent: "play:album:\(album)")
    XCTAssertTrue(app.buttons["queue-current"].waitForExistence(timeout: 30), "no current song")
    pauseFromNowPlaying(app)
    // The first song after the playing one: in Next in queue when songs were queued by hand.
    let part = app.buttons["queue-manual-0"].waitForExistence(timeout: 10) ? "manual" : "upNext"
    let first = row(app, part, 0)
    XCTAssertTrue(first.exists, "no songs after the playing one")
    let removed = first.label
    first.swipeLeft()
    let remove = app.buttons["Remove"]
    XCTAssertTrue(remove.waitForExistence(timeout: 5), "no Remove swipe action")
    remove.tap()
    let slot = app.buttons["queue-\(part)-0"]
    XCTAssertTrue(waitUntil(10) { !slot.exists || slot.label != removed }, "the song stayed")
    let undo = app.buttons["toastAction"]
    XCTAssertTrue(undo.waitForExistence(timeout: 5), "no Undo on the toast")
    XCTAssertEqual(undo.label, "Undo")
    undo.tap()
    XCTAssertTrue(waitUntil(10) { slot.exists && slot.label == removed }, "Undo did not put \(removed) back")
  }

  /// A swipe to the right on a row is not a tap: the row's actions are on a swipe to the left, and
  /// the player stays on Up next with the same song playing.
  @MainActor func testSwipingRightDoesNotPlayARow() throws {
    let album = try firstAlbum()
    let app = signedIn(route: "queue", intent: "play:album:\(album)")
    XCTAssertTrue(app.buttons["queue-current"].waitForExistence(timeout: 30), "no current song")
    pauseFromNowPlaying(app)
    let playing = app.buttons["queue-current"].label
    let target = row(app, "upNext", 1)
    XCTAssertTrue(target.exists, "no second song")
    let label = target.label
    target.swipeRight()
    RunLoop.current.run(until: Date().addingTimeInterval(2.5))
    XCTAssertFalse(app.buttons["playPause"].exists && app.buttons["playPause"].isHittable, "a swipe to the right turned to Now Playing")
    XCTAssertEqual(app.buttons["queue-upNext-1"].label, label, "a swipe to the right played the row")
    for _ in 0..<6 where !app.buttons["queue-current"].isHittable && !app.buttons["toggle-shuffle"].isHittable {
      nudge(app, up: false)
    }
    XCTAssertEqual(app.buttons["queue-current"].label, playing, "the song playing changed")
  }

  /// Nor on the "…" menu's pills or the output page's devices: a swipe to the right leaves them be.
  @MainActor func testSwipingRightDoesNotChooseAMenuItemOrDevice() throws {
    let app = signedIn(route: "now-playing")
    let more = app.buttons["nowPlayingMore"].firstMatch
    XCTAssertTrue(more.waitForExistence(timeout: 30))
    if !more.isHittable { app.tap() }
    more.tap()
    let heart = app.buttons["menu-heart"].firstMatch
    XCTAssertTrue(heart.waitForExistence(timeout: 10), "no menu")
    heart.swipeRight()
    RunLoop.current.run(until: Date().addingTimeInterval(2))
    XCTAssertTrue(heart.exists && heart.isHittable, "a swipe to the right chose Save to library")
    XCTAssertFalse(app.descendants(matching: .any)["toast"].firstMatch.exists, "a swipe to the right chose Save to library")
    let output = app.buttons["menu-output"]
    output.tap()
    let watch = app.buttons["device-This Watch"]
    let current = app.descendants(matching: .any)["devices-current"]
    XCTAssertTrue(current.waitForExistence(timeout: 10), "no output page")
    let before = current.label
    let device = watch.exists ? watch : app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'device-'")).firstMatch
    guard device.waitForExistence(timeout: 5) else { return }
    device.swipeRight()
    RunLoop.current.run(until: Date().addingTimeInterval(3))
    XCTAssertFalse(app.descendants(matching: .any)["devices-moving"].exists, "a swipe to the right started a move")
    XCTAssertEqual(current.label, before, "a swipe to the right moved playback")
  }

  /// A song in History plays again from its row, and the player turns back to Now Playing.
  @MainActor func testPlaysASongAgainFromHistory() throws {
    let album = try firstAlbum()
    let app = signedIn(route: "queue", intent: "play:album:\(album)")
    XCTAssertTrue(app.buttons["queue-current"].waitForExistence(timeout: 30), "no current song")
    pauseFromNowPlaying(app)
    // Skip ahead in the album, so the songs before lie behind the one playing.
    let ahead = row(app, "upNext", 1)
    XCTAssertTrue(ahead.exists, "no third song")
    ahead.tap()
    let play = app.buttons["playPause"]
    XCTAssertTrue(waitUntil(10) { play.exists && play.isHittable }, "a row's tap did not turn to Now Playing")
    app.swipeUp()
    // The toolbar may list its button twice while the page settles.
    let history = app.buttons["queue-history"].firstMatch
    XCTAssertTrue(waitUntil(10) { history.exists && history.isHittable }, "no History button")
    history.tap()
    let earlier = app.buttons["queue-previous-0"].waitForExistence(timeout: 10) ? app.buttons["queue-previous-0"] : app.buttons["queue-history-0"]
    XCTAssertTrue(earlier.waitForExistence(timeout: 10), "nothing in History")
    let title = earlier.label.components(separatedBy: ",").first ?? earlier.label
    earlier.tap()
    XCTAssertTrue(waitUntil(10) { play.exists && play.isHittable }, "History stayed")
    XCTAssertTrue(waitUntil(15) { app.staticTexts["nowPlayingTitle"].label == title }, "playing \(app.staticTexts["nowPlayingTitle"].label), not \(title)")
  }

  /**
   * The Now Playing menu's first screen holds the frequent actions and ends with More; the rare
   * ones (Up next, which is the page under the player, Share, Block song…) are a step further.
   */
  @MainActor func testNowPlayingMenuNestsRareActions() throws {
    let album = try firstAlbum()
    let app = signedIn(route: "now-playing", intent: "play:album:\(album)")
    let more = app.buttons["nowPlayingMore"].firstMatch
    XCTAssertTrue(more.waitForExistence(timeout: 30))
    if !more.isHittable { app.tap() }
    more.tap()
    XCTAssertTrue(app.buttons["menu-output"].waitForExistence(timeout: 10), "no menu")
    XCTAssertTrue(waitUntil(10) { app.buttons["menu-more"].exists }, "no More")
    let first = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'menu-'")).allElementsBoundByIndex.map(\.identifier)
    XCTAssertLessThanOrEqual(first.count, 9, "\(first)")
    for rare in ["menu-queue", "menu-share", "menu-block", "menu-similar", "menu-radio"] {
      XCTAssertFalse(first.contains(rare), "\(rare) on the first screen: \(first)")
    }
    XCTAssertTrue(app.openMenuMore(), "More did not open")
    XCTAssertTrue(app.buttons["menu-queue"].waitForExistence(timeout: 5), "no Up next under More")
    for rare in ["menu-share", "menu-block"] {
      XCTAssertTrue(app.buttons[rare].exists, "no \(rare) under More")
    }
    // Back to the first screen, then Up next from More turns the player to its page.
    app.buttons["menu-queue"].tap()
    XCTAssertTrue(waitUntil(10) { app.buttons["queue-current"].exists && app.buttons["queue-current"].isHittable }, "Up next did not open")
  }

  /// The Now Playing menu pins the playing song's album when it is in the Library, and unpins it.
  @MainActor func testPinsThePlayingAlbum() throws {
    // In the demo library.
    let album = try server.albumId(titled: environment["SQUIRMY_LIBRARY_ALBUM"] ?? "Pale Fruit")
    let app = signedIn(route: "now-playing", intent: "play:album:\(album)")
    let more = app.buttons["nowPlayingMore"].firstMatch
    XCTAssertTrue(more.waitForExistence(timeout: 30))
    var labels: [String] = []
    for round in 0..<2 {
      let pin = app.buttons["menu-pin"]
      // Straight after the toast: the player rests no sooner than eight seconds after one, so
      // the button is there for the first tap.
      XCTAssertTrue(more.exists && more.isHittable, "the player rested under the toast")
      more.tap()
      XCTAssertTrue(app.buttons["menu-output"].waitForExistence(timeout: 10), "the tap after the toast did not open the menu")
      // Pin is a rare entry, under the menu's More.
      XCTAssertTrue(app.openMenuMore(), "no More on the Now Playing menu")
      // Short drags: the simulator turns the crown seconds late.
      // Clear of the close button and the clock, whose bar takes taps over it.
      for _ in 0..<12 where !(pin.exists && pin.isHittable && pin.frame.minY > 50 && pin.frame.maxY < app.frame.maxY - 20) {
        nudge(app, up: !pin.exists || pin.frame.minY > app.frame.midY)
      }
      XCTAssertTrue(pin.exists && pin.isHittable, "no Pin on the menu")
      labels.append(pin.label)
      if round == 0 {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = "menu-pin"
        shot.lifetime = .keepAlways
        add(shot)
      }
      pin.tap()
      XCTAssertTrue(app.descendants(matching: .any)["toast"].firstMatch.waitForExistence(timeout: 10), "no toast")
      toastGone(app)
    }
    // The second round undid the first.
    XCTAssertNotEqual(labels[0].hasPrefix("Unpin"), labels[1].hasPrefix("Unpin"), "\(labels)")
  }

  /// An album page's "…" menu offers the opposite of the heart change it just made, though the
  /// page has not reloaded, and making that change puts the album back as it was.
  @MainActor func testAlbumMenuKnowsItsHeartChanged() throws {
    let album = try server.albumId(titled: environment["SQUIRMY_LIBRARY_ALBUM"] ?? "Pale Fruit")
    let app = signedIn(route: "album/\(album)")
    let more = app.buttons["pageMore"].firstMatch
    XCTAssertTrue(more.waitForExistence(timeout: 30))
    var labels: [String] = []
    for _ in 0..<2 {
      XCTAssertTrue(waitUntil(10) { more.exists && more.isHittable }, "the page's … did not come back")
      more.tap()
      let heart = app.buttons["menu-heart"].firstMatch
      XCTAssertTrue(heart.waitForExistence(timeout: 10), "no heart on the album's menu")
      labels.append(heart.label)
      heart.tap()
      XCTAssertTrue(app.descendants(matching: .any)["toast"].firstMatch.waitForExistence(timeout: 10), "no toast")
      toastGone(app)
    }
    XCTAssertNotEqual(labels[0].hasPrefix("Save"), labels[1].hasPrefix("Save"), "the menu offered the same change twice: \(labels)")
  }

  /// The toggles, playing a song next, clearing the queue, removing a song and jumping to one.
  @MainActor func testQueue() throws {
    let album = try firstAlbum()
    let app = signedIn(route: "queue", intent: "play:album:\(album)")
    XCTAssertTrue(app.buttons["queue-current"].waitForExistence(timeout: 30), "no current song")
    pauseFromNowPlaying(app)
    // Songs left in "Next in queue" (the demo session starts with two) stay ahead of the album's: clear them first.
    let clearFirst = app.buttons["queue-clear-Next in queue"]
    if clearFirst.waitForExistence(timeout: 3) {
      clearFirst.tap()
      XCTAssertTrue(waitUntil(10) { !app.buttons["queue-manual-0"].exists }, "Clear left the queue")
    }
    XCTAssertTrue(app.buttons["queue-upNext-0"].waitForExistence(timeout: 20) || row(app, "upNext", 0).exists, "the album's songs never came")

    // Shuffle and Autoplay switch on and back off; Repeat goes all, one, off. They head the
    // list, which finding a row may have scrolled away from (on the small watches).
    for _ in 0..<3 where !(app.buttons["toggle-shuffle"].exists && app.buttons["toggle-shuffle"].isHittable) {
      app.swipeDown()
      RunLoop.current.run(until: Date().addingTimeInterval(0.8))
    }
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
    // Its toast offers Undo for a few seconds, over the rows at the top.
    toastGone(app)

    // Another plays a song next: it moves up to "Next in queue", which Clear empties.
    let third = row(app, "upNext", 2)
    let title = third.label
    third.swipeLeft()
    let playNext = app.buttons["Play next"]
    XCTAssertTrue(playNext.waitForExistence(timeout: 5), "no Play next swipe action")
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
    toastGone(app)

    // Tapping a song plays it and turns back to Now Playing.
    let first = row(app, "upNext", 0)
    let next = first.label.components(separatedBy: ",").first ?? first.label
    first.tap()
    let nowPlaying = app.staticTexts["nowPlayingTitle"]
    XCTAssertTrue(waitUntil(15) { app.buttons["playPause"].isHittable }, "Up next stayed")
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
      move(app, to: "This Watch")
      app = signedIn(route: "devices")
    }
    move(app, to: name)

    let back = signedIn(route: "devices")
    let there = back.descendants(matching: .any)["devices-current"]
    XCTAssertTrue(there.waitForExistence(timeout: 20))
    XCTAssertTrue(waitUntil(10) { there.label == "Playing on \(name)" }, there.label)
    // The volume sits below the device cards on small watches.
    let volume = back.descendants(matching: .any)["devices-volume"].firstMatch
    for _ in 0..<6 where !volume.isHittable { nudge(back, up: true) }
    XCTAssertTrue(volume.isHittable, "no volume for \(name)")

    for _ in 0..<6 where !back.buttons["device-This Watch"].isHittable { nudge(back, up: false) }
    move(back, to: "This Watch")
    let again = signedIn(route: "devices")
    let here = again.descendants(matching: .any)["devices-current"]
    XCTAssertTrue(here.waitForExistence(timeout: 20))
    XCTAssertFalse(here.label.contains(name), here.label)
  }

  /// A move started from Now Playing's menu lands back on Now Playing with its controls there: no toast takes their
  /// place (Now Playing names the device itself), and the play button can be pressed at once.
  @MainActor func testHandoffFromNowPlayingKeepsTheControls() throws {
    guard let name = environment["SQUIRMY_DEVICE"] else { throw XCTSkip("Set TEST_RUNNER_SQUIRMY_DEVICE to a device's name.") }
    let app = signedIn(route: "now-playing", intent: "resume")
    let more = app.buttons["nowPlayingMore"].firstMatch
    XCTAssertTrue(more.waitForExistence(timeout: 30))
    let toast = app.descendants(matching: .any)["toast"].firstMatch
    for target in [name, "This Watch"] {
      if !more.isHittable { app.tap() }
      XCTAssertTrue(waitUntil(10) { more.isHittable })
      more.tap()
      let output = app.buttons["menu-output"]
      XCTAssertTrue(output.waitForExistence(timeout: 10), "no menu")
      output.tap()
      XCTAssertTrue(app.descendants(matching: .any)["devices-current"].waitForExistence(timeout: 10), "no output page")
      // Already there ("Playing on …", "Current output, This Watch"): back to Now Playing.
      if app.descendants(matching: .any)["devices-current"].label.hasSuffix(target) {
        app.buttons.matching(NSPredicate(format: "label == 'Close'")).firstMatch.tap()
        continue
      }
      move(app, to: target)
      let play = app.buttons["playPause"]
      XCTAssertTrue(waitUntil(5) { play.exists && play.isHittable }, "no play button back on Now Playing")
      XCTAssertTrue(waitUntil(10) { more.value as? String == target }, "the output button says \(more.value ?? "nothing"), not \(target)")
      XCTAssertFalse(toast.exists, "a toast took the controls' place: \(toast.label)")
      RunLoop.current.run(until: Date().addingTimeInterval(1.5))
      XCTAssertFalse(toast.exists, "a toast took the controls' place: \(toast.label)")
      XCTAssertTrue(play.isHittable, "the play button went away")
    }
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
    let confirm = app.buttons.matching(NSPredicate(format: "label == 'Sign out' AND identifier != 'signOut'")).firstMatch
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
    app.launchArguments = ["-onboarding.servers", "(\"\(server)\")"]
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

    try approve(code)
    let home = app.buttons["Listen now"]
    let failure = app.staticTexts["signInError"]
    XCTAssertTrue(waitUntil(60) { home.exists || failure.exists }, "neither signed in nor refused")
    XCTAssertFalse(failure.exists, failure.exists ? failure.label : "")
    // The root opens at its top, its large title shown: Home sits below it, not under the clock.
    let row = app.buttons["root-home"]
    XCTAssertTrue(row.waitForExistence(timeout: 5))
    RunLoop.current.run(until: Date().addingTimeInterval(1))
    XCTAssertGreaterThan(row.frame.minY, app.frame.height * 0.3, "the root opened scrolled, its large title collapsed")
  }

  // MARK: Helpers

  private var server: TestServer { TestServer.configured! }

  private func firstAlbum() throws -> String { try server.longestAlbum() }

  private func songId(titled title: String) throws -> String { try server.songId(titled: title) }

  /// Approves a pairing code as the test account: signs in, finds the pairing, approves it.
  private func approve(_ code: String) throws {
    let token = try server.token()
    let pairing = try server.send("/auth/tv-pairing/lookup", ["code": code], token: token)
    let id = try XCTUnwrap(pairing["id"] as? String, "no pairing for \(code)")
    let approved = try server.send("/auth/tv-pairing/approve", ["id": id, "code": code], token: token)
    XCTAssertEqual(approved["ok"] as? Bool, true)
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

  /// Scrolls with short drags until `element` is clear of the toolbar and the screen's foot.
  @MainActor private func reveal(_ app: XCUIApplication, _ element: XCUIElement) {
    for _ in 0..<8 {
      let frame = element.frame
      if frame.minY > 56 && frame.maxY < app.frame.height - 8 { return }
      // Never up past the top of Up next: a drag there turns the player back to Now Playing.
      if frame.minY <= 56 && app.buttons["toggle-shuffle"].isHittable { return }
      nudge(app, up: frame.minY > 56)
    }
  }

  /**
   * Pauses, so the demo's short songs don't move the queue on while a test edits it: the
   * playing song's row turns to Now Playing, and a swipe up comes back to Up next.
   */
  @MainActor private func pauseFromNowPlaying(_ app: XCUIApplication) {
    let current = app.buttons["queue-current"]
    current.tap()
    let play = app.buttons["playPause"]
    XCTAssertTrue(waitUntil(10) { play.exists && play.isHittable }, "the playing song's row did not turn to Now Playing")
    if play.label == "Pause" { play.tap() }
    XCTAssertTrue(waitUntil(5) { play.label == "Play" }, "did not pause")
    app.swipeUp()
    XCTAssertTrue(waitUntil(10) { current.exists && current.isHittable }, "a swipe up did not come back to Up next")
  }

  /// Scrolls a little with a short drag (a third of the screen), up the list or back down it.
  @MainActor private func nudge(_ app: XCUIApplication, up: Bool) {
    let from = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: up ? 0.7 : 0.4))
    let to = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: up ? 0.4 : 0.7))
    // Slowly, and held at the end, so the list stops where the finger does instead of flinging past.
    from.press(forDuration: 0.05, thenDragTo: to, withVelocity: 250, thenHoldForDuration: 0.2)
    RunLoop.current.run(until: Date().addingTimeInterval(0.5))
  }

  /// Waits out a toast (one with Undo stays four and a half seconds).
  @MainActor private func toastGone(_ app: XCUIApplication) {
    let toast = app.descendants(matching: .any)["toast"].firstMatch
    XCTAssertTrue(waitUntil(10) { !toast.exists }, "the toast stayed")
  }

  /// The queue's parts, top to bottom.
  private static let queueParts = ["current", "manual", "upNext", "autoplay"]

  /// A queue row, scrolled into the upper middle of the screen with short drags.
  @MainActor private func row(_ app: XCUIApplication, _ part: String, _ index: Int) -> XCUIElement {
    let row = app.buttons["queue-\(part)-\(index)"]
    let place = (Self.queueParts.firstIndex(of: part) ?? 0, index)
    for _ in 0..<14 {
      if row.exists && row.isHittable && row.frame.minY > 50 && row.frame.midY < app.frame.height * 0.75 { return row }
      let above: Bool
      if row.exists {
        above = row.frame.minY <= 50
      } else {
        // The list draws rows near the screen only: the row is above when every row drawn comes after it.
        let drawn = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'queue-'")).allElementsBoundByIndex
          .compactMap { Self.queuePlace($0.identifier) }
        above = drawn.min(by: <).map { $0 > place } ?? false
      }
      if above {
        // Not past the top: there a drag turns the player back to Now Playing.
        if app.buttons["toggle-shuffle"].isHittable { break }
        nudge(app, up: false)
      } else {
        nudge(app, up: true)
      }
    }
    return row
  }

  /// A queue row's place from its identifier (`queue-upNext-3`), or nil for anything else.
  private static func queuePlace(_ identifier: String) -> (Int, Int)? {
    let parts = identifier.split(separator: "-").map(String.init)
    if parts == ["queue", "current"] { return (0, 0) }
    guard parts.count == 3, let part = queueParts.firstIndex(of: parts[1]), let index = Int(parts[2]) else { return nil }
    return (part, index)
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
