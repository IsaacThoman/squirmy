import Foundation
import JavaScriptCore
import OpenGLES.ES3
import QuartzCore
import UIKit

/// Weak proxy so `CADisplayLink` never retains `MilkdropSurfaceView`.
private final class DisplayLinkProxy {
  weak var target: MilkdropSurfaceView?
  init(_ target: MilkdropSurfaceView) { self.target = target }
  @objc func tick(_ link: CADisplayLink) { target?.displayLinkTick(link) }
}

/// Native Apple TV / iOS MilkDrop renderer backed by `CAEAGLLayer` + `EAGLContext(api: .openGLES3)`
/// and `JavaScriptCore` executing Butterchurn + 100 precompiled MilkDrop presets on a dedicated
/// serial render queue.
final class MilkdropSurfaceView: UIView {
  override class var layerClass: AnyClass { CAEAGLLayer.self }

  private struct RenderSnapshot {
    var remote = false
    var playing = false
    var positionMs = 0.0
    var anchor = 0.0
    var rate = 1.0
    var syncOffsetMs = 0.0
    var presetId = ""
    var blendSeconds = 2.7
  }

  /// Owned exclusively by `renderQueue` so `deinit` and `teardown()` never race with GL/JS init.
  private final class RenderState {
    var glContext: EAGLContext?
    var bridge: MilkdropGLBridge?
    var jsContext: JSContext?
    var jsCanvas: JSValue?
    var jsRenderFn: JSValue?
    var jsLoadPresetFn: JSValue?
    var jsResizeFn: JSValue?
    var jsDisposeFn: JSValue?
    var jsMono: JSValue?
    var jsLeft: JSValue?
    var jsRight: JSValue?
    var defaultFramebuffer: GLuint = 0
    var colorRenderbuffer: GLuint = 0
    var backingWidth: GLint = 0
    var backingHeight: GLint = 0
    var initialized = false
    var disposed = false
    var loadedPresetId = ""
    var lastRenderUptime = 0.0
    var pcmLevels = MilkdropAudioLevels()
    let waveformSynth = MilkdropWaveformSynth()

    func disposeOnQueue() {
      guard !disposed else { return }
      disposed = true
      if let eagl = glContext {
        EAGLContext.setCurrent(eagl)
        jsDisposeFn?.call(withArguments: [])
        bridge?.disposeGLResources()
        if defaultFramebuffer != 0 {
          glDeleteFramebuffers(1, &defaultFramebuffer)
          defaultFramebuffer = 0
        }
        if colorRenderbuffer != 0 {
          glDeleteRenderbuffers(1, &colorRenderbuffer)
          colorRenderbuffer = 0
        }
        EAGLContext.setCurrent(nil)
      }
      glContext = nil
      bridge = nil
      jsContext = nil
      jsCanvas = nil
      jsRenderFn = nil
      jsLoadPresetFn = nil
      jsResizeFn = nil
      jsDisposeFn = nil
      jsMono = nil
      jsLeft = nil
      jsRight = nil
      initialized = false
    }
  }

  private let dimOverlay = UIView()
  private let renderQueue = DispatchQueue(label: "com.squirmy.milkdrop.render", qos: .userInteractive)
  private let renderState = RenderState()
  private let stateLock = NSLock()
  private var snapshot = RenderSnapshot()
  private var isRendering = false
  private var tornDown = false

  // Main-thread state
  private var displayLink: CADisplayLink?
  private var isVisible = false
  private var isMoving = false
  private var lastLayoutPixelSize = CGSize.zero

  private static let maxRenderDimension: CGFloat = 1280.0
  private static var cachedRuntimeScript: String?

