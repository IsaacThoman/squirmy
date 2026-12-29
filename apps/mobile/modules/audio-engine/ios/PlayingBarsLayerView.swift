import UIKit

/**
 * The bars, drawn as one shape layer whose path a display link moves on each frame. The link
 * runs only while there is something to show: the music moving them, or the bars settling at
 * rest (about 0.8 s). It stops while the view is out of the window (another tab, a page pushed
 * over it), covered by Now Playing, or while the app is inactive or in the background, and out
 * of sight in the window (a row scrolled away) it only looks a few times a second for the bars
 * to come back into view.
 */
public final class PlayingBarsLayerView: UIView {
  private static let barWidth: CGFloat = 2.5
  private static let gap: CGFloat = 2
  private static let height: CGFloat = 14

  private let shape = CAShapeLayer()
  private var motion = PlayingBarsMotion()
  private var link: CADisplayLink?
  private var last: CFTimeInterval?
  private var moving = false
  private var covered = false
  /// Stopped, the bars still have this far to go to their resting heights.
  private var settling = false
  private var scale: CGFloat = 1
  private var visible = true
  private var appActive = false
  #if !SQUIRMY_GUEST_UI
  private var observing = false
  #endif

  public override init(frame: CGRect) {
    super.init(frame: frame)
    isUserInteractionEnabled = false
    isAccessibilityElement = false
    // Each frame's path replaces the last one outright: no implicit animation between them.
    shape.actions = ["path": NSNull(), "fillColor": NSNull(), "bounds": NSNull(), "position": NSNull()]
    layer.addSublayer(shape)
    let center = NotificationCenter.default
    for name in [UIScene.didActivateNotification, UIScene.willDeactivateNotification, UIScene.didEnterBackgroundNotification,
                 UIApplication.didBecomeActiveNotification, UIApplication.willResignActiveNotification] {
      center.addObserver(self, selector: #selector(activityChanged(_:)), name: name, object: nil)
    }
  }

  public required init?(coder: NSCoder) {
    fatalError("init(coder:) is not used")
  }

  deinit {
    NotificationCenter.default.removeObserver(self)
    link?.invalidate()
    #if !SQUIRMY_GUEST_UI
    if observing { SharedEngine.shared.spectrum.endObserving() }
    #endif
  }

  /** The size the bars are drawn at, at `scale` (1 in a phone's list). */
  public static func size(scale: CGFloat = 1) -> CGSize {
    let bars = CGFloat(PlayingBarsMotion.bars)
    return CGSize(width: (Self.barWidth * bars + Self.gap * (bars - 1)) * scale, height: Self.height * scale)
  }

  public func update(moving: Bool, covered: Bool, color: UIColor, scale: CGFloat) {
    let fill = color.cgColor
    if shape.fillColor != fill { shape.fillColor = fill }
    let stopped = self.moving && !moving
    self.moving = moving
    self.covered = covered
    if moving {
      settling = false
    } else if covered || window == nil || !appActive {
      resetToRest()
    } else if stopped {
      // Runs the frames that settle the bars at rest.
      settling = true
    }
    if scale != self.scale {
      self.scale = scale
      setNeedsLayout()
    }
    run()
    draw()
  }

  public override func layoutSubviews() {
    super.layoutSubviews()
    shape.frame = bounds
    draw()
  }

  public override func didMoveToWindow() {
    super.didMoveToWindow()
    appActive = window?.windowScene.map { $0.activationState == .foregroundActive } ?? (UIApplication.shared.applicationState == .active)
    if (window == nil || !appActive) && !moving && settling {
      resetToRest()
      draw()
    }
    run()
  }

  @objc private func activityChanged(_ notification: Notification) {
    // Only the window hosting this view can restart it. CarPlay may keep the app active.
    if let scene = window?.windowScene {
      guard notification.object as? UIScene === scene else { return }
      appActive = notification.name == UIScene.didActivateNotification
    } else {
      guard notification.object is UIApplication else { return }
      appActive = notification.name == UIApplication.didBecomeActiveNotification
    }
    if !appActive && !moving && settling {
      resetToRest()
      draw()
    }
    run()
  }

  private func resetToRest() {
    motion = PlayingBarsMotion()
    settling = false
  }

  /** Starts or stops the display link for what the bars have to do now. */
  private func run() {
    let wanted = window != nil && appActive && !covered && (moving || settling)
    if wanted, link == nil {
      let link = CADisplayLink(target: DisplayLinkTarget(self), selector: #selector(DisplayLinkTarget.tick(_:)))
      visible = true
      link.add(to: .main, forMode: .common)
      self.link = link
    } else if !wanted, let link {
      link.invalidate()
      self.link = nil
    }
    if !wanted {
      // Picked up again from where they stood, not from when they stopped.
      last = nil
    }
    updateObserving()
  }

  private func updateObserving() {
    #if !SQUIRMY_GUEST_UI
    let active = link != nil && moving && visible
    guard active != observing else { return }
    observing = active
    if active {
      SharedEngine.shared.spectrum.beginObserving()
    } else {
      SharedEngine.shared.spectrum.endObserving()
    }
    #endif
  }

  fileprivate func tick(_ link: CADisplayLink) {
    let seen = inSight()
    if seen != visible {
      visible = seen
      link.preferredFrameRateRange = seen ? .default : CAFrameRateRange(minimum: 4, maximum: 8, preferred: 4)
      updateObserving()
    }
    guard seen else {
      last = nil
      // Out of sight, the bars need not be seen settling: they are at rest when they come back.
      if !moving {
        resetToRest()
        draw()
        run()
      }
      return
    }
    let seconds = last.map { link.timestamp - $0 } ?? 0
    last = link.timestamp
    let input: PlayingBarsMotion.Input
    if moving {
      #if SQUIRMY_GUEST_UI
      // A Listen Together remote never opens an audio engine, even when hosted by the installed app.
      input = .synthetic(link.timestamp)
      #else
      let uptime = ProcessInfo.processInfo.systemUptime
      input = SharedEngine.shared.spectrum.levels(at: uptime).map { .audio($0) } ?? .synthetic(uptime)
      #endif
    } else {
      input = .rest
    }
    let stillMoving = motion.step(input, seconds: seconds)
    draw()
    if !moving && !stillMoving {
      settling = false
      run()
    }
  }

  /** Whether any of the bars is inside the window and nothing above them hides them. */
  private func inSight() -> Bool {
    guard let window else { return false }
    var view: UIView? = self
    while let current = view {
      if current.isHidden || current.alpha < 0.01 { return false }
      view = current.superview
    }
    return window.bounds.intersects(convert(bounds, to: window))
  }

  private func draw() {
    let size = bounds.size
    guard size.width > 0, size.height > 0, scale > 0 else { return }
    let width = min(Self.barWidth * scale, size.width / CGFloat(PlayingBarsMotion.bars))
    guard width > 0 else { return }
    let radius = width / 2
    let pitch = (size.width - width) / CGFloat(PlayingBarsMotion.bars - 1)
    let path = CGMutablePath()
    for (index, level) in motion.levels.enumerated() {
      let clampedLevel = max(0, min(1, CGFloat(level)))
      let minHeight = min(width, size.height)
      let height = minHeight + (size.height - minHeight) * clampedLevel
      let rect = CGRect(x: CGFloat(index) * pitch, y: (size.height - height) / 2, width: width, height: height)
      let cornerWidth = min(radius, rect.width / 2)
      let cornerHeight = min(radius, rect.height / 2)
      path.addRoundedRect(in: rect, cornerWidth: cornerWidth, cornerHeight: cornerHeight)
    }
    shape.path = path
  }
}

/** The display link's target, which holds the view weakly: a link keeps its target alive. */
private final class DisplayLinkTarget {
  private weak var view: PlayingBarsLayerView?

  init(_ view: PlayingBarsLayerView) {
    self.view = view
  }

  @objc func tick(_ link: CADisplayLink) {
    guard let view else {
      link.invalidate()
      return
    }
    view.tick(link)
  }
}
