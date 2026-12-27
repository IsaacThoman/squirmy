import Foundation
#if SWIFT_PACKAGE
import SquirmyKit
#endif

/// The album page previews up to four columns. Their rows point back into
/// the original mix, including when two recordings have the same ID.
struct JamSimilarLayout {
  static let inset: CGFloat = 8
  static let gap: CGFloat = 14
  let columns: [[Int]]
  let columnWidth: CGFloat

  /// PageChrome.ios.tsx uses snapToInterval. Snap UIKit's projected landing
  /// in the direction of the flick, even when it crosses several columns.
  func snap(_ projected: CGFloat, velocity: CGFloat, maximum: CGFloat) -> CGFloat {
    let interval = columnWidth + Self.gap
    let index = projected / interval
    let page = velocity > 0 ? ceil(index) : velocity < 0 ? floor(index) : index.rounded()
    return max(0, min(maximum, page * interval))
  }

  init(tracks: [TrackSummary], albumID: String, width: CGFloat) {
    let rows = 4
    let shown = Array(tracks.indices.lazy.filter { tracks[$0].album?.id != albumID }.prefix(rows * 4))
    columns = stride(from: 0, to: shown.count, by: rows).map { start in
      Array(shown[start...].prefix(rows))
    }

    // regularLayout.ts uses the full window even at accessibility sizes.
    // Leave 30 points for the next column, including the gap, only if needed.
    let room = width - 2 * Self.inset
    let fit = width >= 700 ? max(2, floor((room + Self.gap) / (360 + Self.gap))) : 1
    let peek: CGFloat = CGFloat(columns.count) > fit ? 30 : 0
    columnWidth = max(1, floor((room - peek - Self.gap * (fit - 1)) / fit))
  }
}
