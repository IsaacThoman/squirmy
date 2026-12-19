import ExpoModulesCore
import SwiftUI
import UIKit

final class PlayingBarsViewProps: ExpoSwiftUI.ViewProps {
  @Field var playing: Bool = false
  @Field var color: Color = .accentColor
  /// 1 at the phone's body size; the TV's bars are larger.
  @Field var scale: Double = 1
  /// Now Playing covers the screen: the bars hold still where they are until it moves away.
  @Field var covered: Bool = false
}

/**
 * Six capsules beside the song playing, dancing to it: low notes on the left, high on the
 * right (`PlayingBarsMotion`, as the web app's). They read what the engine queues
 * (`SpectrumMeter`) at the frame being heard. When the music plays where this device cannot
 * hear it (another device, the classic engine) they move to a beat of their own; paused, they
 * settle at uneven heights, and under Reduce Motion they stand still there. Hidden from
 * VoiceOver; the row says it plays.
 *
 * A SwiftUI view, for an `@expo/ui` tree, that only sizes the bars: a Core Animation layer
 * draws them (`PlayingBarsLayerView`), so a frame costs a path, not a pass of SwiftUI's graph.
 */
struct PlayingBarsView: ExpoSwiftUI.View {
  static let barWidth: CGFloat = 2.5
  static let gap: CGFloat = 2
  static let height: CGFloat = 14

  @ObservedObject var props: PlayingBarsViewProps
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  init(props: PlayingBarsViewProps) {
    self.props = props
  }

  var body: some View {
    let scale = CGFloat(props.scale)
    let bars = CGFloat(PlayingBarsMotion.bars)
    PlayingBarsLayer(moving: props.playing && !reduceMotion, covered: props.covered, color: UIColor(props.color), scale: scale)
      .frame(width: (Self.barWidth * bars + Self.gap * (bars - 1)) * scale, height: Self.height * scale)
      .accessibilityHidden(true)
  }
}

private struct PlayingBarsLayer: UIViewRepresentable {
  let moving: Bool
  let covered: Bool
  let color: UIColor
  let scale: CGFloat

  func makeUIView(context: Context) -> PlayingBarsLayerView {
    PlayingBarsLayerView()
  }

  func updateUIView(_ view: PlayingBarsLayerView, context: Context) {
    view.update(moving: moving, covered: covered, color: color, scale: scale)
  }
}

/**
 * The bars, drawn as one shape layer whose path a display link moves on each frame. The link
 * runs only while there is something to show: the music moving them, or the bars settling at
 * rest (about 0.8 s). It stops while the view is out of the window (another tab, a page pushed
 * over it) or covered by Now Playing, and out of sight in the window (a row scrolled away) it
 * only looks a few times a second for the bars to come back into view.
 */
public final class PlayingBarsLayerView: UIView {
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
  private var observing = false

  public override init(frame: CGRect) {
    super.init(frame: frame)
    isUserInteractionEnabled = false
    isAccessibilityElement = false
    // Each frame's path replaces the last one outright: no implicit animation between them.
    shape.actions = ["path": NSNull(), "fillColor": NSNull(), "bounds": NSNull(), "position": NSNull()]
    layer.addSublayer(shape)
  }

  public required init?(coder: NSCoder) {
    fatalError("init(coder:) is not used")
  }

  deinit {
    link?.invalidate()
    if observing { SharedEngine.shared.spectrum.endObserving() }
  }

  /** The size the bars are drawn at, at `scale` (1 in a phone's list). */
  public static func size(scale: CGFloat = 1) -> CGSize {
    let bars = CGFloat(PlayingBarsMotion.bars)
    return CGSize(width: (PlayingBarsView.barWidth * bars + PlayingBarsView.gap * (bars - 1)) * scale, height: PlayingBarsView.height * scale)
  }

  public func update(moving: Bool, covered: Bool, color: UIColor, scale: CGFloat) {
    let fill = color.cgColor
    if shape.fillColor != fill { shape.fillColor = fill }
    if moving != self.moving {
      // Runs the frames that settle the bars at rest.
      if !moving { settling = true }
      self.moving = moving
    }
    self.covered = covered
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
    run()
  }

  /** Starts or stops the display link for what the bars have to do now. */
  private func run() {
    let wanted = window != nil && !covered && (moving || settling)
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
    let active = link != nil && moving && visible
    guard active != observing else { return }
    observing = active
    if active {
      SharedEngine.shared.spectrum.beginObserving()
    } else {
      SharedEngine.shared.spectrum.endObserving()
    }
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
        motion = PlayingBarsMotion()
        settling = false
        draw()
        run()
      }
      return
    }
    let seconds = last.map { link.timestamp - $0 } ?? 0
    last = link.timestamp
    let input: PlayingBarsMotion.Input
    if moving {
      let uptime = ProcessInfo.processInfo.systemUptime
      input = SharedEngine.shared.spectrum.levels(at: uptime).map { .audio($0) } ?? .synthetic(uptime)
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
    let width = min(PlayingBarsView.barWidth * scale, size.width / CGFloat(PlayingBarsMotion.bars))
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
