import ExpoModulesCore
import UIKit

struct GaplessRecord: Record {
  @Field var sampleRate: Double = 0
  @Field var primingFrames: Double = 0
  @Field var frames: Double = 0
}

/// `NativeTiming` in `index.ts`.
struct TimingRecord: Record {
  @Field var bpm: Double?
  @Field var beatOffsetMs: Double?
  @Field var audibleStartMs: Double?
  @Field var audibleEndMs: Double?
  @Field var introEndMs: Double?
  @Field var outroStartMs: Double?

  func timing() -> ItemTiming {
    ItemTiming(audibleStartMs: audibleStartMs, audibleEndMs: audibleEndMs, introEndMs: introEndMs, outroStartMs: outroStartMs, bpm: bpm, beatOffsetMs: beatOffsetMs)
  }
}

/// `NativeItem` in `index.ts`.
struct ItemRecord: Record {
  @Field var entryId: String = ""
  @Field var url: String = ""
  @Field var startMs: Double = 0
  @Field var gain: Double = 1
  @Field var cacheKey: String?
  @Field var gapless: GaplessRecord?
  @Field var decoder: String = "file"
  @Field var albumRun: Bool = false
  @Field var timing: TimingRecord?
  @Field var autoplay: Bool = false

  func item() throws -> EngineItem {
    guard let url = URL(string: url) else { throw Exception(name: "BadURL", description: "Not a URL: \(self.url)") }
    return EngineItem(
      entryId: entryId, url: url, startMs: startMs, gain: Float(gain), albumRun: albumRun, decoder: DecoderKind(rawValue: decoder) ?? .file,
      gapless: gapless.map { Gapless(sampleRate: $0.sampleRate, primingFrames: Int64($0.primingFrames), frames: Int64($0.frames)) },
      cacheKey: cacheKey, timing: timing?.timing())
  }
}

/// `NativeParametricFilter` in `index.ts`.
struct ParametricFilterRecord: Record {
  @Field var type: String = "peaking"
  @Field var frequencyHz: Double = 1000
  @Field var gainDb: Double = 0
  @Field var q: Double = 1

  func filter() -> ParametricFilter? {
    guard let kind = ParametricFilterType(rawValue: type),
      frequencyHz.isFinite, gainDb.isFinite, q.isFinite
    else { return nil }
    return ParametricFilter(type: kind, frequencyHz: frequencyHz, gainDb: gainDb, q: q)
  }
}

/// `NativeEqualizer` in `index.ts`.
struct EqualizerRecord: Record {
  @Field var bandsDb: [Double] = []
  @Field var preampDb: Double = 0
  @Field var filters: [ParametricFilterRecord] = []

  func curve() -> EqualizerCurve {
    EqualizerCurve(
      bandsDb: bandsDb.map { $0.isFinite ? Float($0) : 0 },
      preampDb: Float(preampDb.isFinite ? max(-24, min(12, preampDb)) : 0),
      filters: filters.prefix(20).compactMap { $0.filter() }
    )
  }
}

/**
 * The native engine for JavaScript (`NativeEngine`): commands go to the process's one engine
 * and its events come back as `status`, `ended`, `error`, `interrupted`, `resumed` and `log`.
 * The engine itself is made on the first command, so an app on the classic engine never has one.
 * Streams with a cache key end in `cacheComplete` (the file is the app's now) or `cacheDropped`.
 */
public class AudioEngineModule: Module {
  private var listener: UUID?
  private var telemetryDemandActive = false
#if os(iOS)
  private var orientationWatching = false
  private var orientationObserver: NSObjectProtocol?
  private var lastReportedOrientation: String?
#endif

