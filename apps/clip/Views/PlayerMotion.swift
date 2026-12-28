import Observation
import SwiftUI
import UIKit.UIGestureRecognizerSubclass

/// Inside a `UIHostingController` presented by the installed app, SwiftUI's `scenePhase` stays
/// `.inactive`. Track UIKit's application state directly instead.
private struct JamAppActiveObserver: ViewModifier {
  @Binding var active: Bool

  func body(content: Content) -> some View {
    content
      .onAppear { active = UIApplication.shared.applicationState == .active }
      .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in active = true }
      .onReceive(NotificationCenter.default.publisher(for: UIApplication.willResignActiveNotification)) { _ in active = false }
      .onReceive(NotificationCenter.default.publisher(for: UIApplication.didEnterBackgroundNotification)) { _ in active = false }
  }
}

extension View {
  func jamObserveAppActive(_ active: Binding<Bool>) -> some View {
    modifier(JamAppActiveObserver(active: active))
  }
}

/// A resting title never runs an animation. When it overflows, the second
/// copy follows after 32 points and lands on the same pixel as the first.
struct JamMarquee: View {
  let text: String
  let font: Font
  var mini = false
  var shown = true
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var appActive = UIApplication.shared.applicationState == .active
  @State private var length: CGFloat = 0
  @State private var offset: CGFloat = 0

  private struct Run: Hashable {
    let text: String
    let length: CGFloat
    let width: CGFloat
    let active: Bool
  }

  var body: some View {
    let line = Text(text).font(font).lineLimit(1)
    Group {
      if reduceMotion || !shown || !appActive {
        line.frame(maxWidth: .infinity, alignment: .leading)
      } else {
        marquee(line)
      }
    }
    .jamObserveAppActive($appActive)
  }

  private func marquee(_ line: some View) -> some View {
    line.hidden()
      .frame(maxWidth: .infinity, alignment: .leading)
      .overlay {
        GeometryReader { geometry in
          let width = geometry.size.width
          let scrolls = length > width && width > 0
          let fade = min(width * 0.4, mini ? 7 : 16)
          HStack(spacing: 32) {
            line.fixedSize()
              .background {
                GeometryReader { measure in
                  Color.clear
                    .onAppear { length = measure.size.width }
                    .onChange(of: measure.size.width) { length = measure.size.width }
                }
              }
            if scrolls { line.fixedSize() }
          }
          .offset(x: offset)
          .frame(width: width, alignment: .leading)
          .mask {
            if scrolls {
              LinearGradient(stops: [
                .init(color: .clear, location: 0), .init(color: .white, location: fade / (width + fade)),
                .init(color: .white, location: 1 - min(16, width * 0.4) / (width + fade)), .init(color: .clear, location: 1),
              ], startPoint: .leading, endPoint: .trailing)
              .padding(.leading, -fade)
            } else { Rectangle() }
          }
          .task(id: Run(text: text, length: length, width: width, active: scrolls)) {
            offset = 0
            guard scrolls, width > 0 else { return }
            let distance = length + 32
            while !Task.isCancelled {
              do {
                try await Task.sleep(for: .milliseconds(2_200))
                // Easing.inOut(sin), as MarqueeTitle.ios.tsx.
                withAnimation(.timingCurve(0.37, 0, 0.63, 1, duration: distance / 34)) { offset = -distance }
                try await Task.sleep(for: .seconds(distance / 34))
                offset = 0
              } catch { return }
            }
          }
        }
      }
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(text)
  }
}

/// Calls `frame` before every frame the display draws until it returns false. SwiftUI's own
/// animations can't be read or taken over partway, which a finger catching the player has to do.
@MainActor class JamFrames {
  private var link: CADisplayLink?

  func frame(_ now: Double, interval: Double) -> Bool { false }

