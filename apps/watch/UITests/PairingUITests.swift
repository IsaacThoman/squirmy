import XCTest

/**
 * The watch with its paired iPhone, for a simulator pair (see "Testing with a paired iPhone" in
 * `apps/watch/README.md`). They run only with `TEST_RUNNER_SQUIRMY_PAIRED_PHONE=1`, which says
 * the paired simulator has the Squirmy iPhone app installed and signed in; what the phone app is
 * doing meanwhile (in front, in the background, not running) is the caller's to set up.
 */
final class PairingUITests: XCTestCase {
  private let environment = ProcessInfo.processInfo.environment

  override func setUpWithError() throws {
    continueAfterFailure = false
    guard environment["SQUIRMY_PAIRED_PHONE"] == "1" else {
      throw XCTSkip("Set TEST_RUNNER_SQUIRMY_PAIRED_PHONE=1 with Squirmy signed in on the paired iPhone simulator.")
    }
  }

  /// "Sign in with iPhone": the phone names its server and approves the watch's pairing code, with nothing typed.
  @MainActor func testSignsInWithTheIPhone() throws {
    let app = XCUIApplication()
    app.launchEnvironment = ["SQUIRMY_RESET": "1"]
    app.launch()
    let withPhone = app.buttons.matching(NSPredicate(format: "identifier == %@ OR label CONTAINS %@", "signInWithPhone", "iPhone")).firstMatch
    XCTAssertTrue(withPhone.waitForExistence(timeout: 30), "no way to sign in with the iPhone: already signed in?")
    withPhone.tap()
    // The root's first row, signed in.
    let signedIn = app.buttons["Listen now"]
    let failure = app.descendants(matching: .any)["signInError"].firstMatch
    XCTAssertTrue(waitUntil(90) { signedIn.exists || failure.exists }, "neither signed in nor refused")
    XCTAssertFalse(failure.exists, failure.exists ? failure.label : "")
  }

  /// The DEBUG `SQUIRMY_PHONE=wake` hook: wakes the iPhone's session and hands playback to it.
  @MainActor func testPlaysOnTheWokenIPhone() throws {
    let app = XCUIApplication()
    app.launchEnvironment = ["SQUIRMY_PHONE": "wake", "SQUIRMY_ROUTE": "now-playing"]
    app.launch()
    // The chip or artist-line fallback names the other device ("Playing on …") only once playback is there.
    let status = app.descendants(matching: .any)
      .matching(NSPredicate(format: "identifier == %@ OR identifier == %@", "playerStatus", "nowPlayingDevice"))
      .firstMatch
    XCTAssertTrue(
      waitUntil(90) { status.exists && (status.label.hasPrefix("Playing on ") || status.label.hasPrefix("Paused on ")) },
      "playback never moved to the iPhone: \(status.exists ? status.label : "no status line")"
    )
  }

  private func waitUntil(_ seconds: TimeInterval, _ condition: () -> Bool) -> Bool {
    let deadline = Date().addingTimeInterval(seconds)
    while !condition() {
      if Date() > deadline { return false }
      RunLoop.current.run(until: Date().addingTimeInterval(0.25))
    }
    return true
  }
}
