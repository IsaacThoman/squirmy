import ExpoModulesCore
import MetalKit
import UIKit

/// A session anchor, updated on seek, pause and periodic position corrections. No frame
/// ticks go through React Native.
struct VisualizerScene: Record {
  @Field var playing = false
  @Field var remote = false
  @Field var keepAwake = false
  @Field var palette: [Double] = []
  @Field var mode = 0
  @Field var dim = 0.0
  @Field var anchorMs = 0.0
  @Field var positionMs = 0.0
  @Field var rate = 1.0
  @Field var bpm = 0.0
  @Field var beatOffsetMs = 0.0
  @Field var energy = 0.5
  @Field var danceability = 0.5
  @Field var keyIndex = -1
  @Field var introEndMs = 0.0
  @Field var outroStartMs = 0.0

  func uniforms(position: Double, dt: Double, frame: VisualizerFrame) -> [Float] {
    let beats = bpm > 0 ? (position - beatOffsetMs) * bpm / 60_000 : -1
    let section: Float = position < introEndMs ? 0 : (outroStartMs > 0 && position >= outroStartMs ? 2 : 1)
    var u: [Float] = [0, 0, Float(position / 1000), Float(dt), Float(mode), Float(dim), 0, 0]
    for i in 0..<4 {
      if palette.count == 12 { u += palette[(3 * i)..<(3 * i + 3)].map(Float.init) }
      else { u += [0.3, 0.4, 0.8] }
      u.append(0)
    }
    u[11] = remote ? 1 : 0
    u += [frame.sub, frame.bass, frame.mid, frame.high]
    u += [frame.onset, frame.centroid, frame.width, frame.vocal]
    u += [Float(beats - floor(beats)), Float(beats), Float(energy), Float(danceability)]
    u += [section, Float(keyIndex), frame.leftRms, frame.rightRms]
    u += frame.studio ?? [0, 0, 0, 0]
    return u
  }
}

/// A remote screen reads only the session's spectrum, never the engine's stale local PCM.
final class RemoteVisualizer {
  static let shared = RemoteVisualizer()
  private let lock = NSLock()
  private var time = 0.0
  private var latest: VisualizerFrame?

  func set(_ values: [Double]?) {
    let frame = VisualizerFrame(remote: values)
    lock.lock()
    latest = frame
    time = ProcessInfo.processInfo.systemUptime
    lock.unlock()
  }

  func frame(at now: TimeInterval) -> VisualizerFrame? {
    lock.lock()
    defer { lock.unlock() }
    return now - time < 0.5 ? latest : nil
  }
}

final class VisualizerView: ExpoView, MTKViewDelegate {
  private let surface = MTKView()
  private var renderer: VisualizerRenderer?
  private var anchor = 0.0
  private var last = 0.0
  private var observing = false
  private var scope = false
  private var awake = false
  private static var wakeCount = 0
  private static var previousIdleSetting = false

  var scene = VisualizerScene() {
    didSet {
      let age = scene.anchorMs > 0 ? max(0, Date().timeIntervalSince1970 - scene.anchorMs / 1000) : 0
      anchor = ProcessInfo.processInfo.systemUptime - age
      update()
    }
  }

  var cover: [UInt8]? {
    didSet {
      renderer?.setCover(cover)
      update()
    }
  }

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    isUserInteractionEnabled = false
    accessibilityElementsHidden = true
    surface.isPaused = true
    surface.framebufferOnly = false
    surface.autoResizeDrawable = false
    surface.delegate = self
    addSubview(surface)
    for name in [UIApplication.didBecomeActiveNotification, UIApplication.willResignActiveNotification,
                 UIAccessibility.reduceMotionStatusDidChangeNotification, .NSProcessInfoPowerStateDidChange] {
      NotificationCenter.default.addObserver(self, selector: #selector(changed(_:)), name: name, object: nil)
    }
    DispatchQueue.global(qos: .userInitiated).async { [weak self] in
      guard let pipeline = VisualizerPipeline.shared, let renderer = VisualizerRenderer(pipeline) else { return }
      DispatchQueue.main.async { [weak self] in
        guard let self else { return }
        self.surface.device = pipeline.device
        self.renderer = renderer
        renderer.setCover(self.cover)
        self.update()
      }
    }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    surface.frame = bounds
    let length = max(1, bounds.width, bounds.height)
    let scale = min(traitCollection.displayScale, 1600 / length)
    surface.drawableSize = CGSize(width: floor(bounds.width * scale), height: floor(bounds.height * scale))
    update()
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    update()
  }

  @objc private func changed(_ notification: Notification) {
    update(stopping: notification.name == UIApplication.willResignActiveNotification)
  }

  private func update(stopping: Bool = false) {
    let visible = !stopping && window != nil && !bounds.isEmpty && !isHidden && renderer != nil
      && UIApplication.shared.applicationState == .active
    let moving = visible && scene.playing && !UIAccessibility.isReduceMotionEnabled
    let local = moving && !scene.remote
    if local != observing {
      observing = local
      let meter = SharedEngine.shared.spectrum
      if local { meter.beginObserving(visualizer: true) } else { meter.endObserving(visualizer: true) }
    }
    let studio = local && scene.mode == 2
    if studio != scope {
      scope = studio
      SharedEngine.shared.spectrum.observeStudio(studio)
    }
    let wake = visible && scene.playing && scene.keepAwake
    if awake != wake {
      awake = wake
      if wake && Self.wakeCount == 0 { Self.previousIdleSetting = UIApplication.shared.isIdleTimerDisabled }
      Self.wakeCount += wake ? 1 : -1
      UIApplication.shared.isIdleTimerDisabled = Self.wakeCount > 0 || Self.previousIdleSetting
    }
    #if os(iOS)
    surface.preferredFramesPerSecond = ProcessInfo.processInfo.isLowPowerModeEnabled ? 30 : (window?.screen.maximumFramesPerSecond ?? 60)
    #else
    surface.preferredFramesPerSecond = 60
    #endif
    surface.isPaused = !moving
    if !moving {
      last = 0
      if visible { surface.draw() }
    }
  }

  func mtkView(_ view: MTKView, drawableSizeWillChange size: CGSize) {}

  func draw(in view: MTKView) {
    guard let renderer, let drawable = view.currentDrawable else { return }
    let now = ProcessInfo.processInfo.systemUptime
    let elapsed = surface.isPaused ? 0 : max(0, now - anchor)
    let position = scene.positionMs + elapsed * scene.rate * 1000
    let dt = last == 0 ? 1 / 60 : min(0.1, now - last)
    last = now
    let frame = scene.remote ? RemoteVisualizer.shared.frame(at: now) : SharedEngine.shared.spectrum.visualizerFrame(at: now)
    let input = frame ?? VisualizerFrame()
    let u = scene.uniforms(position: position, dt: dt, frame: input)
    _ = renderer.draw(to: drawable.texture, drawable: drawable, input: input, uniforms: u)
  }
}