  final func run() {
    guard link == nil else { return }
    let link = CADisplayLink(target: Target(self), selector: #selector(Target.tick))
    link.preferredFrameRateRange = CAFrameRateRange(minimum: 80, maximum: 120, preferred: 120)
    link.add(to: .main, forMode: .common)
    self.link = link
  }

  private func tick(_ link: CADisplayLink) {
    if !frame(link.targetTimestamp, interval: link.targetTimestamp - link.timestamp) {
      link.invalidate()
      self.link = nil
    }
  }

  // The display link keeps its target, which must not keep a closed session's player.
  @MainActor private final class Target: NSObject {
    weak var owner: JamFrames?
    init(_ owner: JamFrames) { self.owner = owner }
    @objc func tick(_ link: CADisplayLink) {
      if let owner { owner.tick(link) } else { link.invalidate() }
    }
  }
}

/// Now Playing growing out of the mini-player and back, as transition.tsx: on springs a finger can
/// take over at any point. Only the small modifiers below read `pose`, which changes on every
/// frame; the views they move are never built again while it does.
@MainActor @Observable final class JamPlayerMotion: JamFrames {
  private(set) var pose = JamPlayerPose()
  /// On screen, even if only on its way there or back.
  private(set) var active: Bool
  /// Open, or on its way to be.
  private(set) var expanded: Bool
  /// All of the screen is the player's.
  private(set) var covers: Bool
  /// At rest, open: the time for work that would hold up a frame.
  private(set) var settled: Bool
  /// Takes touches: the mini-player and tabs get them back once it is most of the way closed.
  private(set) var touchable: Bool
  /// Outlasts `active` by a few frames, so that the mini-player is never empty as its own comes back.
  private(set) var visible: Bool
  /// The queue's own row shows the current song.
  private(set) var onQueue = false
  private(set) var queueVisible = false
  private(set) var lyricsVisible = false
  private(set) var transportVisible = true
  private(set) var showArtworkDetails = true
  private(set) var showCompactDetails = false
  /// The shape of the mini-player that the player grows from.
  private(set) var compact = false
  private var waiting: String?
  private var slow = false

  /// One delay for all copies of the player. As in loading.ts, keep the song's artist during
  /// short stalls. The spinner first appears after six seconds and the message after eight.
  func watchLoading(_ id: String?) async {
    waiting = nil
    slow = false
    guard let id else { return }
    do {
      try await Task.sleep(for: .seconds(6))
      waiting = id
      try await Task.sleep(for: .seconds(2))
      slow = true
    } catch {}
  }

  func loading(_ live: JamSnapshot) -> Bool {
    waiting != nil && waiting == live.waitingForAudio
  }

  func status(_ live: JamSnapshot) -> String? {
    if live.deviceName == nil { return "No playback device" }
    if live.state.current?.state == .failed { return "Unavailable" }
    return slow && loading(live) ? "Still loading…" : nil
  }

  // Publishing each measurement of the accessory makes iOS 26 lay it out again without end.
  @ObservationIgnored var accessory: JamBubble?
  @ObservationIgnored var reduceMotion = false
  /// Reads how far the queue has scrolled its current song, even while it coasts.
  @ObservationIgnored var readShift: () -> CGFloat? = { nil }
  @ObservationIgnored private var bubble: JamBubble?
  @ObservationIgnored private var lead: JamMotionValue
  @ObservationIgnored private var follow: JamMotionValue
  @ObservationIgnored private var panels = JamPlayerPanels()
  @ObservationIgnored private var pane = JamMotionValue(0)
  @ObservationIgnored private var pause = JamMotionValue(1)
  @ObservationIgnored private var shift: CGFloat = 0
  @ObservationIgnored private(set) var dragging = false
  @ObservationIgnored private var start = (lead: 0.0, follow: 0.0)
  @ObservationIgnored private var paneStart = 1.0
  @ObservationIgnored private var hide: Task<Void, Never>?

  private static let fade = JamMotionValue.Curve.timing(duration: 0.22, ease: JamMotionValue.easeOutQuad)

  init(open: Bool) {
    active = open
    expanded = open
    covers = open
    settled = open
    touchable = open
    visible = open
    lead = JamMotionValue(open ? 1 : 0)
    follow = JamMotionValue(open ? 1 : 0)
    super.init()
    publish()
  }

  func open() {
    if !active { present() }
    settle(open: true)
  }

