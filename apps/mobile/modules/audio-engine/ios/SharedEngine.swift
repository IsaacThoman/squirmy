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

  /// What the playing bars hear (`PlayingBarsView`). Made with the process, so reading it never starts the engine.
  let spectrum = SpectrumMeter(requireObserver: true)

  private let lock = NSLock()
  private var listeners: [UUID: (EngineEvent) -> Void] = [:]
  private var made: Engine?
  private var madeStore: StreamStore?
  private var session: AudioSessionController?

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
      #if os(tvOS)
      if case .status(let status) = event {
        ScreenAwake.shared.setPlaying(status.state == .playing)
      }
      #endif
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
