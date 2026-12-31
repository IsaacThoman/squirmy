import Foundation
import Network
import Observation

/**
 * The Squirmy servers on the local network, found through Bonjour (`_squirmy._tcp`, which a
 * server advertises when `SQUIRMY_LAN_DISCOVERY` is on; the Apple TV app finds servers the same
 * way). The manual sign-in lists them, so the address is a tap and not wrist typing. A server
 * that does not advertise is never listed: the iPhone's server and the last ones used stand in.
 *
 * `NetServiceBrowser` is not on watchOS, so this browses with Network.framework. The server names
 * its service `Living Room (machine:3000)`, which already says where it is: the address comes from
 * that name, with no resolving connection to open.
 *
 * On a watch, Network.framework is only for apps in an active audio session (Apple's TN3135), and
 * signing in is before any: the SDK's headers mark `NWBrowser` available on watchOS but say nothing
 * of that policy, and the Simulator does not apply it. So browsing is a bonus that may find
 * nothing: no row, spinner or "searching" state waits on it, a browser that fails or is
 * refused by policy is cancelled, and the address field with the iPhone's and recent servers is the way in.
 */
@MainActor
@Observable
final class ServerDiscovery {
  struct Found: Identifiable, Hashable {
    /// The Bonjour service's name.
    var id: String
    /// What the server calls itself.
    var name: String
    var url: URL
  }

  private(set) var servers: [Found] = []

  @ObservationIgnored private var browser: NWBrowser?
  /// Latched once watchOS denies or fails local network browsing (TN3135) so dismissing the
  /// keyboard does not restart `NWBrowser` in a loop.
  @ObservationIgnored private var gaveUp = false
  private static let queue = DispatchQueue(label: "com.isaacthoman.squirmy.watch.discovery", qos: .utility)

  isolated deinit {
    stop(clear: false)
  }

  func start() {
    guard browser == nil, !gaveUp else { return }
    let browser = NWBrowser(for: .bonjour(type: "_squirmy._tcp", domain: "local."), using: .tcp)
    browser.browseResultsChangedHandler = { [weak self, weak browser] results, _ in
      let names = results.compactMap { result -> String? in
        if case let .service(name, _, _, _) = result.endpoint { return name }
        return nil
      }
      Task { @MainActor in
        // Results that come in after `stop` (or from a browser since replaced) list nothing.
        guard let self, let browser, self.browser === browser else { return }
        self.found(names)
      }
    }
    browser.stateUpdateHandler = { [weak self, weak browser] state in
      let terminal: Bool = switch state {
      case .failed, .waiting: true
      default: false
      }
      guard terminal else { return }
      Task { @MainActor in
        // Not allowed here (TN3135), or no direct local network: stop asking for this session.
        guard let self, let browser, self.browser === browser else { return }
        self.gaveUp = true
        browser.browseResultsChangedHandler = nil
        browser.stateUpdateHandler = nil
        browser.cancel()
        self.browser = nil
      }
    }
    browser.start(queue: Self.queue)
    self.browser = browser
  }

  func stop(clear: Bool = true) {
    browser?.browseResultsChangedHandler = nil
    browser?.stateUpdateHandler = nil
    browser?.cancel()
    browser = nil
    if clear { servers = [] }
  }

  func found(_ names: [String]) {
    let next = Array(Set(names)).compactMap { name in
      Self.url(service: name).map { Found(id: name, name: Self.displayName(name), url: $0) }
    }
    .sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
    .prefix(8)
    .map { $0 }
    if servers != next { servers = next }
  }

  /// "Living Room (machine:3000)" is the service's name; the server's own name is what comes before the machine.
  static func displayName(_ service: String) -> String {
    guard service.hasSuffix(")"), let open = service.range(of: " (", options: .backwards) else { return service }
    return String(service[..<open.lowerBound])
  }

  /// `http://machine.local:3000` for a service named `Name (machine:3000)`. The server cuts the machine
  /// at 24 characters in the name, so a name that long may not be the whole host and is not trusted.
  static func url(service: String) -> URL? {
    guard service.hasSuffix(")"), let open = service.range(of: " (", options: .backwards) else { return nil }
    let tail = service[open.upperBound...].dropLast()
    guard let colon = tail.lastIndex(of: ":"), let port = Int(tail[tail.index(after: colon)...]), (1...65535).contains(port) else { return nil }
    let machine = String(tail[..<colon])
    guard !machine.isEmpty, machine.count < 24, machine.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-") }) else { return nil }
    var components = URLComponents()
    components.scheme = "http"
    components.host = "\(machine).local"
    components.port = port
    return components.url
  }
}
