import AVFoundation
import Foundation

/**
 * The process's one engine, made on first use and owned by no view or JavaScript object, so
 * it outlives a JavaScript reload and is the same object whichever scene drives it (the
 * phone's, or CarPlay's when the car connects first). Events go to every module instance on
 * the main queue.
 */
final class SharedEngine {
  static let shared = SharedEngine()

  /// Posted on the main queue with `elapsed` (seconds) and `rate` whenever they change other
  /// than by playing on: `NowPlayingModule` writes them to the lock screen without waiting
  /// for JavaScript.
  static let clockNotification = Notification.Name("SquirmyAudioClockDidChange")

  /// What the playing bars and Metal visualizer hear (`PlayingBarsView`, `VisualizerView`).
  /// Made with the process, so reading it never starts the engine.
  let spectrum = SpectrumMeter(requireObserver: true)

  /// Clock-synced jitter buffer fed by remote/Listen Together telemetry packets.
  let remoteVisualizer = RemoteTelemetryBuffer()

  private let lock = NSLock()
  private var listeners: [UUID: (EngineEvent) -> Void] = [:]
  private var made: Engine?
  private var madeStore: StreamStore?
  private var session: AudioSessionController?

  // On-demand 25 Hz visualizer telemetry emitter (active ONLY while remote listeners watch).
  private let telemetryQueue = DispatchQueue(label: "squirmy.visualizer.telemetry", qos: .utility)
  private var telemetryTimer: DispatchSourceTimer?
  private var telemetryActive = false
  private var telemetryOnFrame: ((Data) -> Void)?
  private var telemetryServerOffsetMs: Double = 0
  private var telemetryProcessor = VisualizerAudioProcessor()
  private var telemetryFrame = VisualizerFrame()
  private var telemetryLastUptime: TimeInterval?

  /// Where streams are downloaded to. Emptied when the store is made: files of an earlier
  /// run that the app never took are of no use.
  private static let directory = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
    .appendingPathComponent("squirmy-engine", isDirectory: true)

  /// The streams, made now if it is the first time. Prefetches need no engine.
  var store: StreamStore {
    lock.lock()
    defer { lock.unlock() }
    return makeStore()
  }

  /// The engine, made now if it is the first time.
  var engine: Engine {
    lock.lock()
    if let made {
      lock.unlock()
      return made
    }
    let queue = DispatchQueue(label: "squirmy.audio.feed", qos: .userInteractive)
    let rate = AVAudioSession.sharedInstance().sampleRate
    let output = RendererOutput(sampleRate: rate > 0 ? rate : 48_000, queue: queue)
    let engine = Engine(output: output, factory: makeStore(), queue: queue, spectrum: spectrum)
    engine.listener = { [weak self] event in self?.dispatch(event) }
    let session = AudioSessionController(engine: engine) { [weak self] message in self?.dispatch(.log(message)) }
    self.session = session
    engine.session = session
    made = engine
    lock.unlock()
    // Its first report logs and moves the engine, which dispatch events under the lock: only
    // once the lock is free, or the first use of the engine deadlocks the app at launch.
    session.reportRoute()
    return engine
  }

  func addListener(_ listener: @escaping (EngineEvent) -> Void) -> UUID {
    let id = UUID()
    lock.lock()
    listeners[id] = listener
    lock.unlock()
    return id
  }

  func removeListener(_ id: UUID) {
    lock.lock()
    listeners.removeValue(forKey: id)
    lock.unlock()
  }

  /// Starts or stops the 25 Hz rich telemetry emitter. Registers a rich spectrum observer
  /// ONLY while active so idle playback incurs zero extra FFT/stereo work.
  func setVisualizerTelemetryDemand(
    active: Bool,
    serverOffsetMs: Double = 0,
    onFrame: ((Data) -> Void)? = nil
  ) {
    telemetryQueue.async { [weak self] in
      guard let self else { return }
      self.telemetryServerOffsetMs = serverOffsetMs.isFinite ? serverOffsetMs : 0
      if active {
        self.telemetryOnFrame = onFrame
        guard !self.telemetryActive else { return }
        self.telemetryActive = true
        self.spectrum.beginRichObserving()
        self.telemetryProcessor.reset()
        self.telemetryFrame = VisualizerFrame()
        self.telemetryLastUptime = nil
        let timer = DispatchSource.makeTimerSource(queue: self.telemetryQueue)
        timer.schedule(deadline: .now() + .milliseconds(40), repeating: .milliseconds(40), leeway: .milliseconds(5))
        timer.setEventHandler { [weak self] in
          self?.emitTelemetryTick()
        }
        self.telemetryTimer = timer
        timer.resume()
      } else {
        self.telemetryOnFrame = nil
        guard self.telemetryActive else { return }
        self.telemetryActive = false
        self.telemetryTimer?.cancel()
        self.telemetryTimer = nil
        self.telemetryLastUptime = nil
        self.spectrum.endRichObserving()
      }
    }
  }

  /// Runs on `telemetryQueue`.
  private func emitTelemetryTick() {
    guard telemetryActive, let onFrame = telemetryOnFrame else { return }
    let uptime = ProcessInfo.processInfo.systemUptime
    let dt = telemetryLastUptime.map { min(max(uptime - $0, 1.0 / 240.0), 0.1) } ?? (1.0 / 25.0)
    telemetryLastUptime = uptime
    guard let snapshot = spectrum.richSnapshot(at: uptime) else { return }
    telemetryProcessor.update(from: snapshot, dtSec: dt, into: &telemetryFrame)
    let serverTimeMs = Date().timeIntervalSince1970 * 1000.0 + telemetryServerOffsetMs
    let payload = VisualizerTelemetry.encode(
      frame: telemetryFrame,
      serverTimeMs: serverTimeMs,
      playing: true,
      beatLocked: false
    )
    onFrame(payload)
  }

  /// With the lock held.
  private func makeStore() -> StreamStore {
    if let madeStore { return madeStore }
    try? FileManager.default.removeItem(at: Self.directory)
    let store = StreamStore(loader: URLSessionByteLoader(), directory: Self.directory, log: { [weak self] message in
      self?.dispatch(.log(message))
    }, report: { [weak self] report in
      self?.dispatch(.cache(report))
    })
    madeStore = store
    return store
  }

  private func dispatch(_ event: EngineEvent) {
    lock.lock()
    let all = Array(listeners.values)
    lock.unlock()
    DispatchQueue.main.async {
      if case .status(let status) = event, status.entryId != nil {
        NotificationCenter.default.post(name: Self.clockNotification, object: nil, userInfo: [
          "elapsed": status.positionMs / 1000,
          "rate": status.state == .playing ? status.rate : 0.0,
        ])
      }
      all.forEach { $0(event) }
    }
  }
}
