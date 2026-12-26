import CoreGraphics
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
  let creditLines: Int

  init(width: CGFloat, height: CGFloat, tablet pad: Bool, fontScale: CGFloat, deckHeight: CGFloat? = nil) {
    let minimum = (320 + 70 * min(1, max(0, fontScale - 1))).rounded()
    paneWidth = height >= 480 && width >= 400 + minimum
      ? min(680, width - 400, max(minimum, (width * 0.46).rounded())) : 0
    tablet = pad || paneWidth > 0
    large = pad && width >= 700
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
    titleLines = fontScale > 1.5 ? 3 : fontScale >= 1.2 ? 2 : 1
    let lineHeight: CGFloat = large ? 34 : 25
    let scale = min(fontScale, titleLines == 3 ? 2 : 1.3)
    let fitsThirdLine = (deckHeight ?? 0) - artworkGap >= ceil(6 * lineHeight * scale + 1) + 144
    creditLines = tablet ? min(titleLines, 2) : titleLines == 3 && fitsThirdLine ? 3 : 2
    metadata = ceil(lineHeight * CGFloat(titleLines + creditLines) * scale + 1)
  }

  func artworkSize(in area: CGSize) -> CGFloat {
    let limit = min(area.width - 48, tablet ? 900 : 440)
    let height = area.height - metadata - artworkGap
    return max(1, min(limit, tablet ? height : max(96, height)))
  }

  /// The resting cover recedes without moving the metadata or controls.
  static let pausedScale: CGFloat = 0.8

  static func dismisses(distance: CGFloat, velocity: CGFloat) -> Bool {
    velocity > -300 && (distance > 88 || velocity > 760)
  }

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

/// The album, artist and playlist viewer uses the page's insets, including
/// the mini-player. Match mobile/src/library/artworkZoom.ts.
struct JamArtworkLayout {
  let frame: CGRect

  init(size: CGSize, top: CGFloat, bottom: CGFloat) {
    let room = size.height - top - bottom
    let caption: CGFloat = 64
    let side = floor(max(120, min(size.width - 40, room - 128 - caption, 760)))
    frame = CGRect(x: (size.width - side) / 2, y: top + (room - side - caption) / 2, width: side, height: side)
  }

  /// A playlist with fewer than four unique covers shows the first on its own.
  static func covers(_ artwork: Artwork?, alternatives: [Artwork]) -> [Artwork] {
    var seen = Set<String>()
    var covers = [Artwork]()
    for item in alternatives where seen.insert(item.id).inserted {
      covers.append(item)
      if covers.count == 4 { return covers }
    }
    return (covers.first ?? artwork).map { [$0] } ?? []
  }
}

/// Measure the fingers in the stationary viewer. A third finger suspends
/// movement until the remaining pair establishes a new midpoint.
struct JamArtworkContact {
  let point: CGPoint
  let span: CGFloat

  init?(_ touches: [CGPoint]) {
    guard let first = touches.first, touches.count <= 2 else { return nil }
    if touches.count == 1 {
      point = first
      span = 0
    } else {
      let second = touches[1]
      point = CGPoint(x: (first.x + second.x) / 2, y: (first.y + second.y) / 2)
      span = max(16, hypot(first.x - second.x, first.y - second.y))
    }
  }
}

struct JamArtworkTransform: Equatable {
  var scale: CGFloat = 1
  var x: CGFloat = 0
  var y: CGFloat = 0

  static let fit = JamArtworkTransform()
  var zoomed: Bool { scale > 1.01 }

  func doubleTap(at point: CGPoint, in frame: CGRect) -> Self {
    zoomed ? .fit : Self(scale: 2.5, x: (frame.midX - point.x) * 1.5, y: (frame.midY - point.y) * 1.5)
  }

  func moving(from: JamArtworkContact, to: JamArtworkContact, in frame: CGRect) -> Self {
    if from.span == 0 {
      guard scale != 1 else { return self }
      // From outside the picture a finger can pull an edge back into reach,
      // but cannot push it farther away.
      func pan(_ offset: CGFloat, _ start: CGFloat, _ end: CGFloat) -> CGFloat {
        let half = frame.width * scale / 2
        if start > offset + half && end < start || start < offset - half && end > start { return offset }
        return offset + end - start
      }
      return Self(scale: scale,
                  x: pan(x, from.point.x - frame.midX, to.point.x - frame.midX),
                  y: pan(y, from.point.y - frame.midY, to.point.y - frame.midY))
    }
    // Preserve the detail beneath the fingers as their midpoint moves. Clamp
    // the scale at each step so reversing at maximum zoom responds immediately.
    let next = max(1, min(5, scale * to.span / from.span))
    return Self(scale: next,
                x: to.point.x - frame.midX - (from.point.x - frame.midX - x) * next / scale,
                y: to.point.y - frame.midY - (from.point.y - frame.midY - y) * next / scale)
  }

