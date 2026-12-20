import CoreGraphics
import ExpoModulesCore
import Metal
import MetalKit
import UIKit

/**
 * Full-screen and ambient Metal GPU music visualizer for iOS and tvOS.
 *
 * Pulls live 64-band + stereo waveform snapshots directly from `SharedEngine.shared.spectrum`
 * (or `SharedEngine.shared.remoteVisualizer` when `remote` is true) inside `MTKViewDelegate.draw(in:)`
 * on `CADisplayLink` with zero JavaScript bridge traffic per frame.
 */
final class VisualizerView: ExpoView, MTKViewDelegate {
  private var mtkView: MTKView?
  private var commandQueue: MTLCommandQueue?
  private var renderer: MetalVisualizerRenderer?

  private let audioProcessor = VisualizerAudioProcessor()
  private var audioFrame = VisualizerFrame()
  private var elapsedSec: Double = 0
  private var lastDrawUptime: TimeInterval?

  private var mode: VisualizerMode = .liquidAura
  private var observingRich = false
  private var isInBackground = false
  private var observers: [NSObjectProtocol] = []

  // Palette & artwork state
  private var explicitPalette: VisualizerPalette?
  private var thumbhashPalette: VisualizerPalette?
  private var decodedThumbHash: (width: Int, height: Int, rgba: [UInt8])?
  private var resolvedPalette: VisualizerPalette = .default
  private var coverDownloadTask: URLSessionDataTask?
  private var coverRequestGeneration: UInt64 = 0
  private var loadedCoverUri: String?
  private var loadingCoverUri: String?

  // MARK: - Expo Props

  var playing: Bool = false

  var overlayDim: Double = 0

  var reducedMotion: Bool = false {
    didSet {
      if reducedMotion != oldValue { updateFrameRate() }
    }
  }

  var ambient: Bool = false {
    didSet {
      if ambient != oldValue { updateFrameRate() }
    }
  }

  var lightMode: Bool = false

  var paletteHex: [String]? = nil {
    didSet {
      guard paletteHex != oldValue else { return }
      explicitPalette = paletteHex.flatMap(VisualizerPalette.fromHexStrings)
      refreshPalette()
    }
  }

  var thumbhash: String? = nil {
    didSet {
      guard thumbhash != oldValue else { return }
      handleThumbHashChange()
    }
  }

  var coverUri: String? = nil {
    didSet {
      guard coverUri != oldValue else { return }
      handleCoverUriChange()
    }
  }

  var bpm: Double? = nil
  var beatOffsetMs: Double? = nil
  var energy: Double? = nil
  var danceability: Double? = nil
  var introEndMs: Double? = nil
  var outroStartMs: Double? = nil
  var keyIndex: Int? = nil

  var positionMs: Double = 0
  var positionAt: Double = 0
  var playbackRate: Double = 1

  var remote: Bool = false {
    didSet {
      if remote != oldValue { updateRunningState() }
    }
  }

  var covered: Bool = false {
    didSet {
      if covered != oldValue { updateRunningState() }
    }
  }

  var serverOffsetMs: Double = 0

  override var isHidden: Bool {
    didSet {
      if isHidden != oldValue { updateRunningState() }
    }
  }

  override var alpha: CGFloat {
    didSet {
      if alpha != oldValue { updateRunningState() }
    }
  }

  // MARK: - Init & Teardown

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    isUserInteractionEnabled = false
    isAccessibilityElement = false
    isOpaque = true
    backgroundColor = UIColor(red: 0.05, green: 0.06, blue: 0.11, alpha: 1)
    isInBackground = UIApplication.shared.applicationState == .background

