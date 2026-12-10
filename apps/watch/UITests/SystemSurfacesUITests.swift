import XCTest

/**
 * The system around the app, as far as a simulator allows: Double Tap on Now Playing (XCUIDevice's simulated hand
 * gesture), the watch face's Smart Stack with something playing, and Control Center. Evidence runs only: they
 * need `TEST_RUNNER_SQUIRMY_SYSTEM=1` and the server variables, and take screenshots into
 * `TEST_RUNNER_SQUIRMY_SHOTS` when it is set.
 */
final class SystemSurfacesUITests: XCTestCase {
  private let environment = ProcessInfo.processInfo.environment

  override func setUpWithError() throws {
    continueAfterFailure = true
    guard environment["SQUIRMY_SYSTEM"] == "1", environment["SQUIRMY_SERVER"] != nil else {
      throw XCTSkip("Set TEST_RUNNER_SQUIRMY_SYSTEM=1 and the server variables.")
    }
  }

  /// Double Tap is Now Playing's primary action (play/pause), where the simulator can perform the gesture.
  @MainActor func testDoubleTapPlaysAndPauses() throws {
    guard XCUIDevice.shared.supportsHandGestures else { throw XCTSkip("This simulator has no hand gestures.") }
    let app = try playing()
    let button = app.buttons["playPause"]
    shot("doubletap-0-playing")
    XCUIDevice.shared.perform(handGesture: .doubleTap)
    XCTAssertTrue(waitUntil(5) { button.label == "Play" }, "Double Tap did not pause: \(button.label)")
    shot("doubletap-1-paused")
    XCUIDevice.shared.perform(handGesture: .doubleTap)
    XCTAssertTrue(waitUntil(5) { button.label == "Pause" }, "Double Tap did not play: \(button.label)")
    shot("doubletap-2-playing")
  }

