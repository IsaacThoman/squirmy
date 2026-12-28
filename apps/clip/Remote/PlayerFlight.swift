import CoreGraphics
import Foundation

/// One animated number, as a Reanimated shared value: a finger can take it off a spring and give
/// it back with the finger's speed, and it always continues from where it is drawn.
struct JamMotionValue {
  enum Curve {
    case spring(stiffness: Double, damping: Double, mass: Double, clamped: Bool)
    case timing(duration: Double, ease: @Sendable (Double) -> Double)

    // SwipeStrip.tsx leaves the mass at Reanimated's default of 4. Player.ios.tsx
    // and transition.tsx explicitly use 1 for play/pause and the player's flight.
    static let stripReturn = Curve.spring(stiffness: 320, damping: 30, mass: 4, clamped: false)
    static let playback = Curve.spring(stiffness: 170, damping: 16, mass: 1, clamped: false)
    static let mode = Curve.timing(duration: 0.36, ease: JamMotionValue.easeInOutCubic)
    static let panel = Curve.timing(duration: 0.21, ease: JamMotionValue.easeInOutQuad)
    static let transport = Curve.timing(duration: 0.25, ease: JamMotionValue.easeInOutQuad)
    static func critical(_ stiffness: Double) -> Curve {
      .spring(stiffness: stiffness, damping: 2 * stiffness.squareRoot(), mass: 1, clamped: true)
    }
  }

  private struct Run {
    let from: Double
    let to: Double
    let curve: Curve
    let initialEnergy: Double
    var last: Double?
    var elapsed = 0.0
  }

  private(set) var value: Double
  private(set) var velocity = 0.0
  private var run: Run?

  init(_ value: Double) { self.value = value }

  var moving: Bool { run != nil }
  var target: Double { run?.to ?? value }

  /// Follow a finger, or place it without an animation.
  mutating func set(_ value: Double) {
    self.value = value
    velocity = 0
    run = nil
  }

  /// A change of selection can leave some timings running toward the same end.
  /// Restarting those would stall the cover halfway through a quick switch.
  mutating func move(to target: Double, _ curve: Curve, animated: Bool) {
    if !animated { set(target) }
    else if self.target != target { animate(to: target, curve) }
  }

  /// A retargeted spring keeps momentum only if it's headed toward the new target.
  mutating func animate(to target: Double, _ curve: Curve, velocity: Double? = nil) {
    guard target != value else { return set(target) }
    var energy = 0.0
    if case .spring(let stiffness, _, let mass, _) = curve {
      let distance = target - value
      let speed = velocity ?? self.velocity
      self.velocity = distance * speed < 0 ? 0 : speed
      // Reanimated normalizes by the configured release velocity. The factor
      // of 1/2 cancels in the ratio of remaining to initial energy.
      let release = velocity ?? 0
      energy = stiffness * distance * distance + mass * release * release
    } else {
      self.velocity = 0
    }
    run = Run(from: value, to: target, curve: curve, initialEnergy: energy)
  }

  /// Time starts with the first frame that is drawn, less that frame. Work before it (laying out the
  /// player for the first time) must not skip the start of the motion.
  mutating func step(to now: Double, frame: Double = 1 / 120) {
    guard var run else { return }
    let delta = max(0, run.last.map { now - $0 } ?? frame)
    run.last = now
    switch run.curve {
    case .timing(let duration, let ease):
      run.elapsed += delta
      if run.elapsed >= duration { return set(run.to) }
      value = run.from + (run.to - run.from) * ease(run.elapsed / duration)
    case .spring(let stiffness, let damping, let mass, let clamped):
      // withSpring limits a delayed frame to 64 ms. Timed fades still follow the clock.
      let time = min(delta, 0.064)
      let offset = value - run.to
      let rate = damping / (2 * mass)
      let decay = exp(-rate * time)
      let swing = stiffness / mass - rate * rate
      let lead = velocity + rate * offset
      let position: Double
      if swing > 1e-6 {
        let wave = swing.squareRoot()
        let cosine = cos(wave * time), sine = sin(wave * time)
        position = decay * (offset * cosine + lead / wave * sine)
        velocity = decay * (velocity * cosine - (rate * lead / wave + offset * wave) * sine)
      } else {
        position = decay * (offset + lead * time)
        velocity = decay * (velocity - rate * lead * time)
      }
      let energy = stiffness * position * position + mass * velocity * velocity
      if (clamped && position * offset <= 0) || energy <= run.initialEnergy * 6e-9 { return set(run.to) }
      value = run.to + position
    }
    self.run = run
  }