  override init(frame: CGRect) {
    super.init(frame: frame)
    isUserInteractionEnabled = false
    accessibilityElementsHidden = true
    backgroundColor = .black

    if let eaglLayer = layer as? CAEAGLLayer {
      eaglLayer.isOpaque = true
      eaglLayer.drawableProperties = [
        kEAGLDrawablePropertyRetainedBacking: false,
        kEAGLDrawablePropertyColorFormat: kEAGLColorFormatRGBA8,
      ]
    }

    dimOverlay.isUserInteractionEnabled = false
    dimOverlay.backgroundColor = .black
    dimOverlay.alpha = 0
    addSubview(dimOverlay)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  deinit {
    displayLink?.invalidate()
    displayLink = nil
    teardown()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    dimOverlay.frame = bounds
    let maxSide = max(1.0, bounds.width, bounds.height)
    let scale = min(traitCollection.displayScale, Self.maxRenderDimension / maxSide)
    if let eaglLayer = layer as? CAEAGLLayer {
      eaglLayer.contentsScale = scale
    }
    let pixelSize = CGSize(width: floor(bounds.width * scale), height: floor(bounds.height * scale))
    guard pixelSize.width >= 1, pixelSize.height >= 1 else { return }
    if pixelSize != lastLayoutPixelSize {
      lastLayoutPixelSize = pixelSize
      guard let eaglLayer = layer as? CAEAGLLayer else { return }
      renderQueue.async { [weak self] in
        guard let self else { return }
        self.handleResizeOnQueue(layer: eaglLayer)
      }
    }
  }

  /// Updates scene parameters and active/moving playback state from the main thread.
  func configure(
    scene: VisualizerScene,
    anchor: TimeInterval,
    visible: Bool,
    moving: Bool,
    preferredFPS: Int
  ) {
    dimOverlay.alpha = CGFloat(max(0.0, min(1.0, scene.dim)) * 0.71)

    stateLock.lock()
    let presetChanged = snapshot.presetId != scene.presetId
    snapshot.remote = scene.remote
    snapshot.playing = scene.playing
    snapshot.positionMs = scene.positionMs
    snapshot.anchor = anchor
    snapshot.rate = scene.rate
    snapshot.syncOffsetMs = scene.syncOffsetMs
    snapshot.presetId = scene.presetId
    snapshot.blendSeconds = scene.blendSeconds
    let alreadyTornDown = tornDown
    stateLock.unlock()

    guard !alreadyTornDown else { return }

    let wasMoving = isMoving
    isVisible = visible
    isMoving = moving

    if visible {
      ensureStarted()
      if moving {
        if !wasMoving {
          let state = renderState
          renderQueue.async { state.lastRenderUptime = 0 }
        }
        startDisplayLink(preferredFPS: preferredFPS)
      } else {
        stopDisplayLink()
        if presetChanged {
          renderSingleFrame()
        }
      }
    } else {
      stopDisplayLink()
    }
  }

  /// Permanently stops rendering and releases GL + JS resources on the render queue.
  func teardown() {
    displayLink?.invalidate()
    displayLink = nil

    stateLock.lock()
    if tornDown {
      stateLock.unlock()
      return
    }
    tornDown = true
    stateLock.unlock()

    let state = renderState
    renderQueue.async {
      state.disposeOnQueue()
    }
  }

  // MARK: - Display link (main thread)

  private func startDisplayLink(preferredFPS: Int) {
    if let link = displayLink {
      if #available(iOS 15.0, tvOS 15.0, *) {
        let fps = Float(max(30, min(60, preferredFPS)))
        link.preferredFrameRateRange = CAFrameRateRange(minimum: 30, maximum: fps, preferred: fps)
      } else {
        link.preferredFramesPerSecond = max(30, min(60, preferredFPS))
      }
      link.isPaused = false
      return
    }
    let link = CADisplayLink(target: DisplayLinkProxy(self), selector: #selector(DisplayLinkProxy.tick(_:)))
    if #available(iOS 15.0, tvOS 15.0, *) {
      let fps = Float(max(30, min(60, preferredFPS)))
      link.preferredFrameRateRange = CAFrameRateRange(minimum: 30, maximum: fps, preferred: fps)
    } else {
      link.preferredFramesPerSecond = max(30, min(60, preferredFPS))
    }
    link.add(to: .main, forMode: .common)
    displayLink = link
  }

  private func stopDisplayLink() {
    displayLink?.isPaused = true
  }

  fileprivate func displayLinkTick(_ link: CADisplayLink) {
    guard isVisible, isMoving else {
      link.isPaused = true
      return
    }
    scheduleFrame(forceSingle: false)
  }

  private func renderSingleFrame() {
    guard isVisible else { return }
    scheduleFrame(forceSingle: true)
  }

  private func ensureStarted() {
    guard !bounds.isEmpty, let eaglLayer = layer as? CAEAGLLayer else { return }
    renderQueue.async { [weak self] in
      guard let self else { return }
      if !self.renderState.initialized {
        self.initializeOnQueue(layer: eaglLayer)
      }
    }
  }

