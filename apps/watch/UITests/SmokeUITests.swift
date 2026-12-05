import XCTest

final class SmokeUITests: XCTestCase {
  @MainActor func testLaunches() {
    let app = XCUIApplication()
    app.launch()
    XCTAssertTrue(app.staticTexts["Squirmy"].waitForExistence(timeout: 30))
  }
}
