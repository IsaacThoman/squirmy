#if os(iOS)
import AVFoundation
import ExpoModulesCore
import MediaPlayer
import UIKit

/**
 * The phone's own output volume: the one the side buttons and Control Center change. On iOS
 * the player is always at full volume and this is the only volume there is, so the app shows
 * the system's slider and keeps the session's figure for this phone in step with it.
 *
 * `getVolume` reads it, `onVolumeChange` reports every change wherever it came from, and
 * `setVolume` moves it (for another device changing this phone's volume). iOS has no API for
 * that last one; the slider inside an `MPVolumeView` is the sanctioned way to move it, and
 * the system shows its volume indicator when it does.
 */
public class SystemVolumeModule: Module {
  private var observation: NSKeyValueObservation?
  /** An off-screen volume view whose slider `setVolume` moves. */
  private var setter: MPVolumeView?
  /** Counts moves, so only the last one's timer detaches the setter. */
  private var moves = 0

  public func definition() -> ModuleDefinition {
    Name("SquirmySystemVolume")

    Events("onVolumeChange")

    OnStartObserving {
      self.observation = AVAudioSession.sharedInstance().observe(\.outputVolume, options: [.new]) { [weak self] _, change in
        guard let volume = change.newValue else {
          return
        }
        self?.sendEvent("onVolumeChange", ["volume": Double(volume)])
      }
    }

    OnStopObserving {
      self.observation?.invalidate()
      self.observation = nil
    }

    Function("getVolume") {
      Double(AVAudioSession.sharedInstance().outputVolume)
    }

    AsyncFunction("setVolume") { (volume: Double) in
      self.move(to: Float(min(1, max(0, volume))))
    }.runOnQueue(.main)

    View(SystemVolumeView.self) {
      Prop("tint") { (view: SystemVolumeView, color: UIColor?) in
        view.tint = color
      }
      Prop("trackTint") { (view: SystemVolumeView, color: UIColor?) in
        view.trackTint = color
      }
      Prop("onScreen") { (view: SystemVolumeView, onScreen: Bool?) in
        view.onScreen = onScreen ?? true
      }
    }

    OnDestroy {
      self.observation?.invalidate()
      self.observation = nil
      DispatchQueue.main.async {
        self.setter?.removeFromSuperview()
        self.setter = nil
      }
    }
  }

  private func move(to volume: Float) {
    moves += 1
    let move = moves
    // Attached only around a move: a volume view in the window keeps the system's volume
    // indicator away, from the side buttons too.
    DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in
      guard let self, self.moves == move else {
        return
      }
      self.setter?.removeFromSuperview()
    }
    if let setter, let slider = setter.volumeSlider, setter.window != nil {
      slider.value = volume
      return
    }
    // The volume view only drives the system volume while it is in a window, and builds its
    // slider lazily: add it off screen, and move the slider on the next turn.
    guard let window = UIApplication.shared.connectedScenes
      .compactMap({ ($0 as? UIWindowScene)?.keyWindow }).first
    else {
      return
    }
    let view = setter ?? MPVolumeView(frame: CGRect(x: -2000, y: -2000, width: 120, height: 40))
    view.alpha = 0.01
    view.isUserInteractionEnabled = false
    if view.superview == nil {
      window.addSubview(view)
    }
    setter = view
    DispatchQueue.main.async {
      view.volumeSlider?.value = volume
    }
  }
}

/**
 * The system volume slider, drawn like Apple Music's: no thumb, a thin rounded track that
 * thickens while a finger drags it, and the whole bar to drag on. It follows the side
 * buttons by itself, and moving it moves the system volume.
 *
 * It is dragged as the scrubber is (`TransportSlider` and `scrub.ts`): the volume moves by how
 * far the finger travels from where it started, never jumping to where it touched down, so a
 * tap changes nothing. Past an end the track stretches a little and springs back on release,
 * with a light tap of haptics on arriving at an end. The slider's own thumb is replaced by a
 * clear image in every state, and the slider never sees a touch: the view takes them all for
 * its pan. VoiceOver still adjusts the slider itself.
 */
class SystemVolumeView: ExpoView {
  let volumeView = AlignedVolumeView(frame: .zero)
  private var dragging = false
  private var dragStart: Float = 0
  private var lastValue: Float = 0
  /** How far the track is pulled past an end, in points on screen, negative to the left. */
  private var stretch: CGFloat = 0
  private let endHaptic = UIImpactFeedbackGenerator(style: .light)
  /** Whether `volumeView` was last attached while this view and every ancestor were visible. */
  private var registeredInWindow = false
  /** Polls ancestor opacity while Now Playing fades in, until `MPVolumeView` can register. */
  private var visibilityTimer: Timer?
  private var visibilityChecks = 0

