import Foundation
#if SWIFT_PACKAGE
import SquirmyKit
#endif

/// The phone player and the guest share the same geometry. Keep in step with
/// mobile/src/player/layout.ts and the sizes in Player.ios.tsx.
struct JamPlayerLayout {
  let artworkGap: CGFloat
  let buttonsTop: CGFloat
  let buttonsBottom: CGFloat
  let footerTop: CGFloat
  let compact: Bool
  let large: Bool
  let tablet: Bool
  let paneWidth: CGFloat
  let metadata: CGFloat
  let titleLines: Int

  init(width: CGFloat, height: CGFloat, tablet: Bool, fontScale: CGFloat) {
    self.tablet = tablet
    large = tablet && width >= 700
    compact = height < 750 || (tablet && !large)
    let effectiveHeight = tablet ? (large ? 852 : 667) : height
    let t = max(0, min(1, (effectiveHeight - 667) / 185))
    func between(_ low: CGFloat, _ high: CGFloat) -> CGFloat {
      (low + (high - low) * t).rounded()
    }
    artworkGap = between(8, 16)
    buttonsTop = between(8, 22)
    buttonsBottom = between(8, 32)
    footerTop = between(4, 12)
    let minimum = (320 + 70 * min(1, max(0, fontScale - 1))).rounded()
    paneWidth = tablet && height >= 480 && width >= 400 + minimum
      ? min(680, width - 400, max(minimum, (width * 0.46).rounded())) : 0
    titleLines = fontScale > 1.5 ? 3 : fontScale >= 1.2 ? 2 : 1
    let lineHeight: CGFloat = large ? 34 : 25
    let lines = tablet ? titleLines + min(titleLines, 2) : titleLines + 2
    metadata = (lineHeight * CGFloat(lines) * min(fontScale, titleLines == 3 ? 2 : 1.3) + 1).rounded(.up)
  }

  func artworkSize(in area: CGSize) -> CGFloat {
    let limit = min(area.width - 48, tablet ? 900 : 440)
    return max(1, min(limit, max(96, area.height - metadata - artworkGap)))
  }

  /// The resting cover recedes without moving the metadata or controls.
  static let pausedScale: CGFloat = 0.8

  /// Match the thresholds in skipSwipe.ts, including a cancelled flick.
  static func skips(distance: CGFloat, velocity: CGFloat) -> Bool {
    let along = distance < 0 ? -velocity : velocity
    return along >= -300 && (abs(distance) > 60 || (abs(distance) > 20 && along > 720))
  }
}

/// The slider moves relative to where the value was at touch-down, as in
/// mobile/src/player/scrub.ts. A tap never jumps to an absolute position.
struct JamScrub {
  let fraction: Double
  let stretch: CGFloat

  init(start: Double, translation: CGFloat, width: CGFloat, rtl: Bool) {
    let direction: CGFloat = rtl ? -1 : 1
    let raw = start + (width > 0 ? Double(translation * direction / width) : 0)
    fraction = min(1, max(0, raw))
    let overshoot = CGFloat(raw - fraction) * max(0, width) * direction
    stretch = 14 * (1 - 1 / (abs(overshoot) * 0.55 / 14 + 1)) * (overshoot < 0 ? -1 : 1)
  }
}

/// Move featured artists onto the second line, leaving edition and remix names alone.
func jamTitleAndCredit(_ title: String, _ credit: String) -> (title: String, credit: String) {
  guard let match = title.firstMatch(of: #/^(.*\S)\s*[\(\[](?:feat\.?|ft\.?|featuring)\s+([^\)\]]+)[\)\]]\s*$/#.ignoresCase()) else {
    return (title, credit)
  }
  let names = match.2.trimmingCharacters(in: .whitespaces)
  guard !names.isEmpty else { return (title, credit) }
  let combined = credit.localizedCaseInsensitiveContains(names)
    ? credit : (credit.isEmpty ? "" : credit + " ") + "feat. " + names
  return (String(match.1), combined)
}

extension JamSnapshot {
  /// Use the same output symbols as mobile/src/player/session.ts.
  var outputSymbol: String {
    switch deviceKind {
    case "ios", "android": "iphone"
    case "ipad": "ipad"
    case "web", "desktop": "laptopcomputer"
    case "tv": "appletv.fill"
    case "watch": "applewatch"
    default: "hifispeaker.fill"
    }
  }
}

/// A native reorder reports the preceding row's ID. Resolve it against the
/// newest session in case another guest edited the queue during the drag.
struct JamQueueDestination: Equatable {
  let list: UpcomingList
  let index: Int

  static func place(entryID: String, into list: UpcomingList, after: String?, in live: JamSnapshot) -> Self? {
    guard let queue = live.queue, live.visibleLists.contains(list),
          live.visibleLists.contains(where: { $0.entries(in: queue).contains { $0.id == entryID } }) else { return nil }
    let entries = list.entries(in: queue)
    let current = entries.firstIndex { $0.id == entryID }
    var index = 0
    if let after {
      guard after != entryID, let preceding = entries.firstIndex(where: { $0.id == after }) else { return nil }
      index = preceding + 1
      if let current, current < index { index -= 1 }
    }
    return index == current ? nil : Self(list: list, index: index)
  }

  static func step(entryID: String, from list: UpcomingList, down: Bool, in live: JamSnapshot) -> Self? {
    guard let queue = live.queue else { return nil }
    let parts = live.visibleLists.filter { !$0.entries(in: queue).isEmpty }
    let items = list.entries(in: queue)
    guard let position = items.firstIndex(where: { $0.id == entryID }),
          let section = parts.firstIndex(of: list) else { return nil }
    let direction = down ? 1 : -1
    let next = position + direction
    if items.indices.contains(next) { return Self(list: list, index: next) }
    guard parts.indices.contains(section + direction) else { return nil }
    let adjacent = parts[section + direction]
    return Self(list: adjacent, index: down ? 0 : adjacent.entries(in: queue).count)
  }
}