  private func scheduleFrame(forceSingle: Bool) {
    stateLock.lock()
    if tornDown || isRendering {
      stateLock.unlock()
      return
    }
    isRendering = true
    let snap = snapshot
    stateLock.unlock()

    let eaglLayer = layer as? CAEAGLLayer
    renderQueue.async { [weak self] in
      guard let self else { return }
      defer {
        self.stateLock.lock()
        self.isRendering = false
        self.stateLock.unlock()
      }
      if !self.renderState.initialized, let eaglLayer {
        self.initializeOnQueue(layer: eaglLayer)
      }
      guard self.renderState.initialized, !self.renderState.disposed else { return }
      self.renderFrameOnQueue(snapshot: snap, forceSingle: forceSingle)
    }
  }

  // MARK: - GL & JS Initialization (renderQueue)

  private static func loadRuntimeScript() -> String? {
    if let cached = cachedRuntimeScript { return cached }
    let hostBundles: [Bundle] = [Bundle(for: MilkdropSurfaceView.self), Bundle.main]
    for host in hostBundles {
      if let nestedURL = host.url(forResource: "SquirmyAudioEngineResources", withExtension: "bundle"),
         let nestedBundle = Bundle(url: nestedURL),
         let url = nestedBundle.url(forResource: "milkdrop-runtime", withExtension: "js"),
         let script = try? String(contentsOf: url, encoding: .utf8) {
        cachedRuntimeScript = script
        return script
      }
      if let url = host.url(forResource: "milkdrop-runtime", withExtension: "js"),
         let script = try? String(contentsOf: url, encoding: .utf8) {
        cachedRuntimeScript = script
        return script
      }
    }
    NSLog("[MilkDrop] Could not locate milkdrop-runtime.js in app or pod resource bundle")
    return nil
  }

  private func initializeOnQueue(layer: CAEAGLLayer) {
    stateLock.lock()
    let dead = tornDown
    let initialSnap = snapshot
    stateLock.unlock()
    guard !dead, !renderState.disposed, !renderState.initialized else { return }

    guard let eagl = EAGLContext(api: .openGLES3) else {
      NSLog("[MilkDrop] EAGLContext(api: .openGLES3) unavailable")
      return
    }
    guard EAGLContext.setCurrent(eagl) else {
      NSLog("[MilkDrop] Failed to activate EAGLContext")
      return
    }
    renderState.glContext = eagl

    glGenFramebuffers(1, &renderState.defaultFramebuffer)
    glGenRenderbuffers(1, &renderState.colorRenderbuffer)
    guard allocateBackingStorageOnQueue(layer: layer) else {
      NSLog("[MilkDrop] Failed to allocate CAEAGLLayer backing renderbuffer")
      return
    }

    guard let script = Self.loadRuntimeScript() else { return }
    guard let vm = JSVirtualMachine(), let ctx = JSContext(virtualMachine: vm) else {
      NSLog("[MilkDrop] Failed to create JSContext")
      return
    }
    ctx.exceptionHandler = { _, exception in
      NSLog("[MilkDrop JS exception] %@", exception?.toString() ?? "unknown")
    }

    let glBridge = MilkdropGLBridge()
    glBridge.defaultFramebuffer = renderState.defaultFramebuffer
    let glObject = glBridge.install(in: ctx)

    let canvas = JSValue(newObjectIn: ctx)!
    canvas.setObject(NSNumber(value: renderState.backingWidth), forKeyedSubscript: "width" as NSString)
    canvas.setObject(NSNumber(value: renderState.backingHeight), forKeyedSubscript: "height" as NSString)
    let getContext: @convention(block) (String) -> JSValue? = { type in
      if type == "webgl2" || type == "webgl" || type == "experimental-webgl" {
        return glObject
      }
      return nil
    }
    canvas.setObject(unsafeBitCast(getContext, to: AnyObject.self), forKeyedSubscript: "getContext" as NSString)

    ctx.evaluateScript(script)

    guard let runtime = ctx.globalObject?.forProperty("__squirmyMilkdrop"),
          !runtime.isUndefined, !runtime.isNull else {
      NSLog("[MilkDrop] __squirmyMilkdrop global not found after evaluating runtime script")
      return
    }

    guard let initFn = runtime.forProperty("init"),
          let loadFn = runtime.forProperty("loadPreset"),
          let resizeFn = runtime.forProperty("resize"),
          let renderFn = runtime.forProperty("render"),
          let disposeFn = runtime.forProperty("dispose") else {
      NSLog("[MilkDrop] Missing runtime API methods on __squirmyMilkdrop")
      return
    }

    let ok = initFn.call(
      withArguments: [canvas, Int(renderState.backingWidth), Int(renderState.backingHeight), 1, 48, 36]
    )?.toBool() ?? false
    guard ok else {
      NSLog("[MilkDrop] __squirmyMilkdrop.init failed")
      return
    }

    let initialPreset = initialSnap.presetId
    if !initialPreset.isEmpty {
      loadFn.call(withArguments: [initialPreset, 0])
      renderState.loadedPresetId = initialPreset
    } else {
      renderState.loadedPresetId = runtime.forProperty("currentPresetId")?.call(withArguments: [])?.toString() ?? ""
    }

    renderState.bridge = glBridge
    renderState.jsContext = ctx
    renderState.jsCanvas = canvas
    renderState.jsRenderFn = renderFn
    renderState.jsLoadPresetFn = loadFn
    renderState.jsResizeFn = resizeFn
    renderState.jsDisposeFn = disposeFn
    renderState.jsMono = ctx.evaluateScript("new Uint8Array(\(MilkdropAudioLevels.fftSize))")
    renderState.jsLeft = ctx.evaluateScript("new Uint8Array(\(MilkdropAudioLevels.fftSize))")
    renderState.jsRight = ctx.evaluateScript("new Uint8Array(\(MilkdropAudioLevels.fftSize))")
    renderState.initialized = true
    renderState.lastRenderUptime = 0

    // Draw an opening frame immediately so paused views are never blank black.
    renderFrameOnQueue(snapshot: initialSnap, forceSingle: true)
  }

