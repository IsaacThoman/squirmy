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

  @MainActor func testReceiverKilledDuringHandoffRestoresTheSource() throws {
    try verifyFailure("C Receiver Quits", message: "is unavailable")
  }

  @MainActor private func verifyFailure(_ target: String, message: String, captureProgress: Bool = false) throws {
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
      "SQUIRMY_INTENT": "resume",
    ]
    app.launch()
    let output = app.descendants(matching: .any)["devices-current"].firstMatch
    XCTAssertTrue(output.waitForExistence(timeout: 20))
    let sourcePlaying = NSPredicate(format: "label == %@", "Playing on \(source)")
    let sourceReady = XCTNSPredicateExpectation(predicate: sourcePlaying, object: output)
    XCTAssertEqual(XCTWaiter.wait(for: [sourceReady], timeout: 20), .completed)

    let receiver = app.buttons["device-\(target)"]
    for _ in 0..<8 {
      if receiver.isHittable { break }
      XCUIDevice.shared.rotateDigitalCrown(delta: 0.15)
      RunLoop.current.run(until: Date().addingTimeInterval(0.25))
    }
    XCTAssertTrue(receiver.isHittable)
    if captureProgress { shot("connect-targets") }
    receiver.tap()

    if captureProgress {
      let progress = app.descendants(matching: .any)["devices-moving"].firstMatch
      XCTAssertTrue(progress.waitForExistence(timeout: 4))
      XCTAssertFalse(app.descendants(matching: .any)["toast"].firstMatch.exists)
      XCTAssertTrue(output.label.contains(source))
      shot("connect-in-progress")
    }
    let retry = app.buttons["devices-retry"]
    XCTAssertTrue(retry.waitForExistence(timeout: 20))
    XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", message)).firstMatch.exists)
    XCTAssertEqual(output.label, "Playing on \(source)")
    XCTAssertFalse(app.descendants(matching: .any)["toast"].firstMatch.exists)
    shot(target.replacingOccurrences(of: " ", with: "-").lowercased())
    if captureProgress {
      retry.tap()
      XCTAssertTrue(app.descendants(matching: .any)["devices-moving"].firstMatch.waitForExistence(timeout: 4))
      XCTAssertTrue(retry.waitForExistence(timeout: 20))
      XCTAssertEqual(output.label, "Playing on \(source)")
    }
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