  public func definition() -> ModuleDefinition {
    Name("SquirmyAudioEngine")

    View(PlayingBarsView.self)
    View(EqualizerPlot.self)
    View(VisualizerView.self) {
      Prop("mode") { (view: VisualizerView, mode: String?) in
        view.setMode(mode ?? VisualizerMode.liquidAura.rawValue)
      }
      Prop("playing") { (view: VisualizerView, playing: Bool?) in
        view.playing = playing ?? false
      }
      Prop("overlayDim") { (view: VisualizerView, dim: Double?) in
        view.overlayDim = dim ?? 0
      }
      Prop("reducedMotion") { (view: VisualizerView, reduced: Bool?) in
        view.reducedMotion = reduced ?? false
      }
      Prop("ambient") { (view: VisualizerView, ambient: Bool?) in
        view.ambient = ambient ?? false
      }
      Prop("lightMode") { (view: VisualizerView, light: Bool?) in
        view.lightMode = light ?? false
      }
      Prop("palette") { (view: VisualizerView, palette: [String]?) in
        view.paletteHex = palette
      }
      Prop("thumbhash") { (view: VisualizerView, hash: String?) in
        view.thumbhash = hash
      }
      Prop("coverUri") { (view: VisualizerView, uri: String?) in
        view.coverUri = uri
      }
      Prop("bpm") { (view: VisualizerView, bpm: Double?) in
        view.bpm = bpm
      }
      Prop("beatOffsetMs") { (view: VisualizerView, ms: Double?) in
        view.beatOffsetMs = ms
      }
      Prop("energy") { (view: VisualizerView, energy: Double?) in
        view.energy = energy
      }
      Prop("danceability") { (view: VisualizerView, danceability: Double?) in
        view.danceability = danceability
      }
      Prop("introEndMs") { (view: VisualizerView, ms: Double?) in
        view.introEndMs = ms
      }
      Prop("outroStartMs") { (view: VisualizerView, ms: Double?) in
        view.outroStartMs = ms
      }
      Prop("keyIndex") { (view: VisualizerView, index: Int?) in
        view.keyIndex = index
      }
      Prop("positionMs") { (view: VisualizerView, ms: Double?) in
        view.positionMs = ms ?? 0
      }
      Prop("positionAt") { (view: VisualizerView, at: Double?) in
        view.positionAt = at ?? 0
      }
      Prop("playbackRate") { (view: VisualizerView, rate: Double?) in
        view.playbackRate = rate ?? 1
      }
      Prop("remote") { (view: VisualizerView, remote: Bool?) in
        view.remote = remote ?? false
      }
      Prop("covered") { (view: VisualizerView, covered: Bool?) in
        view.covered = covered ?? false
      }
      Prop("serverOffsetMs") { (view: VisualizerView, offset: Double?) in
        view.serverOffsetMs = offset ?? 0
      }
    }

    Events(
      "status", "ended", "error", "interrupted", "resumed", "log",
      "cacheComplete", "cacheDropped",
      "onVisualizerFrame", "onDeviceOrientation"
    )

    // TestFlight builds show the engine setting, as development builds do; App Store builds don't.
    Constant("isTestFlight") {
      Bundle.main.appStoreReceiptURL?.lastPathComponent == "sandboxReceipt"
    }

    // CI's launch smoke test opens the app with this argument; the app then starts the engine at
    // once (`runLaunchCheck`). Launch arguments last for that launch only.
    Constant("launchCheck") {
      ProcessInfo.processInfo.arguments.contains("-SquirmyLaunchCheck")
    }

    OnCreate { [weak self] in
      guard let self else { return }
      self.listener = SharedEngine.shared.addListener { [weak self] event in self?.forward(event) }
    }

    OnDestroy { [weak self] in
      guard let self else { return }
      if let listener = self.listener { SharedEngine.shared.removeListener(listener) }
      if self.telemetryDemandActive {
        self.telemetryDemandActive = false
        SharedEngine.shared.setVisualizerTelemetryDemand(active: false)
      }
#if os(iOS)
      self.setOrientationWatch(false)
#endif
    }

    // Makes the engine on the module's queue, not the JavaScript thread: the first use of the
    // engine sets up the renderer and asks the audio session for its rate and route, which
    // takes 60 to 130 ms while the app launches. The codec probes run beside it,
    // so `probeCodecs` has its answer by the first playback request.
    AsyncFunction("start") {
      let probe = DispatchGroup()
      DispatchQueue.global(qos: .userInitiated).async(group: probe) { _ = OpusProbe.codecs }
      _ = SharedEngine.shared.engine
      probe.wait()
    }
    Function("load") { (item: ItemRecord) in
      SharedEngine.shared.engine.load(try item.item(), autoplay: item.autoplay)
    }
    Function("preload") { (item: ItemRecord?) in
      SharedEngine.shared.engine.preload(try item?.item())
    }
    Function("play") { SharedEngine.shared.engine.play() }
    Function("pause") { SharedEngine.shared.engine.pause() }
    Function("seek") { (positionMs: Double) in SharedEngine.shared.engine.seek(toMs: positionMs) }
    Function("setRate") { (rate: Double) in SharedEngine.shared.engine.setRate(rate) }
    Function("setGain") { (gain: Double) in SharedEngine.shared.engine.setGain(Float(gain)) }
    Function("stop") { SharedEngine.shared.engine.stop() }
    Function("holdAudioSession") { (hold: Bool) in SharedEngine.shared.engine.holdAudioSession(hold) }
    Function("setEqualizer") { (curve: EqualizerRecord?) in SharedEngine.shared.engine.setEqualizer(curve?.curve()) }
    Function("setCrossfade") { (seconds: Double) in SharedEngine.shared.engine.setCrossfade(seconds: seconds) }
    Function("setSmartTransitions") { (on: Bool) in SharedEngine.shared.engine.setSmartTransitions(on) }
    Function("setFade") { (level: Double) in SharedEngine.shared.engine.setFade(Float(level)) }
    Function("getStatus") { () -> [String: Any] in
      Self.payload(SharedEngine.shared.engine.status())
    }
    // What to ask the server for, based on the codecs available on this system.
    Function("probeCodecs") { () -> [String] in
      OpusProbe.codecs
    }
    Function("prefetch") { (cacheKey: String, url: String) in
      guard let url = URL(string: url) else { throw Exception(name: "BadURL", description: "Not a URL: \(url)") }
      SharedEngine.shared.store.prefetch(cacheKey: cacheKey, url: url)
    }
    Function("cancelPrefetch") { (cacheKey: String) in
      SharedEngine.shared.store.cancelPrefetch(cacheKey: cacheKey)
    }
    Function("setVisualizerTelemetryDemand") { [weak self] (active: Bool, serverOffsetMs: Double?) in
      guard let self else { return }
      self.telemetryDemandActive = active
      SharedEngine.shared.setVisualizerTelemetryDemand(active: active, serverOffsetMs: serverOffsetMs ?? 0) { [weak self] data in
        self?.sendEvent("onVisualizerFrame", ["data": data.base64EncodedString()])
      }
    }
    Function("pushRemoteVisualizerFrame") { (payload: EitherOfThree<String, Data, [UInt8]>) in
      if let base64: String = payload.get() {
        SharedEngine.shared.remoteVisualizer.push(base64: base64)
      } else if let data: Data = payload.get() {
        SharedEngine.shared.remoteVisualizer.push(data)
      } else if let bytes: [UInt8] = payload.get() {
        SharedEngine.shared.remoteVisualizer.push(Data(bytes))
      }
    }
    Function("setOrientationWatchEnabled") { [weak self] (enabled: Bool) in
#if os(iOS)
      self?.setOrientationWatch(enabled)
#else
      _ = enabled
#endif
    }
  }

#if os(iOS)
  private func setOrientationWatch(_ enabled: Bool) {
    let apply = { [weak self] in
      guard let self else { return }
      if enabled {
        guard !self.orientationWatching else { return }
        self.orientationWatching = true
        UIDevice.current.beginGeneratingDeviceOrientationNotifications()
        self.orientationObserver = NotificationCenter.default.addObserver(
          forName: UIDevice.orientationDidChangeNotification,
          object: nil,
          queue: .main
        ) { [weak self] _ in
          self?.reportDeviceOrientation()
        }
        self.reportDeviceOrientation()
      } else {
        guard self.orientationWatching else { return }
        self.orientationWatching = false
        if let observer = self.orientationObserver {
          NotificationCenter.default.removeObserver(observer)
          self.orientationObserver = nil
        }
        UIDevice.current.endGeneratingDeviceOrientationNotifications()
        self.lastReportedOrientation = nil
      }
    }
    if Thread.isMainThread {
      apply()
    } else {
      DispatchQueue.main.async(execute: apply)
    }
  }