  @discardableResult
  private func allocateBackingStorageOnQueue(layer: CAEAGLLayer) -> Bool {
    guard let eagl = renderState.glContext else { return false }
    glBindFramebuffer(GLenum(GL_FRAMEBUFFER), renderState.defaultFramebuffer)
    glBindRenderbuffer(GLenum(GL_RENDERBUFFER), renderState.colorRenderbuffer)
    guard eagl.renderbufferStorage(Int(GL_RENDERBUFFER), from: layer) else { return false }
    glFramebufferRenderbuffer(
      GLenum(GL_FRAMEBUFFER),
      GLenum(GL_COLOR_ATTACHMENT0),
      GLenum(GL_RENDERBUFFER),
      renderState.colorRenderbuffer
    )
    var w: GLint = 0
    var h: GLint = 0
    glGetRenderbufferParameteriv(GLenum(GL_RENDERBUFFER), GLenum(GL_RENDERBUFFER_WIDTH), &w)
    glGetRenderbufferParameteriv(GLenum(GL_RENDERBUFFER), GLenum(GL_RENDERBUFFER_HEIGHT), &h)
    guard w > 0, h > 0 else { return false }
    let status = glCheckFramebufferStatus(GLenum(GL_FRAMEBUFFER))
    guard status == GLenum(GL_FRAMEBUFFER_COMPLETE) else {
      NSLog("[MilkDrop] Incomplete framebuffer: 0x%x", status)
      return false
    }
    renderState.backingWidth = w
    renderState.backingHeight = h
    return true
  }

  private func handleResizeOnQueue(layer: CAEAGLLayer) {
    stateLock.lock()
    let dead = tornDown
    let snap = snapshot
    stateLock.unlock()
    guard !dead, !renderState.disposed else { return }

    if !renderState.initialized {
      initializeOnQueue(layer: layer)
      return
    }
    guard let eagl = renderState.glContext, EAGLContext.setCurrent(eagl) else { return }
    let prevW = renderState.backingWidth
    let prevH = renderState.backingHeight
    guard allocateBackingStorageOnQueue(layer: layer) else { return }
    if renderState.backingWidth != prevW || renderState.backingHeight != prevH {
      renderState.jsCanvas?.setObject(NSNumber(value: renderState.backingWidth), forKeyedSubscript: "width" as NSString)
      renderState.jsCanvas?.setObject(NSNumber(value: renderState.backingHeight), forKeyedSubscript: "height" as NSString)
      renderState.jsResizeFn?.call(withArguments: [Int(renderState.backingWidth), Int(renderState.backingHeight), 1])
      renderFrameOnQueue(snapshot: snap, forceSingle: true)
    }
  }

