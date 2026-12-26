import Foundation

/// TransportSlider waits for a sideways drag. A tap leaves the slider where it
/// is, and the player's downward dismissal can start anywhere on the controls.
struct JamSliderDrag {
  private let origin: CGPoint
  private var anchor: (fraction: Double, maximum: Double, width: CGFloat, rtl: Bool)?
  private(set) var point: JamScrub?
  private(set) var reachedEnd = false

  var value: Double? {
    guard let anchor, let point else { return nil }
    return point.fraction * anchor.maximum
  }

  init(at origin: CGPoint) {
    self.origin = origin
  }

  /// False hands a vertical drag back to the player. The current value, range
  /// and width are frozen at activation, even if better metadata arrives later.
  mutating func move(to touch: CGPoint, fraction: Double, maximum: Double = 1, width: CGFloat, rtl: Bool) -> Bool {
    let delta = touch.x - origin.x
    if anchor == nil {
      guard abs(touch.y - origin.y) <= 12, width > 0, maximum > 0 else { return false }
      guard abs(delta) > 8 else { return true }
      anchor = (fraction, maximum, width, rtl)
    }
    guard let anchor else { return false }
    let next = JamScrub(start: anchor.fraction, translation: delta, width: anchor.width, rtl: anchor.rtl)
    let previous = point?.fraction ?? anchor.fraction
    reachedEnd = (next.fraction == 0 && previous > 0) || (next.fraction == 1 && previous < 1)
    point = next
    return true
  }
}