  func close() {
    guard active else { return }
    leave()
    settle(open: false)
  }

  /// A finger takes the player off its springs. False when there is nothing it could carry.
  func grab() -> Bool {
    if active { leave() } else { present() }
    guard bubble != nil else {
      if !expanded && lead.value == 0 { active = false; publish() }
      return false
    }
    lead.set(lead.value)
    follow.set(follow.value)
    start = (lead.value, follow.value)
    dragging = true
    publish()
    return true
  }

  func drag(up distance: CGFloat) {
    guard dragging, let bubble else { return }
    let moved = Double(distance / bubble.travel)
    lead.set(min(1, max(0, start.lead + moved)))
    follow.set(min(1, max(0, start.follow + moved)))
    publish()
  }

  /// `velocity` in points a second, down the screen.
  func release(open: Bool, velocity: CGFloat) {
    guard dragging else { return }
    settle(open: open, velocity: bubble.map { -velocity / $0.travel } ?? 0)
  }

  func show(_ page: JamPlayerPage, docked: Bool, animated: Bool = true) {
    let glides = animated && active && !reduceMotion
    let previous = panels.queue.target
    panels.show(page, docked: docked, animated: glides)
    // The queue opens on the current song. Leaving, take the cover from where the list has it.
    if previous != panels.queue.target { shift = previous == 0 ? 0 : readShift() ?? shift }
    pane.move(to: docked && page != .cover ? 1 : 0, .mode, animated: glides && docked)
    publish()
    run()
  }

  func showTransport(_ show: Bool) {
    panels.showTransport(show, animated: active && !reduceMotion)
    publish()
    if panels.moving { run() }
  }

  func play(_ playing: Bool, animated: Bool = true) {
    let size = playing ? 1 : Double(JamPlayerLayout.pausedScale)
    if animated && active && !reduceMotion {
      pause.animate(to: size, .playback)
    } else {
      pause.set(size)
    }
    publish()
    run()
  }

  func rested(at shift: CGFloat) {
    guard onQueue else { return }
    self.shift = shift
    publish()
  }

  func grabPane() {
    paneStart = pane.value
    pane.set(pane.value)
  }

  func dragPane(_ distance: CGFloat, width: CGFloat) {
    guard width > 0 else { return }
    pane.set(min(1, max(0, paneStart - Double(distance / width))))
    publish()
  }

  /// True when the pane should close. Otherwise it goes back.
  func releasePane(velocity: CGFloat, cancelled: Bool) -> Bool {
    // It already closes for another reason, such as a tap on its button.
    if pane.moving && pane.target == 0 { return false }
    if !cancelled && (pane.value < 0.66 || velocity > 650) { return true }
    pane.move(to: 1, .mode, animated: !reduceMotion)
    publish()
    run()
    return false
  }

  override func frame(_ now: Double, interval: Double) -> Bool {
    lead.step(to: now, frame: interval)
    follow.step(to: now, frame: interval)
    panels.step(to: now, frame: interval)
    pane.step(to: now, frame: interval)
    pause.step(to: now, frame: interval)
    if active && !expanded && !dragging
      && lead.value <= Double(JamPlayerPose.leadRest) && follow.value <= Double(JamPlayerPose.followRest) {
      lead.set(0)
      follow.set(0)
      active = false
    }
    publish()
    return lead.moving || follow.moving || panels.moving || pane.moving || pause.moving
  }

  private func present() {
    UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
    bubble = reduceMotion ? nil : accessory
    lead.set(0)
    follow.set(0)
    active = true
  }

  /// The mini-player may have changed shape under the open player, and the queue may still coast.
  private func leave() {
    if lead.value >= 1 { bubble = reduceMotion ? nil : accessory }
    if onQueue, let now = readShift() { shift = now }
  }

  private func settle(open: Bool, velocity: CGFloat = 0) {
    dragging = false
    expanded = open
    let target = open ? 1.0 : 0
    if bubble == nil {
      lead.animate(to: target, Self.fade)
      follow.animate(to: target, Self.fade)
    } else {
      lead.animate(to: target, .critical(open ? 330 : 340), velocity: Double(velocity))
      follow.animate(to: target, .critical(open ? 290 : 240), velocity: Double(velocity))
    }
    publish()
    run()
  }

