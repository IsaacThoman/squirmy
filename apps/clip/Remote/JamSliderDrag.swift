import Foundation

/// What a slider shows under a finger. The value, range and width are frozen as the drag begins,
/// even if better metadata arrives later.
struct JamSliderDrag {
  private let start: Double
  let maximum: Double
  private let width: CGFloat
  private let rtl: Bool
  private(set) var point: JamScrub
  private(set) var reachedEnd = false
  private(set) var moved = false

  var value: Double { point.fraction * maximum }

  init(fraction: Double, maximum: Double = 1, width: CGFloat, rtl: Bool) {
    start = fraction
    self.maximum = maximum
    self.width = width
    self.rtl = rtl
    point = JamScrub(start: fraction, translation: 0, width: width, rtl: rtl)
  }

  mutating func move(_ travel: CGFloat) {
    moved = moved || travel != 0
    let next = JamScrub(start: start, translation: travel, width: width, rtl: rtl)
    reachedEnd = (next.fraction == 0 && point.fraction > 0) || (next.fraction == 1 && point.fraction < 1)
    point = next
  }

  /// Crossing the pan threshold alone mustn't seek, or overwrite a volume another listener set.
  func release(cancelled: Bool = false) -> Double? {
    moved && !cancelled ? value : nil
  }
}