  /// The watch face with Squirmy playing, then its Smart Stack, scrolled with the crown.
  @MainActor func testSmartStackWhilePlaying() throws {
    _ = try playing()
    XCUIDevice.shared.press(.home)
    RunLoop.current.run(until: Date().addingTimeInterval(3))
    shot("face-0")
    let springboard = XCUIApplication(bundleIdentifier: "com.apple.Carousel")
    // Up from the face opens the Smart Stack.
    let start = springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.85))
    start.press(forDuration: 0.05, thenDragTo: springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.15)))
    RunLoop.current.run(until: Date().addingTimeInterval(3))
    shot("stack-0")
    for k in 1...6 {
      XCUIDevice.shared.rotateDigitalCrown(delta: 0.25)
      RunLoop.current.run(until: Date().addingTimeInterval(2.5))
      shot("stack-\(k)")
    }
    print("Smart Stack tree:\n\(springboard.debugDescription)")
  }

  /// The Action button (Ultra only) with Squirmy playing: whatever the simulator does with it.
  @MainActor func testActionButton() throws {
    guard XCUIDevice.shared.hasHardwareButton(.action) else { throw XCTSkip("No Action button on this watch.") }
    let app = try playing()
    shot("action-0")
    XCUIDevice.shared.press(.action)
    RunLoop.current.run(until: Date().addingTimeInterval(3))
    shot("action-1")
    print("After the Action button: \(app.buttons["playPause"].exists ? app.buttons["playPause"].label : "no player")")
  }

  /// With the watch playing, Devices offers the paired iPhone ("Open on iPhone") while its app is closed; picking it
  /// wakes the phone's app and moves playback there. Needs a paired iPhone simulator signed in to the same account.
  @MainActor func testPlayOnIPhoneFromDevices() throws {
    let app = try playing()
    RunLoop.current.run(until: Date().addingTimeInterval(3))
    shot("phone-0-playing")
    let more = app.buttons["nowPlayingMore"].firstMatch
    if !more.waitForExistence(timeout: 4) { app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.33)).tap() }
    XCTAssertTrue(more.waitForExistence(timeout: 10), "no \u{2026} button")
    more.tap()
    let output = app.buttons["menu-output"].firstMatch
    if !output.waitForExistence(timeout: 5) { more.tap() }
    XCTAssertTrue(output.waitForExistence(timeout: 5), "no output item")
    output.tap()
    let phone = app.buttons.matching(NSPredicate(format: "value == 'Open on iPhone'")).firstMatch
    for _ in 0..<4 where !(phone.waitForExistence(timeout: 5) && phone.isHittable) { app.swipeUp() }
    shot("phone-1-devices")
    XCTAssertTrue(phone.exists, "Devices never offered the iPhone")
    let name = phone.label
    phone.tap()
    RunLoop.current.run(until: Date().addingTimeInterval(1))
    shot("phone-2-waking")
    let status = app.descendants(matching: .any)
      .matching(NSPredicate(format: "identifier == %@ OR identifier == %@", "playerStatus", "nowPlayingDevice"))
      .firstMatch
    XCTAssertTrue(
      waitUntil(60) { status.exists && status.label.hasPrefix("Playing on ") },
      "playback never moved to \(name): \(status.exists ? status.label : "no status line")"
    )
    shot("phone-3-playing-on-phone")
    RunLoop.current.run(until: Date().addingTimeInterval(4))
    shot("phone-4-settled")
  }

  /// The Action button's own setup (an Ultra whose button has no action yet): "Choose Action", then the list it
  /// offers, looking for Squirmy's play/pause control. Screenshots each screen; the list's tree goes to the log.
  @MainActor func testActionButtonOffersTheControl() throws {
    guard XCUIDevice.shared.hasHardwareButton(.action) else { throw XCTSkip("No Action button on this watch.") }
    _ = try playing()
    XCUIDevice.shared.press(.action)
    RunLoop.current.run(until: Date().addingTimeInterval(3))
    shot("actionsetup-0")
    let carousel = XCUIApplication(bundleIdentifier: "com.apple.Carousel")
    let choose = carousel.buttons["Choose Action"].firstMatch
    if choose.waitForExistence(timeout: 5) { choose.tap() } else {
      print("No Choose Action button; Carousel tree:\n\(carousel.debugDescription)")
    }
    RunLoop.current.run(until: Date().addingTimeInterval(3))
    shot("actionsetup-1")
    for k in 2...9 {
      XCUIDevice.shared.rotateDigitalCrown(delta: 0.3)
      RunLoop.current.run(until: Date().addingTimeInterval(2))
      shot("actionsetup-\(k)")
    }
    print("Action setup tree:\n\(carousel.debugDescription)")
  }

  /// The Action button's setup → Control: the controls it offers, looking for Squirmy's play/pause. Doesn't play
  /// anything (no server traffic), so it can run beside other tests on the same account.
  @MainActor func testActionButtonControlList() throws {
    guard XCUIDevice.shared.hasHardwareButton(.action) else { throw XCTSkip("No Action button on this watch.") }
    XCUIDevice.shared.press(.home)
    RunLoop.current.run(until: Date().addingTimeInterval(2))
    XCUIDevice.shared.press(.action)
    RunLoop.current.run(until: Date().addingTimeInterval(3))
    let carousel = XCUIApplication(bundleIdentifier: "com.apple.Carousel")
    let choose = carousel.buttons["Choose Action"].firstMatch
    if choose.waitForExistence(timeout: 5) { choose.tap(); RunLoop.current.run(until: Date().addingTimeInterval(3)) }
    // "Choose Action" hands over to the Settings app.
    let settings = XCUIApplication(bundleIdentifier: "com.apple.NanoSettings")
    RunLoop.current.run(until: Date().addingTimeInterval(3))
    let control = settings.descendants(matching: .any).matching(NSPredicate(format: "label == 'Control'")).firstMatch
    XCTAssertTrue(control.waitForExistence(timeout: 10), "no Control entry")
    control.tap()
    RunLoop.current.run(until: Date().addingTimeInterval(4))
    shot("actioncontrol-0")
    for k in 1...10 {
      XCUIDevice.shared.rotateDigitalCrown(delta: 0.3)
      RunLoop.current.run(until: Date().addingTimeInterval(2))
      shot("actioncontrol-\(k)")
    }
    print("Control list tree:\n\(settings.debugDescription)")
    let squirmy = settings.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS[c] 'Squirmy'")).firstMatch
    print("Squirmy in the list: \(squirmy.exists)")
  }

  @MainActor private func playing() throws -> XCUIApplication {
    let server = try XCTUnwrap(TestServer.configured)
    let album = try server.albumId(titled: environment["SQUIRMY_LIBRARY_ALBUM"] ?? "Pale Fruit")
    let app = XCUIApplication()
    app.launchEnvironment = [
      "SQUIRMY_SERVER": environment["SQUIRMY_SERVER"]!, "SQUIRMY_USERNAME": environment["SQUIRMY_USERNAME"]!,
      "SQUIRMY_PASSWORD": environment["SQUIRMY_PASSWORD"]!, "SQUIRMY_ROUTE": "now-playing",
      "SQUIRMY_INTENT": "play:album:\(album)",
    ]
    app.launch()
    XCTAssertTrue(app.buttons["playPause"].waitForExistence(timeout: 30), "Now Playing never showed")
    XCTAssertTrue(waitUntil(20) { app.buttons["playPause"].label == "Pause" }, "never played")
    return app
  }

  private func waitUntil(_ seconds: TimeInterval, _ condition: () -> Bool) -> Bool {
    let deadline = Date().addingTimeInterval(seconds)
    while Date() < deadline {
      if condition() { return true }
      RunLoop.current.run(until: Date().addingTimeInterval(0.25))
    }
    return condition()
  }

  private func shot(_ name: String) {
    guard let folder = environment["SQUIRMY_SHOTS"] else { return }
    let prefix = environment["SQUIRMY_SHOTS_PREFIX"].map { "\($0)-" } ?? ""
    try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: folder).appendingPathComponent("\(prefix)\(name).png"))
  }
}
