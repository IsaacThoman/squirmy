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
  @Field var dim = 0.0
  @Field var anchorMs = 0.0
  @Field var positionMs = 0.0
  @Field var rate = 1.0
  @Field var energy = 0.5
  @Field var introEndMs = 0.0
  @Field var outroStartMs = 0.0
  @Field var bpm = 0.0
  @Field var beatOffsetMs = 0.0
  @Field var syncOffsetMs = 0.0
  @Field var mode = "liquid"
  @Field var presetId = ""
  @Field var blendSeconds = 2.7

  func uniforms(position: Double, motion: VisualizerMotion) -> [Float] {
    let section: Float = position < introEndMs ? 0 : (outroStartMs > 0 && position >= outroStartMs ? 2 : 1)
    var u: [Float] = [0, 0, Float(position / 1000), Float(dim)]
    for i in 0..<4 {
      if palette.count == 12 { u += palette[(3 * i)..<(3 * i + 3)].map(Float.init) }
      else { u += [0.3, 0.4, 0.8] }
      u.append(0)
    }
    u += [motion.sub, motion.bass, motion.mid, motion.high]
    u += [motion.onset, motion.centroid, motion.vocal, Float(energy)]
    u += [section, motion.width, motion.beatPulse, motion.flowPhase]
    return u
  }
}

/// Shared asymmetric attack/release envelope smoother and beat-phase integrator (mirrors client-core).
struct VisualizerMotion {
  var sub: Float = 0
  var bass: Float = 0
  var mid: Float = 0
  var vocal: Float = 0
  var high: Float = 0
  var onset: Float = 0
  var centroid: Float = 0.5
  var width: Float = 0
  var energy: Float = 0
  var beatPulse: Float = 0
  var flowPhase: Float = 0

  private static func follow(_ current: Float, _ target: Float, dt: Float, attack: Float, release: Float) -> Float {
    let tau = target > current ? attack : release
    let k = 1 - exp(-dt / max(1e-4, tau))
    return current + (target - current) * k
  }

  mutating func step(frame: VisualizerFrame, dtSeconds: Double, positionMs: Double, bpm: Double, beatOffsetMs: Double) {
    let dt = Float(max(0, min(0.1, dtSeconds)))
    sub = Self.follow(sub, frame.sub, dt: dt, attack: 0.012, release: 0.16)
    bass = Self.follow(bass, frame.bass, dt: dt, attack: 0.014, release: 0.17)
    mid = Self.follow(mid, frame.mid, dt: dt, attack: 0.018, release: 0.14)
    vocal = Self.follow(vocal, frame.vocal, dt: dt, attack: 0.018, release: 0.15)
    high = Self.follow(high, frame.high, dt: dt, attack: 0.01, release: 0.095)
    onset = Self.follow(onset, frame.onset, dt: dt, attack: 0.006, release: 0.19)
    centroid = Self.follow(centroid, frame.centroid, dt: dt, attack: 0.06, release: 0.06)
    width = Self.follow(width, frame.width, dt: dt, attack: 0.08, release: 0.08)
    let instant = 0.35 * sub + 0.3 * bass + 0.2 * mid + 0.15 * high
    energy = Self.follow(energy, instant, dt: dt, attack: 0.12, release: 0.36)

    if bpm > 40 && bpm < 240 {
      let periodMs = 60_000.0 / bpm
      let shifted = positionMs - beatOffsetMs
      let rem = shifted.truncatingRemainder(dividingBy: periodMs)
      let phase = (rem < 0 ? rem + periodMs : rem) / periodMs
      let gridPulse = Float(exp(-phase / 0.22))
      let weight = 0.25 + 0.75 * min(1, sub * 0.7 + bass * 0.5)
      beatPulse = Self.follow(beatPulse, gridPulse * weight, dt: dt, attack: 0.015, release: 0.12)
    } else {
      beatPulse = Self.follow(beatPulse, min(1, sub * 0.65 + onset * 0.5), dt: dt, attack: 0.015, release: 0.16)
    }
    flowPhase += dt * (0.16 + 0.34 * energy + 0.24 * bass + 0.22 * onset)
  }
}

