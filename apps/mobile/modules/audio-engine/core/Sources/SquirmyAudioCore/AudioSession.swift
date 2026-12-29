#if os(iOS) || os(tvOS)
import AVFoundation

/**
 * The app's audio session for the engine: playback, the long-form route-sharing policy (so
 * iOS treats Squirmy as a music app for routes, as it does Music and Podcasts), and the
 * system's events turned into engine calls. The engine never resumes by itself: an
 * interruption that ends with "should resume" only tells the app, which decides.
 */
final class AudioSessionController: EngineSession {
  private weak var engine: Engine?
  private var observers: [NSObjectProtocol] = []
  private var configured = false
  private let log: (String) -> Void

  init(engine: Engine, log: @escaping (String) -> Void) {
    self.engine = engine
    self.log = log
    observe()
  }

  /// Tells the engine (and the log) the route it starts on. Separate from `init`, which runs
  /// while whoever makes the engine holds its lock: logging and the engine's events take that
  /// lock again, and on the same thread that is a deadlock.
  func reportRoute() {
    report()
  }

  deinit {
    observers.forEach { NotificationCenter.default.removeObserver($0) }
  }

  func activate() -> Bool {
    let session = AVAudioSession.sharedInstance()
    do {
      if !configured {
        // The long-form policy allows no category options, which matches the classic
        // engine's `doNotMix`.
        try session.setCategory(.playback, mode: .default, policy: .longFormAudio, options: [])
        if #available(iOS 15.0, tvOS 15.0, *) {
          try? session.setSupportsMultichannelContent(true)
        }
        configured = true
      }
      try session.setActive(true)
      return true
    } catch {
      log("couldn’t activate the audio session: \(error.localizedDescription)")
      return false
    }
  }

  func deactivate() {
    do {
      try AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    } catch {
      log("couldn’t deactivate the audio session: \(error.localizedDescription)")
    }
  }

  func invalidateConfiguration() { configured = false }

  private func observe() {
    let center = NotificationCenter.default
    let session = AVAudioSession.sharedInstance()
    if #available(iOS 27.0, tvOS 27.0, *) {
      // These replace the interruption notification from iOS and tvOS 27.
      observers += [
        center.addObserver(forName: AVAudioSession.didBecomeInactiveNotification, object: session, queue: nil) { [weak self] note in
          let context = note.userInfo?[AVAudioSession.deactivationContextKey] as? AVAudioSession.DeactivationContext
          // Our own deactivation comes through here too.
          guard context?.source == .system else { return }
          self?.interruptionBegan(reason: context?.interruptionContext?.reason)
        },
        center.addObserver(forName: AVAudioSession.resumptionRecommendationNotification, object: session, queue: nil) { [weak self] note in
          let context = note.userInfo?[AVAudioSession.resumptionContextKey] as? AVAudioSession.ResumptionContext
          self?.engine?.interruptionEnded(shouldResume: context?.recommendation == .shouldResume)
        },
      ]
    } else {
      observers.append(center.addObserver(forName: AVAudioSession.interruptionNotification, object: session, queue: nil) { [weak self] note in
        guard let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
              let type = AVAudioSession.InterruptionType(rawValue: raw) else { return }
        switch type {
        case .began:
          #if os(iOS)
          let reason = (note.userInfo?[AVAudioSessionInterruptionReasonKey] as? UInt).flatMap(AVAudioSession.InterruptionReason.init(rawValue:))
          self?.interruptionBegan(reason: reason)
          #else
          self?.engine?.interruptionBegan()
          #endif
        case .ended:
          let options = AVAudioSession.InterruptionOptions(rawValue: note.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0)
          self?.engine?.interruptionEnded(shouldResume: options.contains(.shouldResume))
        @unknown default:
          break
        }
      })
    }
    observers += [
      center.addObserver(forName: AVAudioSession.routeChangeNotification, object: session, queue: nil) { [weak self] note in
        let raw = note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt
        let reason = raw.flatMap(AVAudioSession.RouteChangeReason.init(rawValue:))
        let previous = note.userInfo?[AVAudioSessionRouteChangePreviousRouteKey] as? AVAudioSessionRouteDescription
        self?.report(reason: reason, previous: previous)
      },
      center.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: session, queue: nil) { [weak self] _ in
        self?.engine?.mediaServicesReset()
      },
    ]
  }

  private func interruptionBegan(reason: AVAudioSession.InterruptionReason?) {
    // Now Playing sessions can get a second notification for the same disconnect.
    // It has no call to wait for, and the new route can already be the car.
    if #available(tvOS 17.0, *), reason == .routeDisconnected {
      report(reason: .oldDeviceUnavailable)
    } else {
      engine?.interruptionBegan()
    }
  }

  static func disconnectChange(outputs: [AVAudioSession.Port]) -> OutputRoute.Change {
    // Only continue when the OS already routes audio exclusively to CarPlay.
    // A missing route or a fallback to the phone still needs to pause.
    outputs == [.carAudio] ? .carHandoff : .oldDeviceUnavailable
  }

  /// The route's kind, rate and latency, which set how far ahead the engine renders and at
  /// what rate. The latency is what the output holds before a frame is heard: Bluetooth and
  /// AirPlay take frames well ahead of the clock.
  var route: OutputRoute {
    route(for: AVAudioSession.sharedInstance().currentRoute.outputs)
  }

  private func route(for outputs: [AVAudioSessionPortDescription]) -> OutputRoute {
    let session = AVAudioSession.sharedInstance()
    let airPlay = outputs.contains { $0.portType == .airPlay }
    return OutputRoute(airPlay: airPlay, sampleRate: session.sampleRate, latency: session.outputLatency + session.ioBufferDuration)
  }

  private func report(reason: AVAudioSession.RouteChangeReason? = nil, previous: AVAudioSessionRouteDescription? = nil) {
    let session = AVAudioSession.sharedInstance()
    let ports = session.currentRoute.outputs
    let route = route(for: ports)
    let change: OutputRoute.Change
    switch reason {
    case .oldDeviceUnavailable:
      change = Self.disconnectChange(outputs: ports.map(\.portType))
    case .newDeviceAvailable, .routeConfigurationChange:
      // A group can still appear as a single AirPlay port with the same identity.
      change = .outputsChanged
    default:
      if route.airPlay, let previous, airPlayPorts(previous.outputs) != airPlayPorts(ports) {
        change = .outputsChanged
      } else {
        change = .refresh
      }
    }
    // For the log: dropouts can depend on the route (Bluetooth, AirPlay) and its buffering.
    let outputs = ports.map { "\($0.portType.rawValue) “\($0.portName)”" }.joined(separator: ", ")
    log("route\(reason.map { " changed (\($0.rawValue))" } ?? ""): \(outputs.isEmpty ? "none" : outputs), \(Int(route.sampleRate)) Hz, "
      + "output latency \(Int(session.outputLatency * 1000)) ms, I/O buffer \(Int(session.ioBufferDuration * 1000)) ms")
    engine?.routeChanged(airPlay: route.airPlay, sampleRate: route.sampleRate, latency: route.latency, change: change)
  }

  private struct AirPlayPort: Hashable {
    let uid: String
    let name: String
  }

  private func airPlayPorts(_ ports: [AVAudioSessionPortDescription]) -> Set<AirPlayPort> {
    Set(ports.filter { $0.portType == .airPlay }.map { AirPlayPort(uid: $0.uid, name: $0.portName) })
  }
}
#endif