  private func publish() {
    var next = JamPlayerPose()
    next.bubble = bubble
    next.open(lead: CGFloat(lead.value), follow: CGFloat(follow.value))
    next.detail = CGFloat(panels.detail.value)
    next.queue = CGFloat(panels.queue.value)
    next.lyricsOpacity = panels.lyricsOpacity.value
    next.queueOpacity = panels.queueOpacity.value
    next.transportOpacity = panels.transportOpacity.value
    next.pane = CGFloat(pane.value)
    next.pause = CGFloat(pause.value)
    next.shift = shift
    if pose != next { pose = next }
    // Views that build the player read only these, which change a few times as it opens or closes.
    update(\.onQueue, next.onQueue)
    update(\.queueVisible, next.queueOpacity > 0)
    update(\.lyricsVisible, next.lyricsOpacity > 0)
    update(\.transportVisible, next.transportOpacity > 0)
    update(\.showArtworkDetails, next.artworkDetails > 0)
    update(\.showCompactDetails, next.compactDetails > 0 && !next.onQueue)
    if let bubble { update(\.compact, bubble.compact) }
    update(\.covers, expanded && !dragging && lead.value > 0.985)
    update(\.settled, expanded && !dragging && lead.value >= 1 && follow.value >= 1)
    update(\.touchable, active && (expanded || lead.value > 0.25))
    if active {
      hide?.cancel()
      hide = nil
      update(\.visible, true)
    } else if visible && hide == nil {
      hide = Task { [weak self] in
        try? await Task.sleep(for: .milliseconds(50))
        if !Task.isCancelled, let self, !self.active {
          self.update(\.visible, false)
          self.hide = nil
        }
      }
    }
  }

  private func update(_ flag: ReferenceWritableKeyPath<JamPlayerMotion, Bool>, _ value: Bool) {
    if self[keyPath: flag] != value { self[keyPath: flag] = value }
  }
}

/// The songs either side of the current one as pages that a finger slides, as SwipeStrip.tsx. The
/// covers and the mini-player's titles each have their own.
@MainActor @Observable final class JamStrip: JamFrames {
  private(set) var offset: CGFloat = 0
  @ObservationIgnored var width: CGFloat = 0
  @ObservationIgnored var reduceMotion = false
  @ObservationIgnored private var position = JamMotionValue(0)
  @ObservationIgnored private var start: CGFloat?
  @ObservationIgnored private var landing: (() -> Void)?
  /// Where the strip has gone ahead of the session, until the song there plays.
  @ObservationIgnored private var ahead: CGFloat = 0
  @ObservationIgnored private var confirmation: Task<Void, Never>?

  /// A strip still sliding plays its song now, and the new swipe carries on from where it is.
  func grab() {
    guard width > 0 else { return }
    let land = landing
    landing = nil
    land?()
    position.set(position.value)
    start = CGFloat(position.value)
  }

  func drag(_ travel: CGFloat, _ target: JamSkipEntries.Target) {
    guard let start, !reduceMotion else { return }
    position.set(Double(JamSkipDrag(target: target, start: start).offset(travel, width: width)))
    publish()
  }

  /// `skip` gives the song to the session, and says whether it plays here already: nil if it can't.
  func release(_ travel: CGFloat, velocity: CGFloat, cancelled: Bool, _ target: JamSkipEntries.Target,
               skip: @escaping (_ previous: Bool) -> Bool?) {
    guard let start else { return }
    self.start = nil
    guard !cancelled, let action = JamSkipDrag(target: target, start: start).release(travel, velocity: velocity) else { return back() }
    UISelectionFeedbackGenerator().selectionChanged()
    guard action == .previous || target.next != nil else {
      // The songs of a new repeat-all cycle aren't known here, so none slides in.
      _ = skip(false)
      return back()
    }
    let page = action == .previous ? width : -width
    // SwipeStrip's timing animations respect the system setting, including the skip fade.
    if reduceMotion {
      position.set(Double(page))
      return land(on: page, skip(action == .previous))
    }
    landing = { [weak self] in self?.land(on: page, skip(action == .previous)) }
    let duration = JamSkipDrag.duration(remaining: page - CGFloat(position.value), velocity: velocity)
    position.animate(to: Double(page), .timing(duration: duration, ease: JamMotionValue.easeOutCubic))
    run()
  }

