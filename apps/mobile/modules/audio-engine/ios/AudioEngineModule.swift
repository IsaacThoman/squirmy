import ExpoModulesCore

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

/// Precision playhead anchor for remote envelope visualizers.
struct RemoteSyncRecord: Record {
  @Field var positionMs: Double = 0
  @Field var anchorMs: Double = 0
  @Field var rate: Double = 0
}

/**
 * The native engine for JavaScript (`NativeEngine`): commands go to the process's one engine
 * and its events come back as `status`, `ended`, `error`, `interrupted`, `resumed` and `log`.
 * The engine itself is made on the first command, so an app on the classic engine never has one.
 * Streams with a cache key end in `cacheComplete` (the file is the app's now) or `cacheDropped`.
 */
public class AudioEngineModule: Module {
  private var listener: UUID?
  private var publishing = false

  private func publish(_ enabled: Bool) {
    guard publishing != enabled else { return }
    publishing = enabled
    let meter = SharedEngine.shared.spectrum
    if enabled { meter.beginObserving(visualizer: true) } else { meter.endObserving(visualizer: true) }
  }

  public func definition() -> ModuleDefinition {
    Name("SquirmyAudioEngine")

    View(PlayingBarsView.self)
    View(EqualizerPlot.self)
    View(VisualizerView.self) {
      Prop("scene") { (view: VisualizerView, scene: VisualizerScene?) in
        view.scene = scene ?? VisualizerScene()
      }
    }

    Function("setVisualizerPublishing") { (enabled: Bool) in self.publish(enabled) }
    Function("readVisualizer") { () -> [Double]? in
      guard self.publishing else { return nil }
      return SharedEngine.shared.spectrum.visualizerFrame(at: ProcessInfo.processInfo.systemUptime)?.summary
    }
    Function("setRemoteVisualizer") { (values: [Double]?) in RemoteVisualizer.shared.set(values) }
    Function("setRemoteEnvelope") { (bytes: Data?) in RemoteVisualizer.shared.setEnvelope(bytes) }
    Function("setRemoteSync") { (sync: RemoteSyncRecord?) in
      RemoteVisualizer.shared.setSync(sync.map { (positionMs: $0.positionMs, anchorMs: $0.anchorMs, rate: $0.rate) })
    }

    Events("status", "ended", "error", "interrupted", "resumed", "log", "cacheComplete", "cacheDropped")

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

    OnDestroy {
      self.publish(false)
      RemoteVisualizer.shared.set(nil)
      RemoteVisualizer.shared.setEnvelope(nil)
      RemoteVisualizer.shared.setSync(nil)
      if let listener = self.listener { SharedEngine.shared.removeListener(listener) }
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
  }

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
