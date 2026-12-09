import XCTest

final class HandoffUITests: XCTestCase {
  private let environment = ProcessInfo.processInfo.environment

  override func setUp() {
    continueAfterFailure = false
  }

  @MainActor func testRejectedHandoffKeepsThePickerOpen() throws {
    try verifyFailure("A Receiver Rejects", message: "couldn’t start playback")
  }

  @MainActor func testStalledHandoffShowsProgressAndCanBeRetried() throws {
    try verifyFailure("B Receiver Stalls", message: "took too long", captureProgress: true)
  }

  @MainActor func testReceiverKilledDuringHandoffKeepsTheSource() throws {
    try verifyFailure("C Receiver Quits", message: "is unavailable")
  }

  /// The song ends on the source while a receiver that takes a few seconds gets ready: the
  /// handoff follows it to the next song and completes there, the source playing on meanwhile.
  @MainActor func testHandoffFollowsTheSongWhenItEndsDuringPreparation() throws {
    let target = "D Receiver Slow"
    let (app, _, source) = try launchPicker()
    let server = try XCTUnwrap(TestServer.configured)
    let token = try server.token()
    let receiver = app.buttons["device-\(target)"]
    reveal(receiver)
    // Within the last few seconds of a song (they are 30–90 s long in the demo library).
    var before = try confirmedPlayback(server, token: token)
    let deadline = Date().addingTimeInterval(100)
    while before.duration - before.position > 3500 || before.duration - before.position < 1500 {
      XCTAssertLessThan(Date(), deadline, "never near the end of a song")
      RunLoop.current.run(until: Date().addingTimeInterval(0.25))
      before = try confirmedPlayback(server, token: token)
    }
    let engine = try sourceSample()
    receiver.tap()
    XCTAssertTrue(app.descendants(matching: .any)["devices-moving"].firstMatch.waitForExistence(timeout: 4))
    shot("connect-song-ends")
    // The song changes on the source while the receiver is still getting ready.
    var during = try confirmedPlayback(server, token: token)
    while during.entry == before.entry {
      RunLoop.current.run(until: Date().addingTimeInterval(0.25))
      during = try confirmedPlayback(server, token: token)
    }
    XCTAssertEqual(during.output, before.output, "the source stopped being the output before the receiver was ready")
    try assertSourcePlaying(since: engine)
    let moved = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: app.descendants(matching: .any)["devices-moving"].firstMatch)
    XCTAssertEqual(XCTWaiter.wait(for: [moved], timeout: 26), .completed)
    XCTAssertFalse(app.buttons["devices-retry"].exists, "the handoff failed")
    let devices = try XCTUnwrap(server.send("/me/devices", nil, token: token)["items"] as? [[String: Any]])
    let slow = try XCTUnwrap(devices.first { $0["name"] as? String == target }?["id"] as? String)
    let after = try confirmedPlayback(server, token: token)
    XCTAssertEqual(after.output, slow)
    XCTAssertNotEqual(after.entry, before.entry)
    shot("connect-followed-song")

