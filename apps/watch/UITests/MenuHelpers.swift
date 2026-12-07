import XCTest

extension XCUIApplication {
  /**
   * Opens the open "…" menu's More (its rare entries: Up next on Now Playing, Start radio,
   * Similar songs, the sleep timer, Pin, Share, Block song): drags its first screen up to the
   * More row, which ends it, and taps it. False when the menu has no More.
   */
  @MainActor @discardableResult
  func openMenuMore() -> Bool {
    let more = buttons["menu-more"]
    guard more.waitForExistence(timeout: 10) else { return false }
    // Short drags: the simulator turns the crown seconds late. Clear of the clock's bar too.
    for _ in 0..<12 where !(more.isHittable && more.frame.maxY < frame.maxY - 12 && more.frame.minY > 50) {
      let top = coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3))
      let bottom = coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.7))
      bottom.press(forDuration: 0.05, thenDragTo: top)
      RunLoop.current.run(until: Date().addingTimeInterval(0.8))
    }
    more.tap()
    return descendants(matching: .any)["actionMenuMore"].firstMatch.waitForExistence(timeout: 8)
  }

  /// A rare entry of the open menu (`menu-<id>`): on its first screen when the menu is short, else behind More.
  @MainActor func rareMenuItem(_ id: String) -> XCUIElement {
    let item = buttons["menu-\(id)"]
    if item.waitForExistence(timeout: 3) { return item }
    openMenuMore()
    _ = item.waitForExistence(timeout: 8)
    return item
  }
}