  // MARK: - Per-frame render (renderQueue)

  private func writeTypedArray(_ jsArray: JSValue?, bytes: [UInt8], in ctx: JSContext) {
    guard let jsArray, let ctxRef = ctx.jsGlobalContextRef else { return }
    guard let base = JSObjectGetTypedArrayBytesPtr(ctxRef, jsArray.jsValueRef, nil) else { return }
    let offset = JSObjectGetTypedArrayByteOffset(ctxRef, jsArray.jsValueRef, nil)
    let len = JSObjectGetTypedArrayByteLength(ctxRef, jsArray.jsValueRef, nil)
    let count = min(len, bytes.count)
    bytes.withUnsafeBytes { src in
      guard let srcPtr = src.baseAddress else { return }
      memcpy(base.advanced(by: offset), srcPtr, count)
    }
  }

  private func renderFrameOnQueue(snapshot: RenderSnapshot, forceSingle: Bool) {
    guard let eagl = renderState.glContext,
          let ctx = renderState.jsContext,
          let renderFn = renderState.jsRenderFn,
          let jsMono = renderState.jsMono,
          let jsLeft = renderState.jsLeft,
          let jsRight = renderState.jsRight,
          EAGLContext.setCurrent(eagl) else { return }

    // Apply preset changes with Butterchurn's native smooth crossfade.
    if !snapshot.presetId.isEmpty && snapshot.presetId != renderState.loadedPresetId {
      renderState.loadedPresetId = snapshot.presetId
      let blend = max(0.0, snapshot.blendSeconds)
      renderState.jsLoadPresetFn?.call(withArguments: [snapshot.presetId, blend])
    }

    let now = ProcessInfo.processInfo.systemUptime
    let dt: Double
    if forceSingle || renderState.lastRenderUptime <= 0 {
      dt = 1.0 / 60.0
    } else {
      dt = max(1.0 / 240.0, min(0.1, now - renderState.lastRenderUptime))
    }
    renderState.lastRenderUptime = forceSingle ? 0 : now

    // Choose genuine local raw stereo PCM when playing locally, or SVIS waveform synth when remote.
    let levels: MilkdropAudioLevels
    if snapshot.playing {
      if snapshot.remote {
        let elapsed = max(0.0, now - snapshot.anchor)
        let fallbackPos = snapshot.positionMs + elapsed * snapshot.rate * 1000.0
        let sampled = RemoteVisualizer.shared.sample(
          at: now,
          fallbackPositionMs: fallbackPos,
          offsetMs: snapshot.syncOffsetMs
        )
        if let frame = sampled.frame {
          levels = renderState.waveformSynth.synthesize(frame: frame, dtSeconds: dt)
        } else {
          renderState.pcmLevels.fillSilence()
          levels = renderState.pcmLevels
        }
      } else if let frame = SharedEngine.shared.spectrum.visualizerFrame(at: now) {
        if MilkdropAudioLevels.fillFromPCM(left: frame.pcmLeft, right: frame.pcmRight, into: &renderState.pcmLevels) {
          levels = renderState.pcmLevels
        } else {
          levels = renderState.waveformSynth.synthesize(frame: frame, dtSeconds: dt)
        }
      } else {
        renderState.pcmLevels.fillSilence()
        levels = renderState.pcmLevels
      }
    } else {
      renderState.pcmLevels.fillSilence()
      levels = renderState.pcmLevels
    }

    writeTypedArray(jsMono, bytes: levels.timeByteArray, in: ctx)
    writeTypedArray(jsLeft, bytes: levels.timeByteArrayL, in: ctx)
    writeTypedArray(jsRight, bytes: levels.timeByteArrayR, in: ctx)

    renderFn.call(withArguments: [dt, jsMono, jsLeft, jsRight])

    glBindRenderbuffer(GLenum(GL_RENDERBUFFER), renderState.colorRenderbuffer)
    eagl.presentRenderbuffer(Int(GL_RENDERBUFFER))
  }
}