    // Back to the source for the other tests (the move closed the output page: open it again).
    app.launch()
    let home = app.buttons["device-\(source)"]
    XCTAssertTrue(home.waitForExistence(timeout: 20))
    reveal(home)
    home.tap()
    let tv = try XCTUnwrap(devices.first { $0["name"] as? String == source }?["id"] as? String)
    let moveBack = Date().addingTimeInterval(30)
    while try confirmedPlayback(server, token: token).output != tv, Date() < moveBack {
      RunLoop.current.run(until: Date().addingTimeInterval(0.5))
    }
    XCTAssertEqual(try confirmedPlayback(server, token: token).output, tv, "playback did not move back to \(source)")
  }

  @MainActor func testCanCancelAStalledHandoff() throws {
    let (app, output, source) = try launchPicker()
    let before = try sourceSample()
    let receiver = app.buttons["device-B Receiver Stalls"]
    reveal(receiver)
    receiver.tap()
    let cancel = app.buttons["devices-cancel"]
    XCTAssertTrue(cancel.waitForExistence(timeout: 5))
    // The page scrolls to put the progress at the top as it appears: until that settles the
    // button can have no frame yet, and asking whether it is hittable then fails the test.
    settle(cancel)
    for _ in 0..<4 where !cancel.isHittable {
      XCUIDevice.shared.rotateDigitalCrown(delta: 0.12)
      RunLoop.current.run(until: Date().addingTimeInterval(0.2))
    }
    XCTAssertTrue(cancel.isHittable)
    cancel.tap()
    let cancelled = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: cancel)
    XCTAssertEqual(XCTWaiter.wait(for: [cancelled], timeout: 5), .completed)
    XCTAssertFalse(app.buttons["devices-retry"].exists)
    XCTAssertEqual(output.label, "Playing on \(source)")
    try assertSourcePlaying(since: before)
  }

  @MainActor func testRemoteVolumeUsesTheCrown() throws {
    guard environment["SQUIRMY_TEST_CROWN"] == "1" else {
      throw XCTSkip("Set TEST_RUNNER_SQUIRMY_TEST_CROWN=1 with a single remote output playing.")
    }
    // Low, whatever an earlier run left.
    let server = try XCTUnwrap(TestServer.configured)
    _ = try server.send("/me/session/command", ["type": "volume", "value": 0.2], token: try server.token())
    let (app, _, _) = try launchPicker()
    let volume = app.descendants(matching: .any)["devices-volume"].firstMatch
    // Dragged into the middle of the screen rather than scrolled with the crown, whose turns the
    // simulator delivers late: one arriving after the tap would move the row under it. Tap only once
    // it has stopped: a moving row takes the tap on its minus button.
    centre(app, volume)
    settle(volume, still: 1)
    // A tap on the bar (clear of the minus button, which would not give the row the crown) sets a
    // level low enough to measure a half turn without hitting the upper limit.
    volume.coordinate(withNormalizedOffset: CGVector(dx: 0.35, dy: 0.5)).tap()
    let starting = try steadyPercent(volume)
    XCTAssertTrue((10...40).contains(starting), "Slider read \(starting)%")
    XCUIDevice.shared.rotateDigitalCrown(delta: 0.5)
    let ending = try steadyPercent(volume)
    print("Connect crown: half turn from \(starting)% to \(ending)%")
    // The simulator's crown varies by ten points or more from run to run, on every size.
    XCTAssertTrue((38...80).contains(ending - starting), "Expected about half the range")
    shot("remote-volume")

    // Once the crown has gone back to the page, the minus button hands it to the row again: a turn after it
    // lowers the level rather than scrolling the page.
    RunLoop.current.run(until: Date().addingTimeInterval(3.5))
    let place = volume.frame
    volume.coordinate(withNormalizedOffset: CGVector(dx: 0.07, dy: 0.5)).tap()
    let stepped = try steadyPercent(volume)
    XCTAssertLessThanOrEqual(abs(stepped - max(0, ending - 10)), 1, "the minus button did not step \(ending)% down: \(stepped)%")
    XCUIDevice.shared.rotateDigitalCrown(delta: -0.5)
    let lowered = try steadyPercent(volume)
    print("Connect crown after minus: half turn from \(stepped)% to \(lowered)%")
    XCTAssertLessThanOrEqual(lowered, max(0, stepped - 25), "the crown did not turn the volume after the minus button")
    XCTAssertEqual(volume.frame.minY, place.minY, accuracy: 2, "the crown scrolled the page")
  }

  /// The level once it stops changing (the simulator delivers crown turns late, a few at a time).
  @MainActor private func steadyPercent(_ element: XCUIElement) throws -> Int {
    var last = try percent(element)
    var still = Date()
    let deadline = Date().addingTimeInterval(10)
    while Date() < deadline, Date().timeIntervalSince(still) < 2 {
      RunLoop.current.run(until: Date().addingTimeInterval(0.25))
      let now = try percent(element)
      if now != last { (last, still) = (now, Date()) }
    }
    return last
  }

  @MainActor private func percent(_ element: XCUIElement) throws -> Int {
    let value = try XCTUnwrap(element.value as? String)
    return try XCTUnwrap(Int(value.split(separator: " ").first ?? ""))
  }

  @MainActor func testDisconnectedOutputRequiresAnExplicitChoice() throws {
    guard let drop = environment["SQUIRMY_HANDOFF_DROP_FILE"] else {
      throw XCTSkip("Set TEST_RUNNER_SQUIRMY_HANDOFF_DROP_FILE for the playing source fixture.")
    }
    let (app, _, source) = try launchPicker()
    let server = try XCTUnwrap(TestServer.configured)
    let token = try server.token()
    let before = try confirmedPlayback(server, token: token)
    try Data().write(to: URL(fileURLWithPath: drop), options: .atomic)
    // While the server waits for it (its grace period), the source is reconnecting: no choices yet.
    let reconnecting = app.descendants(matching: .any)["devices-reconnecting"].firstMatch
    XCTAssertTrue(reconnecting.waitForExistence(timeout: 8), "no Reconnecting while the server waits for the source")
    XCTAssertEqual(reconnecting.label, "Reconnecting to \(source)")
    XCTAssertFalse(app.buttons["devices-reconnect"].exists, "the choices came before the server let the source go")
    shot("source-reconnecting")
    let state = try XCTUnwrap(server.send("/me/session", nil, token: token)["state"] as? [String: Any])
    XCTAssertEqual(state["activeDeviceId"] as? String, before.output)
    XCTAssertEqual(state["stalled"] as? Bool, true)
    // The server pauses when the source's grace expires: then the watch says it is gone and
    // waits for an explicit output choice.
    let deadline = Date().addingTimeInterval(25)
    var stillActive = true
    while stillActive && Date() < deadline {
      RunLoop.current.run(until: Date().addingTimeInterval(1))
      let snapshot = try server.send("/me/session", nil, token: token)
      stillActive = (snapshot["state"] as? [String: Any])?["activeDeviceId"] as? String != nil
    }
    XCTAssertFalse(stillActive)
    let notice = app.staticTexts["devices-disconnected"]
    XCTAssertTrue(notice.waitForExistence(timeout: 10))
    XCTAssertEqual(notice.label, "\(source) disconnected")
    XCTAssertTrue(app.buttons["devices-reconnect"].waitForExistence(timeout: 5))
    let play = app.buttons["devices-play-here"]
    XCTAssertTrue(play.exists)
    shot("source-disconnected")
    reveal(play)
    play.tap()
    let active = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"),
                                           object: app.descendants(matching: .any)["devices"].firstMatch)
    XCTAssertEqual(XCTWaiter.wait(for: [active], timeout: 16), .completed)
    let after = try confirmedPlayback(server, token: token)
    XCTAssertNotEqual(after.output, before.output)
  }

  /// The lost device's other choice. Try again while it is still gone says so and keeps the
  /// choice open; once it is back, Try again hands playback to it and it plays. The source
  /// fixture drops on `SQUIRMY_HANDOFF_DROP_FILE`; the harness restarts it (same name, so the
  /// same device) when the test writes `SQUIRMY_HANDOFF_REVIVE_FILE`.
  @MainActor func testDisconnectedOutputCanBeTriedAgain() throws {
    guard let drop = environment["SQUIRMY_HANDOFF_DROP_FILE"],
          let revive = environment["SQUIRMY_HANDOFF_REVIVE_FILE"] else {
      throw XCTSkip("Set TEST_RUNNER_SQUIRMY_HANDOFF_DROP_FILE and _REVIVE_FILE with a harness that restarts the source.")
    }
    let (app, _, source) = try launchPicker()
    let server = try XCTUnwrap(TestServer.configured)
    let token = try server.token()
    let before = try confirmedPlayback(server, token: token)
    try Data().write(to: URL(fileURLWithPath: drop), options: .atomic)
    XCTAssertTrue(app.descendants(matching: .any)["devices-reconnecting"].firstMatch.waitForExistence(timeout: 8), "no Reconnecting")
    // The choices come once the server lets the source go.
    let notice = app.staticTexts["devices-disconnected"]
    XCTAssertTrue(notice.waitForExistence(timeout: 35))
    XCTAssertEqual(notice.label, "\(source) disconnected")
    let reconnect = app.buttons["devices-reconnect"]
    XCTAssertTrue(reconnect.waitForExistence(timeout: 5))
    shot("lost-disconnected")
    reveal(reconnect)
    reconnect.tap()
    let failure = app.staticTexts["devices-failure"]
    XCTAssertTrue(failure.waitForExistence(timeout: 20))
    XCTAssertTrue(failure.label.contains("\(source) is unavailable"), failure.label)
    XCTAssertEqual(notice.label, "\(source) disconnected")
    shot("lost-try-again-still-gone")
    // Back within the server's grace, the device would take playback again by itself: wait it out,
    // as when a TV stays off for a while, so Try again is what brings it back.
    try waitForGraceToExpire(server: server, token: token)
    try Data().write(to: URL(fileURLWithPath: revive), options: .atomic)
    try waitForDevice(before.output, server: server, token: token)
    let retry = app.buttons["devices-retry"]
    XCTAssertTrue(retry.waitForExistence(timeout: 5))
    reveal(retry)
    retry.tap()
    let closed = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"),
                                           object: app.descendants(matching: .any)["devices"].firstMatch)
    XCTAssertEqual(XCTWaiter.wait(for: [closed], timeout: 20), .completed)
    shot("lost-try-again-back")
    RunLoop.current.run(until: Date().addingTimeInterval(2))
    let after = try confirmedPlayback(server, token: token)
    XCTAssertEqual(after.output, before.output)
  }

  /// The same on Now Playing, where the lost device's choices take the transport's place:
  /// Try again while it is gone, Try again once it is back, then (lost again) Play here.
  @MainActor func testLostDeviceOnNowPlayingOffersBothChoices() throws {
    guard environment["SQUIRMY_HANDOFF"] == "1", let drop = environment["SQUIRMY_HANDOFF_DROP_FILE"],
          let revive = environment["SQUIRMY_HANDOFF_REVIVE_FILE"] else {
      throw XCTSkip("Set TEST_RUNNER_SQUIRMY_HANDOFF=1, _HANDOFF_DROP_FILE and _REVIVE_FILE with a harness that restarts the source.")
    }
    let source = try XCTUnwrap(environment["SQUIRMY_DEVICE"])
    let server = try XCTUnwrap(TestServer.configured)
    let token = try server.token()
    let app = XCUIApplication()
    app.launchEnvironment = [
      "SQUIRMY_SERVER": try XCTUnwrap(environment["SQUIRMY_SERVER"]),
      "SQUIRMY_USERNAME": try XCTUnwrap(environment["SQUIRMY_USERNAME"]),
      "SQUIRMY_PASSWORD": try XCTUnwrap(environment["SQUIRMY_PASSWORD"]),
      "SQUIRMY_ROUTE": "now-playing",
    ]
    if let text = environment["SQUIRMY_SHOTS_TEXT"] {
      app.launchArguments = ["-UIPreferredContentSizeCategoryName", text]
    }
    app.launch()
    // The output button always names the device; the chip says so too where it fits (it gives
    // way on 40 mm, and at accessibility sizes).
    let more = app.buttons["nowPlayingMore"].firstMatch
    let status = app.descendants(matching: .any)["playerStatus"].firstMatch
    func assertOnSource(_ timeout: TimeInterval) {
      let deadline = Date().addingTimeInterval(timeout)
      while Date() < deadline, !(more.exists && more.value as? String == source) {
        // At rest the toolbar is gone: a tap in the clock's band wakes the player (the X is hidden then).
        if !more.exists { app.coordinate(withNormalizedOffset: CGVector(dx: 0.14, dy: 0.08)).tap() }
        RunLoop.current.run(until: Date().addingTimeInterval(1))
      }
      XCTAssertTrue(more.exists && more.value as? String == source, "the output button never named \(source)")
      if status.exists {
        let chip = NSPredicate(format: "label == %@", "Playing on \(source)")
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: chip, object: status)], timeout: 10), .completed)
      }
    }
    assertOnSource(30)
    let before = try confirmedPlayback(server, token: token)
    let retry = app.buttons["lostRetry"]
    let here = app.buttons["lostPlayHere"]

    try Data().write(to: URL(fileURLWithPath: drop), options: .atomic)
    // Reconnecting while the server waits for it; the choices once it lets go.
    let trouble = app.descendants(matching: .any)["playerTrouble"].firstMatch
    let reconnecting = NSPredicate(format: "label == %@", "Reconnecting to \(source)")
    XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: reconnecting, object: trouble)], timeout: 10), .completed, "no Reconnecting")
    XCTAssertFalse(retry.exists, "the choices came before the server let the source go")
    shot("np-reconnecting")
    XCTAssertTrue(retry.waitForExistence(timeout: 35))
    XCTAssertTrue(here.exists)
    shot("np-lost")
    retry.tap()
    let toast = app.descendants(matching: .any)["toast"].firstMatch
    XCTAssertTrue(toast.waitForExistence(timeout: 15))
    // The output page's sentence, whole for VoiceOver; on screen whole or in its short form, never cut.
    XCTAssertEqual(toast.label, "\(source) is unavailable. Open Squirmy there.")
    XCTAssertTrue(app.frame.insetBy(dx: -1, dy: -1).contains(toast.frame), "the toast runs off the screen: \(toast.frame)")
    shot("np-lost-try-again-still-gone")
    XCTAssertTrue(retry.waitForExistence(timeout: 15), "the choice went away after a failed Try again")

    // Back within the server's grace, the device would take playback again by itself: wait it out,
    // as when a TV stays off for a while, so Try again is what brings it back.
    try waitForGraceToExpire(server: server, token: token)
    try Data().write(to: URL(fileURLWithPath: revive), options: .atomic)
    try waitForDevice(before.output, server: server, token: token)
    retry.tap()
    XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: retry)], timeout: 20), .completed)
    assertOnSource(10)
    shot("np-lost-try-again-back")
    RunLoop.current.run(until: Date().addingTimeInterval(2))
    XCTAssertEqual(try confirmedPlayback(server, token: token).output, before.output)

    // Harness deleted the drop file when it revived the source: lose it again.
    try Data().write(to: URL(fileURLWithPath: drop), options: .atomic)
    XCTAssertTrue(here.waitForExistence(timeout: 40))
    shot("np-lost-again")
    here.tap()
    XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: here)], timeout: 20), .completed)
    RunLoop.current.run(until: Date().addingTimeInterval(3))
    shot("np-lost-play-here")
    let local = try confirmedPlayback(server, token: token)
    XCTAssertNotEqual(local.output, before.output)
    try Data().write(to: URL(fileURLWithPath: revive), options: .atomic)
  }

  private func waitForGraceToExpire(server: TestServer, token: String) throws {
    let deadline = Date().addingTimeInterval(40)
    while Date() < deadline {
      let state = try server.send("/me/session", nil, token: token)["state"] as? [String: Any]
      if state?["activeDeviceId"] as? String == nil { return }
      RunLoop.current.run(until: Date().addingTimeInterval(1))
    }
    XCTFail("the server never let go of the lost device")
  }

  private func waitForDevice(_ id: String, server: TestServer, token: String) throws {
    let deadline = Date().addingTimeInterval(30)
    while Date() < deadline {
      let devices = try server.send("/me/devices", nil, token: token)["items"] as? [[String: Any]] ?? []
      if devices.contains(where: { $0["id"] as? String == id && $0["canPlay"] as? Bool == true }) { return }
      RunLoop.current.run(until: Date().addingTimeInterval(1))
    }
    XCTFail("the device never came back")
  }

  @MainActor private func verifyFailure(_ target: String, message: String, captureProgress: Bool = false) throws {
    let (app, output, source) = try launchPicker()
    let server = try XCTUnwrap(TestServer.configured)
    let token = try server.token()
    let before = try confirmedPlayback(server, token: token)
    let engine = try sourceSample()
    let receiver = app.buttons["device-\(target)"]
    reveal(receiver)
    if captureProgress { shot("connect-targets") }
    receiver.tap()

    if captureProgress {
      let progress = app.descendants(matching: .any)["devices-moving"].firstMatch
      XCTAssertTrue(progress.waitForExistence(timeout: 4))
      XCTAssertFalse(app.descendants(matching: .any)["toast"].firstMatch.exists)
      let during = try confirmedPlayback(server, token: token)
      XCTAssertEqual(during.output, before.output)
      assertAdvancing(during, since: before)
      try assertSourcePlaying(since: engine)
      shot("connect-in-progress")
    }
    let retry = app.buttons["devices-retry"]
    // A stall ends at the server's 12 s window, or, when the source's song ends meanwhile and the
    // handoff follows it, at a fresh one capped by the watch's 26 s deadline: wait past that.
    XCTAssertTrue(retry.waitForExistence(timeout: Self.handoffEnds))
    XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", message)).firstMatch.exists)
    XCTAssertEqual(output.label, "Playing on \(source)")
    XCTAssertFalse(app.descendants(matching: .any)["toast"].firstMatch.exists)
    let after = try confirmedPlayback(server, token: token)
    XCTAssertEqual(after.output, before.output)
    assertAdvancing(after, since: before)
    try assertSourcePlaying(since: engine)
    shot(target.replacingOccurrences(of: " ", with: "-").lowercased())
    if captureProgress {
      retry.tap()
      XCTAssertTrue(app.descendants(matching: .any)["devices-moving"].firstMatch.waitForExistence(timeout: 4))
      XCTAssertTrue(retry.waitForExistence(timeout: Self.handoffEnds))
      XCTAssertEqual(output.label, "Playing on \(source)")
    }
  }

  /// The longest a handoff can take to end: the watch's own 28 s request timeout, and a little.
  private static let handoffEnds: TimeInterval = 32

  @MainActor private func launchPicker() throws -> (XCUIApplication, XCUIElement, String) {
    guard environment["SQUIRMY_HANDOFF"] == "1" else {
      throw XCTSkip("Start the handoff fixtures and set TEST_RUNNER_SQUIRMY_HANDOFF=1.")
    }
    let source = try XCTUnwrap(environment["SQUIRMY_DEVICE"])
    let app = XCUIApplication()
    app.launchEnvironment = [
      "SQUIRMY_SERVER": try XCTUnwrap(environment["SQUIRMY_SERVER"]),
      "SQUIRMY_USERNAME": try XCTUnwrap(environment["SQUIRMY_USERNAME"]),
      "SQUIRMY_PASSWORD": try XCTUnwrap(environment["SQUIRMY_PASSWORD"]),
      "SQUIRMY_ROUTE": "devices",
    ]
    if let text = environment["SQUIRMY_SHOTS_TEXT"] {
      app.launchArguments = ["-UIPreferredContentSizeCategoryName", text]
    }
    app.launch()
    let output = app.descendants(matching: .any)["devices-current"].firstMatch
    XCTAssertTrue(output.waitForExistence(timeout: 20))
    let playing = NSPredicate(format: "label == %@", "Playing on \(source)")
    XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: playing, object: output)], timeout: 20), .completed)
    return (app, output, source)
  }

  /// Waits until `element` has a frame that holds still for a moment (a scroll has ended).
  /// Waits until `element` has kept its place for `still` seconds.
  @MainActor private func settle(_ element: XCUIElement, timeout: TimeInterval = 4, still: TimeInterval = 0.2) {
    let deadline = Date().addingTimeInterval(timeout)
    var last = CGRect.null
    var since = Date()
    while Date() < deadline {
      let frame = element.exists ? element.frame : .null
      if frame != last { (last, since) = (frame, Date()) }
      if !frame.isEmpty, Date().timeIntervalSince(since) >= still { return }
      RunLoop.current.run(until: Date().addingTimeInterval(0.2))
    }
  }

  /// Drags the page with short, held strokes until `element` sits clear of the bar and the screen's foot.
  @MainActor private func centre(_ app: XCUIApplication, _ element: XCUIElement) {
    for _ in 0..<12 {
      let frame = element.frame
      if element.exists, element.isHittable, frame.minY > 50, frame.maxY < app.frame.maxY - 30 { return }
      let up = !element.exists || frame.midY > app.frame.midY
      let from = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: up ? 0.7 : 0.4))
      let to = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: up ? 0.45 : 0.65))
      from.press(forDuration: 0.05, thenDragTo: to, withVelocity: 250, thenHoldForDuration: 0.2)
      RunLoop.current.run(until: Date().addingTimeInterval(0.5))
    }
    XCTAssertTrue(element.isHittable, "\(element) is not on the screen")
  }

  @MainActor private func reveal(_ receiver: XCUIElement) {
    for _ in 0..<12 where !receiver.isHittable {
      XCUIDevice.shared.rotateDigitalCrown(delta: 0.19)
      RunLoop.current.run(until: Date().addingTimeInterval(0.25))
    }
    XCTAssertTrue(receiver.isHittable)
  }

  private struct ConfirmedPlayback {
    let output: String
    let entry: String
    let duration: Double
    let position: Double
  }

  private func assertAdvancing(_ playback: ConfirmedPlayback, since before: ConfirmedPlayback) {
    let progressed = playback.entry == before.entry
      ? playback.position - before.position
      : before.duration - before.position + playback.position
    XCTAssertGreaterThan(progressed, 0, "The confirmed clock stopped")
  }

  private func confirmedPlayback(_ server: TestServer, token: String) throws -> ConfirmedPlayback {
    let snapshot = try server.send("/me/session", nil, token: token)
    let state = try XCTUnwrap(snapshot["state"] as? [String: Any])
    XCTAssertEqual(state["playing"] as? Bool, true)
    XCTAssertEqual(state["stalled"] as? Bool, false)
    let output = try XCTUnwrap(state["activeDeviceId"] as? String)
    let anchorAt = try XCTUnwrap(state["anchorAt"] as? Double)
    let position = try XCTUnwrap(state["positionMs"] as? Double)
    let rate = state["rate"] as? Double ?? 1
    let current = try XCTUnwrap(state["current"] as? [String: Any])
    let entry = try XCTUnwrap(current["id"] as? String)
    let duration = try XCTUnwrap(current["durationMs"] as? Double)
    let elapsed = max(0, Date().timeIntervalSince1970 * 1000 - anchorAt) * rate
    return ConfirmedPlayback(output: output, entry: entry, duration: duration, position: min(duration, position + elapsed))
  }

  private struct SourceSample: Decodable {
    let entryId: String
    let state: String
    let positionMs: Double
    let interruptions: Int
  }

  private func sourceSample() throws -> SourceSample? {
    guard let path = environment["SQUIRMY_HANDOFF_TRACE"] else { return nil }
    return try JSONDecoder().decode(SourceSample.self, from: Data(contentsOf: URL(fileURLWithPath: path)))
  }

  private func assertSourcePlaying(since before: SourceSample?) throws {
    guard let before, let after = try sourceSample() else { return }
    XCTAssertEqual(before.state, "playing")
    XCTAssertEqual(after.state, "playing")
    XCTAssertEqual(after.interruptions, before.interruptions)
    if after.entryId == before.entryId { XCTAssertGreaterThan(after.positionMs, before.positionMs) }
  }

  @MainActor private func shot(_ name: String) {
    let screenshot = XCUIScreen.main.screenshot()
    let attachment = XCTAttachment(screenshot: screenshot)
    attachment.name = name
    attachment.lifetime = .keepAlways
    add(attachment)
    if let folder = environment["SQUIRMY_SHOTS"] {
      try? screenshot.pngRepresentation.write(to: URL(fileURLWithPath: folder).appendingPathComponent(name + ".png"))
    }
  }
}
