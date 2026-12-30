#if os(iOS)
import UIKit

#if SQUIRMY_GUEST_UI
/// Same controls as the Expo views in ScrubberTimesModule, hosted directly in UIKit.
class PlaybackControlView: UIView {
  override init(frame: CGRect) {
    super.init(frame: frame)
    installControl()
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

  func installControl() {}
}
#endif

/**
 * The playback clock the scrubber keeps time with, as `Clock` in src/player/clock.ts: the
 * position `positionMs` at `at` (milliseconds since 1970, JavaScript's `Date.now()`), moving
 * `rate` milliseconds per millisecond since (0 while paused, stalled, or held by a finger), never
 * past `durationMs` when that is known. JavaScript sends a new one only when the clock moves.
 */
struct PlaybackClock: Equatable {
  let positionMs: Double
  let at: Double
  let rate: Double
  let durationMs: Double

  static var now: Double {
    Date().timeIntervalSince1970 * 1000
  }

  /** As `clockPosition`. */
  func position(at now: Double = PlaybackClock.now) -> Double {
    let moved = rate > 0 ? max(0, now - at) * rate : 0
    let position = max(0, positionMs + moved)
    return durationMs > 0 ? min(position, durationMs) : position
  }

  var moving: Bool {
    rate > 0
  }

  /** How far through the song, from 0 to 1. */
  func fraction(at now: Double = PlaybackClock.now) -> Float {
    durationMs > 0 ? Float(min(1, max(0, position(at: now) / durationMs))) : 0
  }

  /** Seconds of wall time until the position reaches `target`, a little after, so it has arrived. */
  func secondsUntil(_ target: Double, from position: Double) -> TimeInterval {
    max(0, target - position) / rate / 1000 + 0.002
  }

  /** The time played, `1:23`: `formatDuration` in client-core. */
  static func elapsedText(_ positionMs: Double) -> String {
    let seconds = positionMs.isFinite ? max(0, Int((positionMs / 1000).rounded(.down))) : 0
    return "\(seconds / 60):\(String(format: "%02d", seconds % 60))"
  }

  /** The time left, `−1:23` with a minus sign, rounded up to the second: `formatRemaining` in client-core. */
  static func remainingText(_ positionMs: Double, durationMs: Double) -> String {
    let left = max(0, durationMs - positionMs)
    return "\u{2212}" + elapsedText((left / 1000).rounded(.up) * 1000)
  }

  /** As formatPlaybackPosition in client-core, sampled once when VoiceOver asks. */
  func spokenPosition() -> String {
    let elapsed = position()
    let formatter = DateComponentsFormatter()
    formatter.allowedUnits = [.hour, .minute, .second]
    formatter.unitsStyle = .full
    formatter.zeroFormattingBehavior = .dropAll
    func duration(_ seconds: Double) -> String {
      guard seconds.isFinite, seconds > 0 else { return "0 seconds" }
      return formatter.string(from: seconds) ?? "0 seconds"
    }
    let played = duration((elapsed / 1000).rounded(.down)) + " elapsed"
    guard durationMs.isFinite, durationMs > 0 else { return played }
    let remaining = duration(((durationMs - elapsed) / 1000).rounded(.up))
    return played + ", " + remaining + " remaining"
  }
}

/**
 * Runs a view's clock: `tick` draws and says how long until it needs to draw again (nil while
 * nothing moves). It runs only while the view is in a window, its owner allows it (Now Playing
 * open) and the app is active, so an unseen clock costs nothing; it draws at once when any of
 * those come back.
 */
final class ClockTicker {
  private weak var view: UIView?
  private let tick: () -> TimeInterval?
  /** How early or late a timer may fire, as a share of its wait. */
  private let tolerance: Double
  private var timer: Timer?
  private var observers: [NSObjectProtocol] = []
  private weak var inactiveScene: UIScene?
  private var appActive = UIApplication.shared.applicationState == .active

  var allowed = true {
    didSet {
      if allowed != oldValue {
        restart()
      }
    }
  }