    if let device = MTLCreateSystemDefaultDevice(),
       let queue = device.makeCommandQueue(),
       let renderer = try? MetalVisualizerRenderer(device: device) {
      self.commandQueue = queue
      self.renderer = renderer

      let view = MTKView(frame: bounds, device: device)
      view.colorPixelFormat = .bgra8Unorm
      view.framebufferOnly = true
      view.isOpaque = true
      view.clearColor = MTLClearColor(red: 0.05, green: 0.06, blue: 0.11, alpha: 1)
      view.enableSetNeedsDisplay = false
      view.isPaused = true
      view.autoResizeDrawable = true
      view.isUserInteractionEnabled = false
      view.isAccessibilityElement = false
      view.delegate = self
      addSubview(view)
      self.mtkView = view
    }

    registerNotifications()
    updateFrameRate()
  }

  deinit {
    observers.forEach(NotificationCenter.default.removeObserver)
    coverDownloadTask?.cancel()
    mtkView?.isPaused = true
    mtkView?.delegate = nil
    if observingRich {
      SharedEngine.shared.spectrum.endRichObserving()
    }
  }

  // MARK: - Public Prop Helpers

  func setMode(_ raw: String) {
    let next = VisualizerMode(rawValue: raw) ?? .liquidAura
    guard next != mode else { return }
    mode = next
    if mode.usesCover {
      maybeLoadCoverArtwork()
    }
  }

  // MARK: - View Lifecycle

  override func layoutSubviews() {
    super.layoutSubviews()
    mtkView?.frame = bounds
    updateRunningState()
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    updateFrameRate()
    updateRunningState()
  }

  // MARK: - Notifications, Power & Running State

  private func registerNotifications() {
    let center = NotificationCenter.default
    observers = [
      center.addObserver(forName: .NSProcessInfoPowerStateDidChange, object: nil, queue: .main) { [weak self] _ in
        self?.updateFrameRate()
      },
      center.addObserver(forName: UIAccessibility.reduceMotionStatusDidChangeNotification, object: nil, queue: .main) { [weak self] _ in
        self?.updateFrameRate()
      },
      center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
        self?.isInBackground = true
        self?.updateRunningState()
      },
      center.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in
        self?.isInBackground = false
        self?.updateFrameRate()
        self?.updateRunningState()
      },
    ]
  }

  private func updateFrameRate() {
    guard let mtkView else { return }
    let effectiveReduced = reducedMotion || UIAccessibility.isReduceMotionEnabled
    let lowPower = ProcessInfo.processInfo.isLowPowerModeEnabled
    let screenScale = window?.screen.scale ?? mtkView.contentScaleFactor
    let screenMaxFps = window?.screen.maximumFramesPerSecond ?? 60

    let targetFps: Int
    if effectiveReduced {
      targetFps = 20
    } else if lowPower {
      targetFps = 30
    } else if ambient {
      targetFps = 30
    } else {
      targetFps = max(60, min(120, screenMaxFps))
    }

    mtkView.preferredFramesPerSecond = targetFps
    if screenScale > 0 {
      let desiredScale = (ambient || lowPower) ? min(screenScale, 1.5) : screenScale
      if abs(mtkView.contentScaleFactor - desiredScale) > 0.01 {
        mtkView.contentScaleFactor = desiredScale
      }
    }
  }

  private func updateRunningState() {
    let shouldRun = window != nil && !covered && !isHidden && alpha >= 0.01 && !isInBackground
    mtkView?.isPaused = !shouldRun
    if !shouldRun {
      lastDrawUptime = nil
    }

    let shouldObserveRich = shouldRun && !remote
    if shouldObserveRich != observingRich {
      observingRich = shouldObserveRich
      if shouldObserveRich {
        SharedEngine.shared.spectrum.beginRichObserving()
      } else {
        SharedEngine.shared.spectrum.endRichObserving()
      }
    }
  }

  // MARK: - Palette & Cover Artwork

  private func refreshPalette() {
    resolvedPalette = explicitPalette ?? thumbhashPalette ?? .default
  }

  private func handleThumbHashChange() {
    guard let hash = thumbhash, !hash.isEmpty,
          let decoded = VisualizerPalette.decodeThumbHash(hash) else {
      decodedThumbHash = nil
      thumbhashPalette = nil
      refreshPalette()
      if loadedCoverUri == nil {
        renderer?.clearCover()
      }
      return
    }
    decodedThumbHash = decoded
    thumbhashPalette = VisualizerPalette.extract(fromRGBA: decoded.rgba)
    refreshPalette()

    // Immediately populate uCoverTex with decoded ThumbHash RGBA so cover-stage never shows a blank frame.
    if loadedCoverUri == nil || loadedCoverUri != coverUri {
      renderer?.updateCoverRGBA(decoded.rgba, width: decoded.width, height: decoded.height)
    }
  }

  private func handleCoverUriChange() {
    coverDownloadTask?.cancel()
    coverDownloadTask = nil
    coverRequestGeneration &+= 1
    loadingCoverUri = nil
    loadedCoverUri = nil

    if let decoded = decodedThumbHash {
      renderer?.updateCoverRGBA(decoded.rgba, width: decoded.width, height: decoded.height)
    } else if coverUri == nil || coverUri?.isEmpty == true {
      renderer?.clearCover()
    }

    if mode.usesCover {
      maybeLoadCoverArtwork()
    }
  }

  private func maybeLoadCoverArtwork() {
    guard let uri = coverUri, !uri.isEmpty else { return }
    guard loadedCoverUri != uri, loadingCoverUri != uri else { return }
    guard let url = URL(string: uri) else { return }

    coverDownloadTask?.cancel()
    coverRequestGeneration &+= 1
    let generation = coverRequestGeneration
    loadingCoverUri = uri

    let task = URLSession.shared.dataTask(with: url) { [weak self] data, _, _ in
      guard let data, !data.isEmpty,
            let rgba = Self.decodeCoverRGBA(from: data, side: 256) else { return }
      DispatchQueue.main.async { [weak self] in
        guard let self,
              self.coverRequestGeneration == generation,
              self.coverUri == uri else { return }
        self.loadingCoverUri = nil
        self.loadedCoverUri = uri
        self.renderer?.updateCoverRGBA(rgba, width: 256, height: 256)
      }
    }
    coverDownloadTask = task
    task.resume()
  }

  /// Decodes downloaded image bytes into a downscaled top-down `side × side` RGBA8Unorm buffer.
  private static func decodeCoverRGBA(from data: Data, side: Int) -> [UInt8]? {
    guard let image = UIImage(data: data), let cgImage = image.cgImage else { return nil }
    guard let colorSpace = CGColorSpace(name: CGColorSpace.sRGB) ?? Optional(CGColorSpaceCreateDeviceRGB()) else {
      return nil
    }
    var rgba = [UInt8](repeating: 0, count: side * side * 4)
    let bitmapInfo = CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue)
      .union(.byteOrder32Big)

    let rendered: Bool = rgba.withUnsafeMutableBytes { raw in
      guard let base = raw.baseAddress,
            let ctx = CGContext(
              data: base,
              width: side,
              height: side,
              bitsPerComponent: 8,
              bytesPerRow: side * 4,
              space: colorSpace,
              bitmapInfo: bitmapInfo.rawValue
            ) else { return false }

      ctx.setFillColor(red: 0.05, green: 0.06, blue: 0.11, alpha: 1)
      ctx.fill(CGRect(x: 0, y: 0, width: side, height: side))
      ctx.interpolationQuality = .medium

      let imgW = CGFloat(max(1, cgImage.width))
      let imgH = CGFloat(max(1, cgImage.height))
      let scale = max(CGFloat(side) / imgW, CGFloat(side) / imgH)
      let drawW = imgW * scale
      let drawH = imgH * scale
      let drawRect = CGRect(
        x: (CGFloat(side) - drawW) * 0.5,
        y: (CGFloat(side) - drawH) * 0.5,
        width: drawW,
        height: drawH
      )
      ctx.draw(cgImage, in: drawRect)
      return true
    }
    return rendered ? rgba : nil
  }

  // MARK: - MTKViewDelegate

  func mtkView(_ view: MTKView, drawableSizeWillChange size: CGSize) {}

  func draw(in view: MTKView) {
    guard !isInBackground, window != nil, !covered, !isHidden, alpha >= 0.01 else { return }
    let drawableSize = view.drawableSize
    guard drawableSize.width >= 1, drawableSize.height >= 1 else { return }
    guard let renderer,
          let commandQueue,
          let drawable = view.currentDrawable,
          let commandBuffer = commandQueue.makeCommandBuffer() else { return }

    let nowUptime = ProcessInfo.processInfo.systemUptime
    let dt = lastDrawUptime.map { min(max(nowUptime - $0, 1.0 / 240.0), 0.1) } ?? (1.0 / 60.0)
    lastDrawUptime = nowUptime
    elapsedSec += dt

    let nowEpochMs = Date().timeIntervalSince1970 * 1000.0
    let livePositionMs = currentPositionMs(nowEpochMs: nowEpochMs)
    let beatInput = VisualizerBeatInput(
      bpm: bpm,
      beatOffsetMs: beatOffsetMs,
      energy: energy,
      danceability: danceability,
      introEndMs: introEndMs,
      outroStartMs: outroStartMs,
      keyIndex: keyIndex
    )
    let beat = VisualizerBeatState.compute(positionMs: livePositionMs, input: beatInput)

    if remote {
      let gotRemote = SharedEngine.shared.remoteVisualizer.sample(
        serverNowMs: nowEpochMs + serverOffsetMs,
        dtSec: dt,
        into: &audioFrame,
        localNowMs: nowEpochMs
      )
      if !gotRemote {
        audioProcessor.synthesize(timeSec: elapsedSec, beat: beat, playing: playing, dtSec: dt, into: &audioFrame)
      }
    } else if playing, let snapshot = SharedEngine.shared.spectrum.richSnapshot(at: nowUptime) {
      audioProcessor.update(from: snapshot, dtSec: dt, into: &audioFrame)
    } else {
      audioProcessor.synthesize(timeSec: elapsedSec, beat: beat, playing: playing, dtSec: dt, into: &audioFrame)
    }

    let lowPower = ProcessInfo.processInfo.isLowPowerModeEnabled
    let effectiveReduced = reducedMotion || UIAccessibility.isReduceMotionEnabled
    let params = MetalVisualizerRenderer.RenderParams(
      timeSec: Float(elapsedSec),
      dtSec: Float(dt),
      playing: playing,
      reducedMotion: effectiveReduced,
      overlayDim: Float(min(1, max(0, overlayDim.isFinite ? overlayDim : 0))),
      ambient: ambient,
      lightMode: lightMode,
      quality: lowPower ? 0.7 : 1.0,
      frame: audioFrame,
      beat: beat,
      palette: resolvedPalette
    )

    let pixelW = max(1, Int(drawableSize.width.rounded()))
    let pixelH = max(1, Int(drawableSize.height.rounded()))
    let scale = Float(view.contentScaleFactor > 0 ? view.contentScaleFactor : 1)

    renderer.encode(
      into: commandBuffer,
      targetTexture: drawable.texture,
      mode: mode,
      width: pixelW,
      height: pixelH,
      scale: scale,
      params: params
    )
    commandBuffer.present(drawable)
    commandBuffer.commit()
  }

  private func currentPositionMs(nowEpochMs: Double) -> Double {
    let base = positionMs.isFinite ? max(0, positionMs) : 0
    guard playing, positionAt.isFinite, positionAt > 0, playbackRate.isFinite, playbackRate > 0 else {
      return base
    }
    return max(0, base + max(0, nowEpochMs - positionAt) * playbackRate)
  }
}