  /// The session plays another song. If it is the one the strip went to, that page is now the middle one.
  func songChanged() {
    guard ahead != 0 else { return }
    confirmation?.cancel()
    position.set(position.value - Double(ahead))
    // A finger may have caught it since, or let it go again. A swipe aimed at the song before is void.
    landing = nil
    let caught = start
    start = caught.map { $0 - ahead }
    ahead = 0
    if caught == nil { back() } else { publish() }
  }

  override func frame(_ now: Double, interval: Double) -> Bool {
    position.step(to: now, frame: interval)
    if let landing, !position.moving {
      self.landing = nil
      landing()
    }
    publish()
    return position.moving
  }

  private func land(on page: CGFloat, _ playing: Bool?) {
    guard let playing else { return back() }
    if playing {
      position.set(position.value - Double(page))
    } else {
      // Never stay on a song that a refused or lost command didn't play.
      ahead = page
      confirmation = Task { [weak self] in
        try? await Task.sleep(for: .milliseconds(600))
        guard !Task.isCancelled, let self else { return }
        self.ahead = 0
        if self.start == nil && self.landing == nil { self.back() }
      }
    }
    publish()
  }

  private func back() {
    if reduceMotion { position.set(0) } else { position.animate(to: 0, .stripReturn, velocity: 0) }
    publish()
    if position.moving { run() }
  }

  private func publish() {
    if offset != CGFloat(position.value) { offset = CGFloat(position.value) }
  }
}

/// A pan that begins only along its own direction, as the phone's gesture handlers. One that has
/// begun takes the touch from every other pan and from the buttons under it.
struct JamPan: UIGestureRecognizerRepresentable {
  let limits: JamPanLimits
  var enabled = true
  var yieldsToRowSwipe = false
  let began: () -> Void
  let moved: (CGPoint) -> Void
  let ended: (_ travel: CGPoint, _ velocity: CGPoint, _ cancelled: Bool) -> Void

  func makeUIGestureRecognizer(context: Context) -> Recognizer { Recognizer() }

  func updateUIGestureRecognizer(_ pan: Recognizer, context: Context) {
    pan.limits = limits
    pan.isEnabled = enabled
    pan.yieldsToRowSwipe = yieldsToRowSwipe
    pan.maximumNumberOfTouches = 1
  }

  func handleUIGestureRecognizerAction(_ pan: Recognizer, context: Context) {
    // The views under the finger move with it, so measure in the window.
    let window = pan.view?.window
    switch pan.state {
    case .began: began()
    case .changed: moved(pan.translation(in: window))
    case .ended: ended(pan.translation(in: window), pan.velocity(in: window), false)
    case .cancelled: ended(pan.translation(in: window), pan.velocity(in: window), true)
    default: break
    }
  }

  final class Recognizer: UIPanGestureRecognizer {
    var limits = JamPanLimits()
    var yieldsToRowSwipe = false

    override func shouldRequireFailure(of otherGestureRecognizer: UIGestureRecognizer) -> Bool {
      if yieldsToRowSwipe, otherGestureRecognizer is UIPanGestureRecognizer,
         otherGestureRecognizer.view is QueueRowCell {
        return true
      }
      return super.shouldRequireFailure(of: otherGestureRecognizer)
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
      // Never let UIKit's own threshold begin it.
      if state == .possible { minimumNumberOfTouches = 20 }
      super.touchesBegan(touches, with: event)
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
      super.touchesMoved(touches, with: event)
      guard state == .possible else { return }
      let travel = translation(in: view?.window)
      switch limits.takes(CGSize(width: travel.x, height: travel.y)) {
      case true?:
        minimumNumberOfTouches = 1
        state = .began
        setTranslation(.zero, in: view?.window)
      case false?: state = .failed
      case nil: break
      }
    }
  }
}

extension JamPan {
  /// Pulls the open player down.
  static func dismiss(_ motion: JamPlayerMotion, enabled: Bool = true) -> JamPan {
    JamPan(limits: .dismiss, enabled: enabled) {
      _ = motion.grab()
    } moved: {
      motion.drag(up: -$0.y)
    } ended: { travel, velocity, cancelled in
      let closes = !cancelled && JamPlayerLayout.dismisses(distance: travel.y, velocity: velocity.y)
      if motion.dragging { motion.release(open: !closes, velocity: velocity.y) }
      else if closes { motion.close() }
    }
  }