/// Holds either a pre-computed `SVIS` v1 binary envelope + precision PLL sync anchor
/// (evaluated natively at 60/120 fps) or a legacy live frame fallback.
final class RemoteVisualizer {
  static let shared = RemoteVisualizer()
  private static let headerBytes = 16
  private static let magic: UInt32 = 0x53495653
  private static let slewSnapMs = 60.0
  private static let slewTauSec = 0.25

  private let lock = NSLock()
  private var time = 0.0
  private var latest: VisualizerFrame?
  private var envelope = Data()
  private var hopMs = 20.0
  private var strideBytes = 40
  private var frameCount = 0
  private var hasSync = false
  private var syncPosMs = 0.0
  private var syncUptime = 0.0
  private var syncRate = 0.0
  private var slewMs = 0.0
  private var slewUptime = 0.0

  func set(_ values: [Double]?) {
    let frame = VisualizerFrame(remote: values)
    lock.lock()
    latest = frame
    time = ProcessInfo.processInfo.systemUptime
    lock.unlock()
  }

  func setEnvelope(_ data: Data?) {
    lock.lock()
    defer { lock.unlock() }
    guard let data, data.count >= Self.headerBytes else {
      envelope = Data()
      frameCount = 0
      return
    }
    let header = data.withUnsafeBytes { (ptr: UnsafeRawBufferPointer) -> (UInt32, UInt8, Int, Int) in
      let magic = UInt32(ptr[0]) | (UInt32(ptr[1]) << 8) | (UInt32(ptr[2]) << 16) | (UInt32(ptr[3]) << 24)
      return (magic, ptr[4], Int(ptr[5]), Int(ptr[6]))
    }
    let (m, version, hop, stride) = header
    guard m == Self.magic, version == 1, hop > 0, stride >= 40 else {
      envelope = Data()
      frameCount = 0
      return
    }
    envelope = data
    hopMs = Double(hop)
    strideBytes = stride
    frameCount = (data.count - Self.headerBytes) / stride
  }

  func setSync(_ sync: (positionMs: Double, anchorMs: Double, rate: Double)?) {
    let nowUptime = ProcessInfo.processInfo.systemUptime
    let nowEpochMs = Date().timeIntervalSince1970 * 1000
    lock.lock()
    defer { lock.unlock() }
    guard let sync else {
      hasSync = false
      slewMs = 0
      return
    }
    let ageMs = max(0, nowEpochMs - sync.anchorMs)
    let targetPos = sync.positionMs + ageMs * sync.rate
    if hasSync && syncRate > 0 && sync.rate > 0 {
      let current = predictedPositionLocked(at: nowUptime)
      let error = current - targetPos
      if abs(error) < Self.slewSnapMs {
        slewMs = error
        slewUptime = nowUptime
      } else {
        slewMs = 0
      }
    } else {
      slewMs = 0
    }
    syncPosMs = targetPos
    syncUptime = nowUptime
    syncRate = sync.rate
    hasSync = true
  }

  func sample(at now: TimeInterval, fallbackPositionMs: Double, offsetMs: Double) -> (positionMs: Double, frame: VisualizerFrame?) {
    lock.lock()
    defer { lock.unlock() }
    let pos = max(0, (hasSync ? predictedPositionLocked(at: now) : fallbackPositionMs) + offsetMs)
    if frameCount > 0, let sampled = sampleEnvelopeLocked(atMs: pos) {
      return (pos, sampled)
    }
    return (pos, now - time < 0.5 ? latest : nil)
  }

  private func predictedPositionLocked(at now: TimeInterval) -> Double {
    let dtMs = max(0, (now - syncUptime) * 1000)
    var pos = syncPosMs + dtMs * syncRate
    if slewMs != 0 {
      let rem = slewMs * exp(-max(0, now - slewUptime) / Self.slewTauSec)
      if abs(rem) < 0.25 { slewMs = 0 } else { pos += rem }
    }
    return pos
  }