  static let easeOutQuad: @Sendable (Double) -> Double = { 1 - (1 - $0) * (1 - $0) }
  static let easeOutCubic: @Sendable (Double) -> Double = { 1 - pow(1 - $0, 3) }
  static let easeInOutQuad: @Sendable (Double) -> Double = { $0 < 0.5 ? 2 * $0 * $0 : 1 - pow(2 - 2 * $0, 2) / 2 }
  static let easeInOutCubic: @Sendable (Double) -> Double = { $0 < 0.5 ? 4 * pow($0, 3) : 1 - pow(2 - 2 * $0, 3) / 2 }
}

enum JamPlayerPage {
  case cover, lyrics, queue
}

/// Player.ios.tsx moves the cover for 360 ms, but crossfades the two pages in
/// 210 ms. Sample both on the same frame, including when a tap reverses a fade.
struct JamPlayerPanels {
  private(set) var detail = JamMotionValue(0)
  private(set) var queue = JamMotionValue(0)
  private(set) var lyricsOpacity = JamMotionValue(0)
  private(set) var queueOpacity = JamMotionValue(0)
  private(set) var transportOpacity = JamMotionValue(1)

  var moving: Bool { detail.moving || queue.moving || lyricsOpacity.moving || queueOpacity.moving || transportOpacity.moving }

  mutating func showTransport(_ show: Bool, animated: Bool) {
    transportOpacity.move(to: show ? 1 : 0, .transport, animated: animated)
  }

  mutating func show(_ page: JamPlayerPage, docked: Bool, animated: Bool) {
    detail.move(to: !docked && page != .cover ? 1 : 0, .mode, animated: animated)
    queue.move(to: !docked && page == .queue ? 1 : 0, .mode, animated: animated)
    lyricsOpacity.move(to: page == .lyrics ? 1 : 0, .panel, animated: animated)
    queueOpacity.move(to: page == .queue ? 1 : 0, .panel, animated: animated)
  }

  mutating func step(to now: Double, frame: Double) {
    detail.step(to: now, frame: frame)
    queue.step(to: now, frame: frame)
    lyricsOpacity.step(to: now, frame: frame)
    queueOpacity.step(to: now, frame: frame)
    transportOpacity.step(to: now, frame: frame)
  }
}

func jamRamp(_ value: CGFloat, _ from: CGFloat, _ to: CGFloat) -> CGFloat {
  min(1, max(0, (value - from) / (to - from)))
}

/// Linear between the stops, holding the first and last beyond them.
func jamInterpolate(_ value: CGFloat, _ stops: [CGFloat], _ values: [CGFloat]) -> CGFloat {
  guard let last = stops.indices.last, value > stops[0] else { return values[0] }
  for index in 1...last where value <= stops[index] {
    return values[index - 1] + (values[index] - values[index - 1]) * jamRamp(value, stops[index - 1], stops[index])
  }
  return values[last]
}

/// The mini-player's frame in the window, and where its cover sits inside it.
struct JamBubble: Equatable {
  var frame: CGRect
  var coverSize: CGFloat
  var coverInset: CGFloat
  var compact: Bool

  /// How far a finger travels to carry the player between the bubble and the top of the screen.
  var travel: CGFloat { max(240, frame.minY) }

  func sideInsets(_ follow: CGFloat, width: CGFloat) -> (left: CGFloat, right: CGFloat) {
    let share = jamInterpolate(follow, [0, 0.6, 1], [1, 0.72, 0])
    return (frame.minX * share, max(0, width - frame.maxX) * share)
  }

  /// SwiftUI lays out `ZStack`, `offset` and `clipShape` from the leading edge,
  /// whereas `GeometryProxy.frame(in: .global)` reports physical screen coordinates.
  func frame(in stage: JamPlayerStage) -> CGRect {
    guard stage.rtl else { return frame }
    return CGRect(x: stage.window.width - frame.maxX, y: frame.minY, width: frame.width, height: frame.height)
  }
}

struct JamArtworkPlace: Equatable {
  var x: CGFloat
  var y: CGFloat
  var size: CGFloat
  var radius: CGFloat
}

/// Where the player's parts rest once it is open: the same sums as Player.ios.tsx.
struct JamPlayerStage: Equatable {
  static let header: CGFloat = 32
  static let compactSize: CGFloat = 54
  static let compactTop: CGFloat = 7
  static let edge: CGFloat = 24

  let window: CGSize
  let top: CGFloat
  let leading: CGFloat
  /// The width between the safe areas.
  let width: CGFloat
  let deck: CGFloat
  let pane: CGFloat
  let tablet: Bool
  /// The title and the gap over it.
  let room: CGFloat
  let artwork: CGFloat
  let besidePane: CGFloat
  /// Phones with a home indicator have rounded displays.
  let corner: CGFloat
  let rtl: Bool