  /// While pinching, any corner can move freely. On release the nearest edge
  /// must still reach the center of the viewer.
  func resting(in frame: CGRect) -> Self {
    guard zoomed else { return .fit }
    let half = frame.width * scale / 2
    return Self(scale: scale, x: min(half, max(-half, x)), y: min(half, max(-half, y)))
  }

  func startsDismissal(from: JamArtworkContact, to: JamArtworkContact) -> Bool {
    scale == 1 && from.span == 0 && to.span == 0 && to.point.y - from.point.y > abs(to.point.x - from.point.x)
  }

  static func dismisses(distance: CGFloat, elapsed: TimeInterval) -> Bool {
    distance >= 88 || (distance >= 28 && distance > 760 * elapsed)
  }
}

/// The session sends the context in play order, including shuffle. The order of a new
/// repeat-all cycle and songs from before the session are private to the host.
struct JamSkipEntries {
  struct Target: Equatable {
    let current: String?
    var previous: String?
    let next: String?
    let canAdvance: Bool
  }

  let target: Target
  let previous: QueueEntry?
  let next: QueueEntry?
  let ahead: QueueEntry?

  init(_ live: JamSnapshot) {
    let current = live.state.current?.id
    let repeatAll = live.state.repeat == .all
    var preview = [QueueEntry]()
    if current != nil, let queue = live.queue {
      lists: for list in live.visibleLists {
        if list == .autoplayQueue && repeatAll { break }
        for entry in list.entries(in: queue) where entry.isPlayable {
          preview.append(entry)
          if preview.count == 2 { break lists }
        }
      }
    }
    next = preview.first
    ahead = preview.dropFirst().first
    previous = current == nil ? nil : live.queue?.playedInCycle.last(where: \.isPlayable)
    target = Target(current: current, previous: previous?.id, next: next?.id, canAdvance: current != nil && (next != nil || repeatAll))
  }
}

/// Axis ownership, rubber band and release timing follow SwipeStrip and
/// skipSwipe.ts. An opaque destination still accepts the skip command.
struct JamSkipDrag {
  enum Axis { case pending, horizontal, opening, rejected }
  enum Action { case next, previous, open }

  let target: JamSkipEntries.Target
  let mini: Bool
  private(set) var axis = Axis.pending

  mutating func move(_ travel: CGSize) {
    guard axis == .pending else { return }
    let x = abs(travel.width)
    if mini && travel.height < -8 && x <= 16 {
      axis = .opening
    } else if abs(travel.height) > (mini ? 10 : 12) {
      axis = .rejected
    } else if x > (mini ? 12 : 14) {
      axis = .horizontal
    }
  }

  func release(_ travel: CGSize, velocity: CGSize) -> Action? {
    if axis == .opening {
      return velocity.height < 300 && (-travel.height >= 60 || velocity.height <= -500) ? .open : nil
    }
    // The full player simultaneously recognises downward dismissals. A drag
    // that turns into one must never send a skip on its way out.
    guard axis == .horizontal, target.current != nil, mini || travel.height <= abs(travel.width),
          JamPlayerLayout.skips(distance: travel.width, velocity: velocity.width) else { return nil }
    if travel.width > 0 { return .previous }
    return target.canAdvance ? .next : nil
  }

  func offset(_ distance: CGFloat, width: CGFloat) -> CGFloat {
    guard axis == .horizontal, target.current != nil, width > 0 else { return 0 }
    if distance < 0, target.next != nil { return max(-width, distance) }
    let amount = 36 * (1 - 1 / (abs(distance) * 0.55 / 36 + 1))
    return distance < 0 ? -amount : amount
  }

  static func duration(remaining: CGFloat, velocity: CGFloat) -> TimeInterval {
    min(0.26, max(0.14, abs(remaining) / max(abs(velocity), 900) * 1.5))
  }
}