  private func sampleEnvelopeLocked(atMs positionMs: Double) -> VisualizerFrame? {
    guard frameCount > 0, positionMs.isFinite else { return nil }
    let exact = max(0, positionMs) / hopMs
    let maxIdx = frameCount - 1
    let i0 = min(maxIdx, Int(exact))
    let i1 = min(maxIdx, i0 + 1)
    let alpha = Float(max(0, min(1, exact - Double(i0))))
    let inv = 1 - alpha
    let o0 = Self.headerBytes + i0 * strideBytes
    let o1 = Self.headerBytes + i1 * strideBytes
    guard o1 + 40 <= envelope.count else { return nil }
    var frame = VisualizerFrame()
    let scale: Float = 1 / 255
    envelope.withUnsafeBytes { (raw: UnsafeRawBufferPointer) in
      for i in 0..<32 {
        let v = (Float(raw[o0 + i]) * inv + Float(raw[o1 + i]) * alpha) * scale
        frame.bands[i * 2] = v
        frame.bands[i * 2 + 1] = v
      }
      frame.onset = (Float(raw[o0 + 35]) * inv + Float(raw[o1 + 35]) * alpha) * scale
      frame.leftRms = (Float(raw[o0 + 36]) * inv + Float(raw[o1 + 36]) * alpha) * scale
      frame.rightRms = (Float(raw[o0 + 37]) * inv + Float(raw[o1 + 37]) * alpha) * scale
      frame.width = (Float(raw[o0 + 38]) * inv + Float(raw[o1 + 38]) * alpha) * scale
      frame.centroid = (Float(raw[o0 + 39]) * inv + Float(raw[o1 + 39]) * alpha) * scale
    }
    return frame
  }
}

final class VisualizerView: ExpoView, MTKViewDelegate {
  private let surface = MTKView()
  private var milkdropView: MilkdropSurfaceView?
  private var renderer: VisualizerRenderer?
  private var motion = VisualizerMotion()
  private var lastDraw = 0.0
  private var anchor = 0.0
  private var observing = false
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

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    isUserInteractionEnabled = false
    accessibilityElementsHidden = true
    surface.isPaused = true
    surface.autoResizeDrawable = false
    surface.delegate = self
    addSubview(surface)
    for name in [UIApplication.didBecomeActiveNotification, UIApplication.willResignActiveNotification,
                 UIApplication.didReceiveMemoryWarningNotification,
                 UIAccessibility.reduceMotionStatusDidChangeNotification, .NSProcessInfoPowerStateDidChange] {
      NotificationCenter.default.addObserver(self, selector: #selector(changed(_:)), name: name, object: nil)
    }
    DispatchQueue.global(qos: .userInitiated).async { [weak self] in
      guard let pipeline = VisualizerPipeline.shared, let renderer = VisualizerRenderer(pipeline) else { return }
      DispatchQueue.main.async { [weak self] in
        guard let self else { return }
        self.surface.device = pipeline.device
        self.renderer = renderer
        self.update()
      }
    }
  }

  deinit {
    NotificationCenter.default.removeObserver(self)
    milkdropView?.teardown()
    milkdropView = nil
    if observing {
      observing = false
      SharedEngine.shared.spectrum.endObserving(visualizer: true)
    }
    if awake {
      awake = false
      Self.wakeCount = max(0, Self.wakeCount - 1)
      UIApplication.shared.isIdleTimerDisabled = Self.wakeCount > 0 || Self.previousIdleSetting
    }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    surface.frame = bounds
    milkdropView?.frame = bounds
    let length = max(1, bounds.width, bounds.height)
    let scale = min(traitCollection.displayScale, 1600 / length)
    surface.drawableSize = CGSize(width: floor(bounds.width * scale), height: floor(bounds.height * scale))
    update()
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil {
      teardownMilkdrop()
    }
    update()
  }

  @objc private func changed(_ notification: Notification) {
    if notification.name == UIApplication.didReceiveMemoryWarningNotification, scene.mode != "milkdrop" {
      teardownMilkdrop()
      return
    }
    update(stopping: notification.name == UIApplication.willResignActiveNotification)
  }