  init(window: CGSize, top: CGFloat, leading: CGFloat, width: CGFloat, deck: CGFloat,
       layout: JamPlayerLayout, corner: CGFloat, rtl: Bool = false) {
    self.window = window
    self.top = top
    self.leading = leading
    self.width = width
    self.deck = deck
    self.corner = corner
    self.rtl = rtl
    pane = layout.paneWidth
    tablet = layout.tablet
    room = layout.metadata + layout.artworkGap
    artwork = layout.artworkSize(in: CGSize(width: width, height: deck))
    besidePane = pane > 0 ? layout.artworkSize(in: CGSize(width: width - pane, height: deck)) : artwork
  }

  var docked: Bool { pane > 0 }

  /// The next cover begins at the pane's leading edge when the queue or lyrics are docked.
  func stripWidth(paneOpen: Bool) -> CGFloat {
    docked && paneOpen ? leading + width - pane : window.width
  }

  func size(pane progress: CGFloat) -> CGFloat {
    artwork + (besidePane - artwork) * (docked ? progress : 0)
  }

  /// On the centred stage the artwork, the title and the transport stay one block.
  func lift(pane progress: CGFloat) -> CGFloat {
    tablet ? max(0, deck - size(pane: progress) - room) / 2 : 0
  }

  func placed(detail: CGFloat, shift: CGFloat = 0, pane progress: CGFloat = 0, pause: CGFloat = 1) -> JamArtworkPlace {
    let full = size(pane: progress)
    let x = (width - pane * (docked ? progress : 0) - full) / 2
    let y = lift(pane: progress)
    let size = full + (Self.compactSize - full) * detail
    // Paused, the artwork draws back about its centre. The compact one keeps its size.
    let scale = 1 - (1 - pause) * (1 - detail)
    let inset = size * (1 - scale) / 2
    return JamArtworkPlace(x: leading + x + (Self.edge - x) * detail + inset,
                           y: top + Self.header + y + (Self.compactTop - y) * detail + shift + inset,
                           size: size * scale, radius: 12 + (9 - 12) * detail)
  }
}

/// Everything that moves, on one frame. `lead` carries the top edge and `follow` what trails it:
/// the bottom edge, the sides, the artwork and the glass turning solid. Both run from 0 (in the
/// mini-player) to 1 (open). See transition.tsx, openFades.ts, queueHandoff.ts and Player.ios.tsx.
struct JamPlayerPose: Equatable {
  /// A spring never quite arrives. Below these the player counts as collapsed.
  static let leadRest: CGFloat = 0.008
  static let followRest: CGFloat = 0.025

  var lead: CGFloat = 0
  var follow: CGFloat = 0
  /// Nil fades the whole player in place: Reduce Motion, or no mini-player to grow from.
  var bubble: JamBubble?
  /// From the artwork page (0) to the compact header of Lyrics and Queue (1).
  var detail: CGFloat = 0
  var queue: CGFloat = 0
  var lyricsOpacity = 0.0
  var queueOpacity = 0.0
  var transportOpacity = 1.0
  var pane: CGFloat = 0
  var pause: CGFloat = 1
  /// How far the queue has scrolled its current song from the compact header.
  var shift: CGFloat = 0

  init() {}

  mutating func open(lead rawLead: CGFloat, follow rawFollow: CGFloat) {
    lead = min(1, max(0, (rawLead - Self.leadRest) / (1 - Self.leadRest)))
    follow = min(1, max(0, (rawFollow - Self.followRest) / (1 - Self.followRest)))
  }

  /// With nothing to grow from, the player fades in place.
  var panelShown: CGFloat { bubble == nil ? lead : 1 }
  /// The mini-player's title fades out as the player's fades in, overlapping a little.
  var bubbleShown: CGFloat { bubble == nil ? 0 : 1 - jamRamp(lead, 0.08, 0.26) }
  var playerShown: CGFloat { bubble == nil ? 1 : jamRamp(lead, 0.2, 0.48) }
  var grabberShown: CGFloat { bubble == nil ? 1 : jamRamp(lead, 0.72, 0.95) }
  /// Over the mini-player's own glass the panel is clear.
  private var fill: CGFloat { jamRamp(lead, 0.02, 0.065) }
  var glass: CGFloat { bubble == nil ? 0 : jamInterpolate(follow, [0, 0.1, 0.45, 0.6], [0, 0.7, 0.7, 0]) * fill }
  var backdrop: CGFloat { bubble == nil ? 1 : jamInterpolate(follow, [0, 0.08, 0.4], [0, 0.78, 1]) * fill }
  var artworkDetails: CGFloat { 1 - jamRamp(detail, 0, 0.44) }
  var compactDetails: CGFloat { jamRamp(detail, 0.38, 0.92) }

