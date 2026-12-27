import Foundation

/// The phone's non-zoomed page gestures (RNSScreenStack). Pass horizontal
/// values in the reading direction, so right-to-left uses the same math.
enum JamBackGesture: Sendable {
  case across, down

  static func begin(translation: CGPoint, velocity: CGPoint, fromEdge: CGFloat) -> Self? {
    // The system's edge recognizer owns the first 24 points.
    guard fromEdge >= 24 else { return nil }
    let direction = hypot(translation.x, translation.y) >= 2 ? translation : velocity
    if direction.x > abs(direction.y) { return .across }
    if direction.y > abs(direction.x) { return .down }
    return nil
  }

  func allowsScroll(offset: CGPoint, horizontal: Bool, vertical: Bool, bouncing: Bool, refreshable: Bool) -> Bool {
    switch self {
    case .across: !horizontal || offset.x <= 0.5
    case .down: !vertical || (!refreshable && offset.y <= 0.5 && !(bouncing && offset.y < -0.5))
    }
  }

  func progress(_ translation: CGPoint, size: CGSize) -> CGFloat {
    let position = self == .down ? translation.y / max(1, size.height) : translation.x / max(1, size.width)
    return min(1, max(0, position))
  }

  func finishes(_ translation: CGPoint, velocity: CGPoint, size: CGSize) -> Bool {
    switch self {
    case .down: translation.y + velocity.y * 0.3 > size.height * 0.35
    case .across: translation.x + velocity.x * 0.3 > size.width * 0.5
    }
  }
}
