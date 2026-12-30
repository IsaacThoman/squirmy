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
  let metadataLineHeight: CGFloat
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
    let scale = min(fontScale, titleLines == 3 ? 2 : 1.3)
    metadataLineHeight = (large ? 34 : 25) * scale
    let fitsThirdLine = (deckHeight ?? 0) - artworkGap >= ceil(6 * metadataLineHeight + 1) + 144
    creditLines = tablet ? min(titleLines, 2) : titleLines == 3 && fitsThirdLine ? 3 : 2
    metadata = ceil(metadataLineHeight * CGFloat(titleLines + creditLines) + 1)
  }

  func artworkSize(in area: CGSize) -> CGFloat {
    let limit = min(area.width - 48, tablet ? 900 : 440)
    let height = area.height - metadata - artworkGap
    return max(1, min(limit, height))
  }

  /// The resting cover recedes without moving the metadata or controls.
  static let pausedScale: CGFloat = 0.8

  static func dismisses(distance: CGFloat, velocity: CGFloat) -> Bool {
    velocity > -300 && (distance > 88 || velocity > 760)
  }

  /// Pulling the mini-player up, by the distance up and the velocity down.
  static func opens(distance: CGFloat, velocity: CGFloat) -> Bool {
    velocity < 300 && (distance >= 60 || velocity <= -500)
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

/// As in client-core's addedByName, attribute any shared entry to another
/// participant only while they are still in the room.
func jamQueueLabels(_ members: [JamGuest], excluding participant: String?) -> [String: String] {
  var labels: [String: String] = [:]
  for member in members where member.userId != participant {
    labels[member.userId] = "Added by \(member.name)"
  }
  return labels
}

extension JamSnapshot {
  func heading(_ list: UpcomingList) -> String {
    switch list {
    case .manual: "Next in queue"
    case .queue: state.context?.title.map { "Next from: \($0)" } ?? "Next up"
    case .autoplayQueue: "Autoplay"
    }
  }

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

  func interpolated(to target: Self, progress: CGFloat) -> Self {
    Self(scale: scale + (target.scale - scale) * progress,
         x: x + (target.x - x) * progress, y: y + (target.y - y) * progress)
  }

  func doubleTap(at point: CGPoint, in frame: CGRect) -> Self {
    guard !zoomed else { return .fit }
    // The recognizer covers the whole window, including the backdrop.
    return Self(scale: 2.5, x: (frame.midX - point.x) * 1.5, y: (frame.midY - point.y) * 1.5)
      .resting(in: frame)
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

/// ArtworkViewer.tsx grows just the picture from the tapped cover. For a
/// banner, use the square centered on its shorter side. Reduce Motion has no
/// origin and reveals the picture in place.
struct JamArtworkPose: Equatable {
  var progress: CGFloat = 0
  var transform = JamArtworkTransform.fit
  var pull: CGFloat = 0

  func picture(in frame: CGRect, from origin: CGRect?, radius: CGFloat) -> JamArtworkPlace {
    guard frame.size.width > 0, frame.size.height > 0 else {
      return JamArtworkPlace(x: frame.minX, y: frame.minY, size: 0, radius: 0)
    }
    let validOrigin = origin.flatMap { $0.size.width > 0 && $0.size.height > 0 ? $0 : nil }
    let start = validOrigin ?? frame
    let remaining = 1 - progress
    let startScale = min(start.width, start.height) / frame.width
    let scale = 1 + (startScale - 1) * remaining
    let size = frame.width * scale * transform.scale
    let centerX = frame.midX + (start.midX - frame.midX) * remaining + transform.x
    let centerY = frame.midY + (start.midY - frame.midY) * remaining + transform.y + pull
    let startRadius = validOrigin == nil ? 12 : radius / startScale
    return JamArtworkPlace(x: centerX - size / 2, y: centerY - size / 2, size: size,
                           radius: (12 + (startRadius - 12) * remaining) * scale)
  }

  var backdrop: CGFloat { progress * (1 - 0.65 * jamRamp(pull, 0, 320)) }
  var chrome: CGFloat { jamRamp(progress, 0.55, 1) * (1 - jamRamp(pull, 0, 36)) }
  var aside: CGFloat {
    1 - max(jamRamp(transform.scale, 1, 1.1), jamRamp(hypot(transform.x, transform.y), 0, 36))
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

/// When a pan takes the touch, as the phone's gesture handlers decide it: past any `active` edge,
/// unless it first left one of the `fail` edges.
struct JamPanLimits: Equatable {
  var left: CGFloat?
  var right: CGFloat?
  var up: CGFloat?
  var down: CGFloat?
  var failX: CGFloat?
  var failUp: CGFloat?
  var failDown: CGFloat?
  var failLeft: CGFloat?
  var failRight: CGFloat?

  static let dismiss = JamPanLimits(down: 8, failX: 14, failUp: 10)
  static let pullUp = JamPanLimits(up: 8, failX: 16, failDown: 10)
  static let skipCover = JamPanLimits(left: 14, right: 14, failUp: 12, failDown: 12)
  static let skipTitle = JamPanLimits(left: 12, right: 12, failUp: 10, failDown: 10)
  static let slider = JamPanLimits(left: 8, right: 8, failUp: 12, failDown: 12)
  static let closePane = JamPanLimits(right: 14, failUp: 12, failDown: 12, failLeft: 14)

  func mirrored(_ rtl: Bool) -> Self {
    guard rtl else { return self }
    return Self(left: right, right: left, up: up, down: down,
                failX: failX, failUp: failUp, failDown: failDown,
                failLeft: failRight, failRight: failLeft)
  }

  /// True to take the touch, false to leave it alone, nil to keep watching.
  func takes(_ travel: CGSize) -> Bool? {
    func past(_ distance: CGFloat, _ edge: CGFloat?) -> Bool { edge.map { distance > $0 } ?? false }
    if past(abs(travel.width), failX) || past(-travel.width, failLeft) || past(travel.width, failRight)
      || past(-travel.height, failUp) || past(travel.height, failDown) { return false }
    return past(-travel.width, left) || past(travel.width, right) || past(-travel.height, up) || past(travel.height, down) ? true : nil
  }
}

/// How the strip follows a finger and what letting go does. See skipSwipe.ts.
struct JamSkipDrag {
  enum Action { case next, previous }

  let target: JamSkipEntries.Target
  /// Where a strip that was still moving was caught.
  var start: CGFloat = 0

  func release(_ travel: CGFloat, velocity: CGFloat) -> Action? {
    guard target.current != nil else { return nil }
    let distance = start + travel
    let direction: CGFloat
    if JamPlayerLayout.skips(distance: distance, velocity: velocity) {
      direction = distance
    } else if start != 0, travel * start < 0, JamPlayerLayout.skips(distance: travel, velocity: velocity),
              case let predicted = distance + velocity * 0.15, predicted * travel > 0, abs(predicted) > 60 {
      direction = travel
    } else {
      return nil
    }
    if direction > 0 { return target.previous == nil ? nil : .previous }
    // A new repeat-all cycle has no cover to show, but Next still plays it.
    return target.canAdvance ? .next : nil
  }

  func offset(_ travel: CGFloat, width: CGFloat) -> CGFloat {
    guard target.current != nil, width > 0 else { return 0 }
    let offset = start + travel
    if offset < 0 ? target.next != nil : target.previous != nil { return max(-width, min(width, offset)) }
    // Resist only a further pull past where it was caught, and let it go freely back to the centre.
    let edge = offset < 0 ? min(0, start) : max(0, start)
    if abs(offset) <= abs(edge) { return offset }
    return edge + Self.rubberBand(offset - edge, limit: 36 - abs(edge))
  }

  private static func rubberBand(_ offset: CGFloat, limit: CGFloat) -> CGFloat {
    guard limit > 0 else { return 0 }
    return (1 - 1 / (abs(offset) * 0.55 / limit + 1)) * limit * (offset < 0 ? -1 : 1)
  }

  static func duration(remaining: CGFloat, velocity: CGFloat) -> TimeInterval {
    min(0.26, max(0.14, abs(remaining) / max(abs(velocity), 900) * 1.5))
  }
}