  var tint: UIColor? {
    didSet { style() }
  }
  var trackTint: UIColor? {
    didSet { style() }
  }
  /**
   * Whether the slider is on screen. A volume view in a window keeps the system's volume
   * indicator from showing, so one that is mounted but unseen (Now Playing collapsed into the
   * mini-player) is detached from the view hierarchy while off screen: the side buttons then
   * show the system's indicator. When it comes back, an ancestor may still be at opacity 0
   * while Now Playing fades in; iOS ignores an `MPVolumeView` attached under an invisible
   * ancestor and does not re-check when that ancestor's opacity animates to 1, so we
   * re-attach once this view and its ancestors are visible in the window.
   */
  var onScreen = true {
    didSet {
      guard onScreen != oldValue else {
        return
      }
      syncAttachment()
    }
  }

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    // Only the slider: choosing where the sound goes is in the device sheet.
    volumeView.showsRouteButton = false
    let pan = UIPanGestureRecognizer(target: self, action: #selector(drag(_:)))
    pan.maximumNumberOfTouches = 1
    addGestureRecognizer(pan)
  }

  deinit {
    visibilityTimer?.invalidate()
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil {
      stopWaitingForVisibility()
      registeredInWindow = false
    } else {
      syncAttachment()
    }
  }

  private var isVisibleInWindow: Bool {
    guard window != nil, !bounds.isEmpty else {
      return false
    }
    var current: UIView? = self
    while let view = current {
      let presented = view.layer.presentation()?.opacity ?? view.layer.opacity
      if view.isHidden || view.alpha < 0.95 || presented < 0.95 {
        return false
      }
      current = view.superview
    }
    return true
  }

  private func syncAttachment() {
    guard onScreen else {
      detachVolumeView()
      return
    }
    guard window != nil else {
      return
    }
    let wasAttached = volumeView.superview === self
    if isVisibleInWindow {
      stopWaitingForVisibility()
      if !wasAttached || !registeredInWindow {
        reattachVolumeView()
      }
      return
    }
    attachVolumeView()
    registeredInWindow = false
    startWaitingForVisibility()
  }

  private func attachVolumeView() {
    if volumeView.superview !== self {
      addSubview(volumeView)
    }
    place(springing: false)
    style()
  }

  private func detachVolumeView() {
    stopWaitingForVisibility()
    registeredInWindow = false
    volumeView.removeFromSuperview()
  }

  private func reattachVolumeView() {
    guard onScreen, window != nil else {
      return
    }
    volumeView.removeFromSuperview()
    addSubview(volumeView)
    place(springing: false)
    styled = nil
    style()
    volumeView.layoutIfNeeded()
    registeredInWindow = true
  }

  private func startWaitingForVisibility() {
    guard visibilityTimer == nil else {
      return
    }
    visibilityChecks = 0
    let timer = Timer(timeInterval: 0.05, repeats: true) { [weak self] _ in
      self?.checkVisibility()
    }
    RunLoop.main.add(timer, forMode: .common)
    visibilityTimer = timer
  }

  private func stopWaitingForVisibility() {
    visibilityTimer?.invalidate()
    visibilityTimer = nil
    visibilityChecks = 0
  }

  private func checkVisibility() {
    guard onScreen, window != nil, !registeredInWindow else {
      stopWaitingForVisibility()
      return
    }
    if !dragging, isVisibleInWindow {
      stopWaitingForVisibility()
      reattachVolumeView()
      return
    }
    visibilityChecks += 1
    if visibilityChecks >= 100 {
      stopWaitingForVisibility()
    }
  }