  /// The queue draws the current song itself once the player's own has landed on it.
  var onQueue: Bool { detail >= 1 && queue >= 1 && (bubble == nil || follow >= 0.96) }

  /// A row that has scrolled away can't carry the cover: its unclipped copy would cross the grabber
  /// or the transport. The cover shows at the compact header as the list fades instead.
  func handoff(_ stage: JamPlayerStage) -> (shift: CGFloat, opacity: CGFloat) {
    let bottom = stage.deck - JamPlayerStage.compactTop - JamPlayerStage.compactSize
    guard bottom >= 0 else { return (0, 1 - min(queue, playerShown)) }
    if shift >= -JamPlayerStage.compactTop && shift <= bottom { return (shift * queue, 1) }
    let clipped = min(1, max(-JamPlayerStage.compactTop - shift, shift - bottom) / JamPlayerStage.compactSize)
    let edge = clipped == 1 ? 0 : min(bottom, max(-JamPlayerStage.compactTop, shift))
    return (edge * queue, 1 - clipped * min(queue, playerShown))
  }

  private func placed(_ stage: JamPlayerStage) -> JamArtworkPlace {
    stage.placed(detail: detail, shift: handoff(stage).shift, pane: pane, pause: pause)
  }

  private func bubble(in stage: JamPlayerStage) -> JamBubble? {
    guard var bubble else { return nil }
    bubble.frame = bubble.frame(in: stage)
    return bubble
  }

  /// On its way between the mini-player's cover and its place, `y` from the panel's top.
  private func flying(_ bubble: JamBubble, to placed: JamArtworkPlace) -> JamArtworkPlace {
    let x = bubble.frame.minX + bubble.coverInset
    let y = (bubble.frame.height - bubble.coverSize) / 2
    // Drop clear of the mini-player's title before growing across it.
    let drop = 1 - pow(1 - follow, 3)
    return JamArtworkPlace(x: x + (placed.x - x) * follow, y: y + (placed.y - y) * drop,
                           size: bubble.coverSize + (placed.size - bubble.coverSize) * follow,
                           radius: 5 + (placed.radius - 5) * follow)
  }

  /// The panel's top edge in the window.
  var top: CGFloat { bubble.map { $0.frame.minY * (1 - lead) } ?? 0 }

  func cover(_ stage: JamPlayerStage) -> JamArtworkPlace {
    let placed = placed(stage)
    guard let bubble = bubble(in: stage) else { return placed }
    var art = flying(bubble, to: placed)
    art.y += top
    return art
  }

  func panel(_ stage: JamPlayerStage) -> (frame: CGRect, radius: CGFloat) {
    guard let bubble = bubble(in: stage) else { return (CGRect(origin: .zero, size: stage.window), 0) }
    let side = bubble.sideInsets(follow, width: stage.window.width)
    let art = flying(bubble, to: placed(stage))
    let left = min(side.left, max(0, art.x))
    let right = min(side.right, max(0, stage.window.width - art.x - art.size))
    let end = art.y + art.size + (bubble.frame.height - bubble.coverSize) / 2
    let floor = bubble.frame.maxY + (stage.window.height - bubble.frame.maxY) * follow
    // Never shorter than the artwork it carries, and never a tall card holding only that.
    let height = max(bubble.frame.height, end + (floor - top - end) * playerShown)
    return (CGRect(x: left, y: top, width: max(0, stage.window.width - left - right), height: height),
            follow >= 1 ? 0 : jamInterpolate(follow, [0, 0.3, 1], [bubble.frame.height / 2, 38, stage.corner]))
  }

  /// The page rides the panel's top edge, and until the cover lands, up to it: its title stays
  /// right under the cover in flight.
  func page(_ stage: JamPlayerStage) -> CGFloat {
    guard let bubble = bubble(in: stage) else { return 0 }
    let placed = placed(stage)
    let art = flying(bubble, to: placed)
    return top + min(0, art.y + art.size - placed.y - placed.size)
  }

  /// Carries the mini-player's lines past the cover growing across them.
  func bubbleTitle(_ stage: JamPlayerStage) -> CGFloat {
    guard let bubble = bubble(in: stage), bubbleShown > 0 else { return 0 }
    let placed = placed(stage)
    return (placed.x + placed.size - bubble.frame.minX - bubble.coverInset - bubble.coverSize) * follow
  }
}