  /// Pulls the mini-player up into the player.
  static func pullUp(_ motion: JamPlayerMotion) -> JamPan {
    JamPan(limits: .pullUp) {
      if !motion.expanded && !motion.reduceMotion { _ = motion.grab() }
    } moved: {
      motion.drag(up: -$0.y)
    } ended: { travel, velocity, cancelled in
      let opens = !cancelled && JamPlayerLayout.opens(distance: max(0, -travel.y), velocity: velocity.y)
      if motion.dragging { motion.release(open: opens, velocity: velocity.y) }
      else if opens { motion.open() }
    }
  }

  static func skip(_ limits: JamPanLimits, _ strip: JamStrip, _ client: JamClient, enabled: Bool) -> JamPan {
    // The song may change under the finger, so read the ones around it each time.
    func target() -> JamSkipEntries.Target? { client.live.map { JamSkipEntries($0).target } }
    return JamPan(limits: limits, enabled: enabled) {
      strip.grab()
    } moved: { travel in
      if let target = target() { strip.drag(travel.x, target) }
    } ended: { travel, velocity, cancelled in
      guard let release = target() else { return }
      strip.release(travel.x, velocity: velocity.x, cancelled: cancelled, release) { previous in
        // Another listener may skip while the page still slides. Never skip twice.
        guard let live = client.live else { return nil }
        let current = JamSkipEntries(live).target
        guard current.current == release.current else { return nil }
        return client.skip(current, previous: previous)
      }
    }
  }
}

/// Moves a view with `pose` on each frame, without building the view again.
private struct JamPosed<Base: View, Moved: View>: View {
  let base: Base
  let motion: JamPlayerMotion
  @ViewBuilder let move: (Base, JamPlayerPose) -> Moved

  var body: some View { move(base, motion.pose) }
}

extension View {
  func posed(_ motion: JamPlayerMotion, @ViewBuilder _ move: @escaping (Self, JamPlayerPose) -> some View) -> some View {
    JamPosed(base: self, motion: motion, move: move)
  }
}

/// One page of a strip. It draws only while some of it is in view: the accessory changes width as
/// the tab bar minimizes, before the strip hears of it, which would uncover the next song's title.
struct JamStripPage: ViewModifier {
  let strip: JamStrip
  let slot: Int
  let width: CGFloat
  var title = false
  @Environment(\.layoutDirection) private var layoutDirection

  func body(content: Content) -> some View {
    let x = strip.offset + CGFloat(slot) * width
    let visible = slot == 0 || abs(x) < width - 0.5
    // A clipped Text at opacity zero can still be read over the adjacent
    // output and heart buttons. Only artwork needs to stay mounted to load.
    if visible || !title {
      content.offset(x: layoutDirection == .rightToLeft ? -x : x).opacity(visible ? 1 : 0)
    }
  }
}

struct JamSkipPage: Identifiable {
  var id: String? { entry?.id }
  let slot: Int
  let entry: QueueEntry?
}

extension JamSkipEntries {
  /// Keyed by entry, so a page keeps its picture as it becomes the current one.
  func pages(_ current: QueueEntry?) -> [JamSkipPage] {
    // The empty player's music-note placeholder follows the same path.
    guard let current else { return [JamSkipPage(slot: 0, entry: nil)] }
    return [(previous, -1), (current, 0), (next, 1)].compactMap { entry, slot in
      entry.map { JamSkipPage(slot: slot, entry: $0) }
    }
  }
}
