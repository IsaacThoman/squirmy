import Foundation
import Network
import Observation

/**
 * Advisory network interface monitor for choosing streaming quality and honoring Wi-Fi-only
 * download preferences.
 *
 * On watchOS (Apple TN3135), Network.framework (`NWPathMonitor`) stays `.unsatisfied` outside
 * an active audio session and cannot see the companion iPhone HTTP proxy that `URLSession`
 * uses. Therefore `NWPathMonitor` must never mark the app offline or gate `URLSession` requests:
 * server reachability comes from `SocketClient` and `APIClient`.
 *
 * Cellular status is learned from `URLSessionTaskTransactionMetrics.isCellular` on completed
 * HTTP requests, supplemented by `NWPathMonitor` only when it reports `.satisfied`.
 */
@MainActor
@Observable
final class NetworkMonitor {
  enum Path: String, Sendable {
    /// Wi-Fi, wired, through the paired iPhone, or not yet observed on cellular.
    case unconstrained
    case cellular
  }

  private(set) var path: Path = .unconstrained
  var isCellular: Bool { path == .cellular }

  @ObservationIgnored private let monitor = NWPathMonitor()
  @ObservationIgnored private var listeners: [(Path) -> Void] = []
  @ObservationIgnored private var satisfiedListeners: [() -> Void] = []

  init() {
    monitor.pathUpdateHandler = { [weak self] update in
      // Only inspect NWPathMonitor when `.satisfied`: on watchOS (TN3135), `.unsatisfied` is
      // reported whenever low-level networking is restricted or traffic proxies through iPhone.
      guard update.status == .satisfied else { return }
      let next: Path = update.usesInterfaceType(.cellular) && !update.usesInterfaceType(.wifi) ? .cellular : .unconstrained
      MainActor.assumeIsolated {
        self?.set(next)
        self?.notifySatisfied()
      }
    }
    monitor.start(queue: .main)
  }

  deinit { monitor.cancel() }

  /// Updates cellular status from a completed `URLSession` network transaction.
  func noteTransaction(isCellular: Bool) {
    set(isCellular ? .cellular : .unconstrained)
  }

  /// Called when the interface class changes between unconstrained and cellular.
  func onChange(_ listener: @escaping (Path) -> Void) {
    listeners.append(listener)
  }

  /// Called when `NWPathMonitor` reports a satisfied path (an additive reconnect hint only).
  func onPathSatisfied(_ listener: @escaping () -> Void) {
    satisfiedListeners.append(listener)
  }

  private func set(_ path: Path) {
    guard path != self.path else { return }
    self.path = path
    for listener in listeners { listener(path) }
  }

  private func notifySatisfied() {
    for listener in satisfiedListeners { listener() }
  }
}