  private func ensureMilkdropView() -> MilkdropSurfaceView {
    if let existing = milkdropView { return existing }
    let view = MilkdropSurfaceView(frame: bounds)
    addSubview(view)
    milkdropView = view
    return view
  }

  private func teardownMilkdrop() {
    guard let view = milkdropView else { return }
    view.teardown()
    view.removeFromSuperview()
    milkdropView = nil
  }

  private func update(stopping: Bool = false) {
    let isMilkdrop = scene.mode == "milkdrop"
    let baseVisible = !stopping && window != nil && !bounds.isEmpty && !isHidden
      && UIApplication.shared.applicationState == .active
    let liquidVisible = baseVisible && !isMilkdrop && renderer != nil
    let milkdropVisible = baseVisible && isMilkdrop
    let activeVisible = isMilkdrop ? milkdropVisible : liquidVisible
    let moving = activeVisible && scene.playing && !UIAccessibility.isReduceMotionEnabled
    let local = moving && !scene.remote
    if local != observing {
      observing = local
      let meter = SharedEngine.shared.spectrum
      if local { meter.beginObserving(visualizer: true) } else { meter.endObserving(visualizer: true) }
    }
    let wake = activeVisible && scene.playing && scene.keepAwake
    if awake != wake {
      awake = wake
      if wake && Self.wakeCount == 0 { Self.previousIdleSetting = UIApplication.shared.isIdleTimerDisabled }
      Self.wakeCount = max(0, Self.wakeCount + (wake ? 1 : -1))
      UIApplication.shared.isIdleTimerDisabled = Self.wakeCount > 0 || Self.previousIdleSetting
    }
    #if os(iOS)
    let preferredFPS = ProcessInfo.processInfo.isLowPowerModeEnabled ? 30 : (window?.screen.maximumFramesPerSecond ?? 60)
    #else
    let preferredFPS = 60
    #endif

    if isMilkdrop {
      surface.isPaused = true
      surface.isHidden = true
      lastDraw = 0
      let view = ensureMilkdropView()
      view.frame = bounds
      view.isHidden = false
      view.configure(
        scene: scene,
        anchor: anchor,
        visible: milkdropVisible,
        moving: moving,
        preferredFPS: preferredFPS
      )
    } else {
      if let view = milkdropView {
        view.configure(scene: scene, anchor: anchor, visible: false, moving: false, preferredFPS: preferredFPS)
        view.isHidden = true
      }
      surface.isHidden = false
      surface.preferredFramesPerSecond = preferredFPS
      surface.isPaused = !moving
      if !moving {
        lastDraw = 0
        if liquidVisible { surface.draw() }
      }
    }
  }

  func mtkView(_ view: MTKView, drawableSizeWillChange size: CGSize) {}

  func draw(in view: MTKView) {
    guard let renderer, let drawable = view.currentDrawable else { return }
    let now = ProcessInfo.processInfo.systemUptime
    let dt = lastDraw > 0 ? min(0.1, max(0, now - lastDraw)) : (1.0 / 60.0)
    lastDraw = now
    let elapsed = surface.isPaused ? 0 : max(0, now - anchor)
    let fallbackPosition = scene.positionMs + elapsed * scene.rate * 1000
    let position: Double
    let frame: VisualizerFrame?
    if scene.remote {
      let sampled = RemoteVisualizer.shared.sample(at: now, fallbackPositionMs: fallbackPosition, offsetMs: scene.syncOffsetMs)
      position = sampled.positionMs
      frame = sampled.frame
    } else {
      position = fallbackPosition
      frame = SharedEngine.shared.spectrum.visualizerFrame(at: now)
    }
    motion.step(frame: frame ?? VisualizerFrame(), dtSeconds: dt, positionMs: position, bpm: scene.bpm, beatOffsetMs: scene.beatOffsetMs)
    let u = scene.uniforms(position: position, motion: motion)
    renderer.draw(drawable: drawable, uniforms: u)
  }
}