  init(view: UIView, tolerance: Double, tick: @escaping () -> TimeInterval?) {
    self.view = view
    self.tolerance = tolerance
    self.tick = tick
    let center = NotificationCenter.default
    observers = [UIScene.didActivateNotification, UIScene.willDeactivateNotification, UIScene.didEnterBackgroundNotification].map { name in
      center.addObserver(forName: name, object: nil, queue: .main) { [weak self] notification in
        guard let self, let scene = notification.object as? UIScene, scene === self.view?.window?.windowScene else { return }
        self.inactiveScene = name == UIScene.didActivateNotification ? nil : scene
        self.restart()
      }
    }
    observers += [
      center.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in
        self?.appActive = true
        self?.restart()
      },
      center.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) { [weak self] _ in
        self?.appActive = false
        self?.restart()
      },
    ]
  }

  deinit {
    timer?.invalidate()
    observers.forEach(NotificationCenter.default.removeObserver)
  }

  /** Draws now, and runs on from here if it may. Call when anything the clock shows changes. */
  func restart() {
    timer?.invalidate()
    timer = nil
    let wait = tick()
    guard allowed, let window = view?.window, let wait else { return }
    if let scene = window.windowScene {
      guard scene !== inactiveScene, scene.activationState == .foregroundActive else { return }
    } else if !appActive { return }
    schedule(after: wait)
  }

  private func schedule(after wait: TimeInterval) {
    let timer = Timer(timeInterval: wait, repeats: false) { [weak self] _ in
      self?.restart()
    }
    timer.tolerance = wait * tolerance
    // Common modes: the clock runs on while a finger scrolls the lyrics or the queue.
    RunLoop.main.add(timer, forMode: .common)
    self.timer = timer
  }
}

/**
 * The scrubber's two times, the time played and the time left, kept by the clock natively so
 * React draws nothing as it ticks. They look as React Native text in Now Playing's style:
 * `fontSize` (the caller's size with the system text size applied), semibold, tabular digits,
 * in `color`, and while a finger scrubs (`active`) a little larger and in `activeColor`, as
 * Apple Music's (with Reduce Motion, only the colour changes). Each is redrawn only as its own
 * second turns.
 */
final class ScrubberTimesView: PlaybackControlView {
  private let elapsed = TimeText()
  private let remaining = TimeText()
  private lazy var ticker = ClockTicker(view: self, tolerance: 0.005) { [weak self] in
    self?.tick()
  }

  var clock: PlaybackClock? {
    didSet {
      if clock != oldValue {
        ticker.restart()
      }
    }
  }
  var running = true {
    didSet { ticker.allowed = running }
  }
  var color: UIColor? {
    didSet { paint() }
  }
  var activeColor: UIColor? {
    didSet { paint() }
  }
  var fontSize: CGFloat = 12 {
    didSet {
      guard fontSize != oldValue else {
        return
      }
      let font = UIFont.monospacedDigitSystemFont(ofSize: fontSize, weight: .semibold)
      elapsed.font = font
      remaining.font = font
      place()
    }
  }
  var active = false {
    didSet {
      guard active != oldValue else {
        return
      }
      let duration = active ? 0.16 : 0.26
      UIView.animate(withDuration: duration, delay: 0, options: [.curveEaseInOut, .beginFromCurrentState, .allowUserInteraction]) {
        let grown = self.active && !UIAccessibility.isReduceMotionEnabled
        let transform = grown ? CGAffineTransform(scaleX: 1.12, y: 1.12) : .identity
        self.elapsed.transform = transform
        self.remaining.transform = transform
      }
      for label in [elapsed, remaining] {
        UIView.transition(with: label, duration: duration, options: [.transitionCrossDissolve, .beginFromCurrentState, .allowUserInteraction]) {
          self.paint()
          label.layer.displayIfNeeded()
        }
      }
    }
  }

