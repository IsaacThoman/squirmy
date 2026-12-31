import XCTest
@testable import SquirmyLists

final class AuthFormTests: XCTestCase {
  func testDismissalFollowsTheFingerEvenWhenItReverses() {
    var keyboard = AuthKeyboardLayout()
    keyboard.measure(inset: 284)
    keyboard.dragging = true
    for (inset, expected): (CGFloat, CGFloat) in [(284, 1), (224, 0.75), (104, 0.25), (34, 0), (164, 0.5), (284, 1)] {
      XCTAssertEqual(keyboard.progress(inset: inset), expected)
      keyboard.measure(inset: inset)
    }
  }

  func testSwitchingKeyboardsKeepsTheHeaderFullyCollapsed() {
    // Dismissing the strong-password prompt replaces it with a shorter keyboard. The
    // replacement can arrive with no animation, just like a step of a drag.
    var keyboard = AuthKeyboardLayout()
    for inset: CGFloat in [380, 274, 301] {
      XCTAssertEqual(keyboard.progress(inset: inset), 1)
      keyboard.measure(inset: inset)
    }
    // The suggestions disappear as the drag begins.
    keyboard.dragging = true
    XCTAssertEqual(keyboard.progress(inset: 274), 1)
    XCTAssertEqual(keyboard.progress(inset: 159), 0.5)
  }

  func testEachPresentationMeasuresItsOwnKeyboard() {
    var keyboard = AuthKeyboardLayout()
    keyboard.measure(inset: 244)
    keyboard.dragging = true
    keyboard.measure(inset: 0)
    keyboard.dragging = false
    keyboard.measure(inset: 344)
    keyboard.dragging = true
    XCTAssertEqual(keyboard.progress(inset: 194), 0.5)
  }

  func testAnAccessoryBarOrBottomSafeAreaAloneLeavesTheHeaderExpanded() {
    var keyboard = AuthKeyboardLayout()
    for inset: CGFloat in [-1, 0, 34, 44] {
      keyboard.measure(inset: inset)
      XCTAssertEqual(keyboard.progress(inset: inset), 0)
    }
  }

  func testOnlyBounceIsRemovedWhileDismissing() {
    // A short form can bounce either way. A long form still scrolls between its ends.
    XCTAssertEqual(AuthKeyboardLayout.bounce(offset: -30, range: -40), -30)
    XCTAssertEqual(AuthKeyboardLayout.bounce(offset: 20, range: -40), 20)
    XCTAssertEqual(AuthKeyboardLayout.bounce(offset: 60, range: 100), 0)
    XCTAssertEqual(AuthKeyboardLayout.bounce(offset: 120, range: 100), 20)
  }
}