  private func reportDeviceOrientation() {
    let orientation: String?
    switch UIDevice.current.orientation {
    case .landscapeLeft, .landscapeRight:
      orientation = "landscape"
    case .portrait, .portraitUpsideDown:
      orientation = "portrait"
    default:
      orientation = nil
    }
    guard let orientation, orientation != lastReportedOrientation else { return }
    lastReportedOrientation = orientation
    sendEvent("onDeviceOrientation", ["orientation": orientation])
  }
#endif

  private static func payload(_ status: EngineStatus) -> [String: Any] {
    ["entryId": status.entryId ?? NSNull(), "state": status.state.rawValue, "positionMs": status.positionMs, "playing": status.playing, "airPlay": status.airPlay, "rate": status.rate]
  }

  private func forward(_ event: EngineEvent) {
    switch event {
    case .status(let status): sendEvent("status", Self.payload(status))
    case .ended(let entryId): sendEvent("ended", ["entryId": entryId])
    case .error(let entryId, let message): sendEvent("error", ["entryId": entryId, "message": message])
    case .interrupted(let entryId): sendEvent("interrupted", ["entryId": entryId])
    case .resumed(let entryId): sendEvent("resumed", ["entryId": entryId])
    case .log(let message): sendEvent("log", ["message": message])
    case .cache(.complete(let cacheKey, let file, let bytes)):
      sendEvent("cacheComplete", ["cacheKey": cacheKey, "uri": file.absoluteString, "bytes": Double(bytes)])
    case .cache(.dropped(let cacheKey, let message)):
      sendEvent("cacheDropped", ["cacheKey": cacheKey, "message": message])
    }
  }
}