  override func installControl() {
    isUserInteractionEnabled = false
    let font = UIFont.monospacedDigitSystemFont(ofSize: fontSize, weight: .semibold)
    for label in [elapsed, remaining] {
      label.font = font
      addSubview(label)
    }
    paint()
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    ticker.restart()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    place()
  }

  private func paint() {
    let color = (active ? activeColor : color) ?? .secondaryLabel
    elapsed.textColor = color
    remaining.textColor = color
  }

  private func tick() -> TimeInterval? {
    guard let clock else {
      return nil
    }
    let now = PlaybackClock.now
    let position = clock.position(at: now)
    let played = PlaybackClock.elapsedText(position)
    let left = PlaybackClock.remainingText(position, durationMs: clock.durationMs)
    if elapsed.text != played || remaining.text != left {
      elapsed.text = played
      remaining.text = left
      place()
    }
    guard clock.moving, clock.durationMs <= 0 || position < clock.durationMs else {
      return nil
    }
    // The next whole second of either time: played turns at each second from the start, left at
    // each second back from the end.
    var next = ((position / 1000).rounded(.down) + 1) * 1000
    if clock.durationMs > 0 {
      let left = ((clock.durationMs - position) / 1000).rounded(.up)
      next = min(next, clock.durationMs - (left - 1) * 1000)
    }
    return clock.secondsUntil(next, from: position)
  }

  /**
   * The time played at the leading edge and the time left at the trailing edge, each at the
   * top, growing from its outer top corner as React Native's `transformOrigin` had them.
   */
  private func place() {
    let rightToLeft = effectiveUserInterfaceLayoutDirection == .rightToLeft
    for (label, leading) in [(elapsed, true), (remaining, false)] {
      let size = label.measured
      let left = leading != rightToLeft
      label.layer.anchorPoint = CGPoint(x: left ? 0 : 1, y: 0)
      label.bounds = CGRect(origin: .zero, size: size)
      label.center = CGPoint(x: left ? bounds.minX : bounds.maxX, y: bounds.minY)
    }
  }
}
#endif

#if os(iOS)
/**
 * One line of text drawn as React Native draws a `Text`: TextKit's layout manager without the
 * font's leading, no padding, the glyphs drawn from the top left. A `UILabel` set the same
 * font a third of a point higher than the text it replaces.
 */
final class TimeText: UIView {
  private let storage = NSTextStorage()
  private let layout = NSLayoutManager()
  private let container = NSTextContainer(size: CGSize(width: CGFloat.greatestFiniteMagnitude, height: .greatestFiniteMagnitude))

  var text = "" {
    didSet {
      if text != oldValue {
        update()
      }
    }
  }
  var font = UIFont.systemFont(ofSize: 12) {
    didSet { update() }
  }
  var textColor = UIColor.secondaryLabel {
    didSet {
      if textColor != oldValue {
        update()
      }
    }
  }

  override init(frame: CGRect) {
    super.init(frame: frame)
    isOpaque = false
    backgroundColor = .clear
    isUserInteractionEnabled = false
    // The adjustable slider speaks both times together, including their units.
    isAccessibilityElement = false
    container.lineFragmentPadding = 0
    layout.usesFontLeading = false
    layout.addTextContainer(container)
    storage.addLayoutManager(layout)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  /** The text's size, rounded up to whole pixels as React Native rounds a text's frame. */
  var measured: CGSize {
    layout.ensureLayout(for: container)
    let used = layout.usedRect(for: container).size
    let scale = window?.screen.scale ?? UIScreen.main.scale
    return CGSize(width: (used.width * scale).rounded(.up) / scale, height: (used.height * scale).rounded(.up) / scale)
  }

  private func update() {
    storage.setAttributedString(NSAttributedString(string: text, attributes: [.font: font, .foregroundColor: textColor]))
    setNeedsDisplay()
  }

  override func draw(_ rect: CGRect) {
    let range = layout.glyphRange(for: container)
    layout.drawBackground(forGlyphRange: range, at: .zero)
    layout.drawGlyphs(forGlyphRange: range, at: .zero)
  }
}
#endif
