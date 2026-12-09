import Foundation
import Network
import Observation

/**
 * Which path the watch reaches the network by. watchOS picks the path itself (the paired iPhone,
 * Wi-Fi, cellular); this only reads it, to choose a streaming quality and to hold downloads off
 * cellular when the user asked.
 */
@MainActor
@Observable
final class NetworkMonitor {
  enum Path: String, Sendable {
    /// Wi-Fi, wired, or through the iPhone.
    case unconstrained
    case cellular
    case offline
  }

  private(set) var path: Path = .unconstrained
  var isOnline: Bool { path != .offline }
  var isCellular: Bool { path == .cellular }

  @ObservationIgnored private let monitor = NWPathMonitor()
  @ObservationIgnored private var listeners: [(Path) -> Void] = []

  init() {
    monitor.pathUpdateHandler = { [weak self] update in
      let path: Path = update.status != .satisfied ? .offline : update.usesInterfaceType(.cellular) && !update.usesInterfaceType(.wifi) ? .cellular : .unconstrained
      Task { @MainActor [weak self] in self?.set(path) }
    }
    monitor.start(queue: DispatchQueue(label: "squirmy.network"))
  }

  deinit { monitor.cancel() }

  /// Called on every change of path.
  func onChange(_ listener: @escaping (Path) -> Void) {
    listeners.append(listener)
  }

  private func set(_ path: Path) {
    guard path != self.path else { return }
    self.path = path
    for listener in listeners { listener(path) }
  }
}