  /** Only a sideways drag moves the volume: one that goes up or down is swiping Now Playing away. */
  override func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
    guard let pan = gesture as? UIPanGestureRecognizer else {
      return super.gestureRecognizerShouldBegin(gesture)
    }
    let velocity = pan.velocity(in: self)
    return abs(velocity.x) > abs(velocity.y)
  }

  /**
   * Every touch on the bar is the view's own, for its pan. Left to itself the system slider
   * would take a touch first and jump the volume to where the finger landed.
   */
  override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
    guard isUserInteractionEnabled, !isHidden, alpha > 0.01, self.point(inside: point, with: event) else {
      return nil
    }
    return self
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    guard volumeView.superview === self else {
      return
    }
    place(springing: false)
    style()
    if onScreen, !registeredInWindow, !dragging, isVisibleInWindow {
      stopWaitingForVisibility()
      reattachVolumeView()
    }
  }

  /** The volume view fills this view, and reaches past the side it is pulled toward. */
  private func place(springing: Bool) {
    guard volumeView.superview === self else {
      return
    }
    let frame = CGRect(x: bounds.minX + min(stretch, 0), y: bounds.minY, width: bounds.width + abs(stretch), height: bounds.height)
    guard springing, window != nil, !UIAccessibility.isReduceMotionEnabled else {
      volumeView.frame = frame
      return
    }
    UIView.animate(withDuration: 0.5, delay: 0, usingSpringWithDamping: 0.55, initialSpringVelocity: 0,
                   options: [.allowUserInteraction, .beginFromCurrentState]) {
      self.volumeView.frame = frame
      self.volumeView.layoutIfNeeded()
    }
  }

  @objc private func drag(_ pan: UIPanGestureRecognizer) {
    guard let slider = volumeView.volumeSlider, bounds.width > 0 else {
      return
    }
    switch pan.state {
    case .began:
      dragStart = slider.value
      lastValue = slider.value
      endHaptic.prepare()
      setDragging(true)
    case .changed:
      let direction: Float = effectiveUserInterfaceLayoutDirection == .rightToLeft ? -1 : 1
      let raw = dragStart + Float(pan.translation(in: self).x / bounds.width) * direction
      let value = min(1, max(0, raw))
      if value != slider.value {
        // Setting the volume view's slider is what moves the system volume.
        slider.value = value
        slider.sendActions(for: .valueChanged)
      }
      if (value <= 0 && lastValue > 0) || (value >= 1 && lastValue < 1) {
        endHaptic.impactOccurred()
      }
      lastValue = value
      let pulled = SliderTrack.rubberBand(CGFloat(raw - value) * bounds.width * CGFloat(direction))
      if pulled != stretch {
        stretch = pulled
        place(springing: false)
      }
    default:
      setDragging(false)
      if stretch != 0 {
        stretch = 0
        place(springing: true)
      }
    }
  }

  private func setDragging(_ value: Bool) {
    guard dragging != value else {
      return
    }
    dragging = value
    if let slider = volumeView.volumeSlider {
      UIView.transition(with: slider, duration: 0.15, options: [.transitionCrossDissolve, .allowUserInteraction]) {
        self.style()
      }
    }
  }

  /** What the slider was last drawn with; layout comes often, and the images need not be made again. */
  private var styled: (tint: UIColor?, trackTint: UIColor?, dragging: Bool, slider: UISlider?)?

  private func style() {
    guard volumeView.superview === self else {
      styled = nil
      return
    }
    let slider = volumeView.volumeSlider
    if let styled, styled.tint == tint, styled.trackTint == trackTint, styled.dragging == dragging, styled.slider === slider {
      return
    }
    styled = (tint, trackTint, dragging, slider)
    for state: UIControl.State in [.normal, .highlighted, .selected, .disabled, [.highlighted, .selected]] {
      volumeView.setVolumeThumbImage(SliderTrack.clearThumb, for: state)
    }
    let height = dragging ? SliderTrack.activeHeight : SliderTrack.restHeight
    volumeView.setMinimumVolumeSliderImage(SliderTrack.image(color: tint ?? .white, height: height, part: .filled), for: .normal)
    volumeView.setMaximumVolumeSliderImage(SliderTrack.image(color: trackTint ?? .gray, height: height, part: .rest), for: .normal)
    volumeView.setNeedsLayout()
  }
}

/**
 * A volume view whose track spans its bounds, centred, as the scrubber's does. Left alone, the
 * volume view lays its slider out at the slider's own height from the top, so the track sits
 * above the middle, and the slider insets its track from both ends.
 *
 * The place is given where the volume view asks for it, `volumeSliderRect(forBounds:)`, not set
 * on the slider after its layout: the volume view also moves the slider outside layout, animated,
 * when AirPlay or Bluetooth devices nearby come and go, and the bar then slid up to the stock
 * place until the next layout put it back.
 *
 * It is clipped to a capsule the size of the track, as the scrubber's slider is, so the bar's
 * start stays round at no volume, where the filled part has no width.
 */
class AlignedVolumeView: MPVolumeView {
  private let capsule: UIView = {
    let view = UIView()
    view.backgroundColor = .black
    return view
  }()

  override init(frame: CGRect) {
    super.init(frame: frame)
    mask = capsule
  }

  required init?(coder: NSCoder) {
    super.init(coder: coder)
    mask = capsule
  }

  // Laid out inside the spring that moves the view, so the capsule moves with it.
  override func layoutSubviews() {
    super.layoutSubviews()
    let height = volumeSlider?.currentMinimumTrackImage?.size.height ?? SliderTrack.restHeight
    capsule.frame = CGRect(x: bounds.minX, y: bounds.midY - height / 2, width: bounds.width, height: height)
    capsule.layer.cornerRadius = height / 2
  }

  override func volumeSliderRect(forBounds bounds: CGRect) -> CGRect {
    guard let slider = volumeSlider, bounds.width > 0 else {
      return super.volumeSliderRect(forBounds: bounds)
    }
    let track = slider.trackRect(forBounds: CGRect(origin: .zero, size: bounds.size))
    let leading = max(0, track.minX)
    let trailing = max(0, bounds.width - track.maxX)
    return CGRect(x: bounds.minX - leading, y: bounds.minY, width: bounds.width + leading + trailing, height: bounds.height)
  }
}

extension MPVolumeView {
  /** The slider the volume view draws, once it has built it. */
  var volumeSlider: UISlider? {
    subviews.lazy.compactMap { $0 as? UISlider }.first
  }
}
#else
import ExpoModulesCore

// Expo registers this class on Apple platforms. The JavaScript system-volume bridge
// stays absent on Apple TV, where the session controls player volume instead.
public class SystemVolumeModule: Module {
  public func definition() -> ModuleDefinition {
    Name("SquirmySystemVolumeUnavailable")
  }
}
#endif
