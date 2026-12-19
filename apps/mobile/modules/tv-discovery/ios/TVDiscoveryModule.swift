import ExpoModulesCore
import Foundation

public final class TVDiscoveryModule: Module {
  private var discovery: Discovery?

  public func definition() -> ModuleDefinition {
    Name("SquirmyTVDiscovery")
    Events("serversChanged")

    AsyncFunction("start") { [weak self] in
      guard let self else { return }
      if let discovery = self.discovery {
        discovery.publishCurrent()
        return
      }
      self.discovery = Discovery(
        changed: { [weak self] servers in
          self?.sendEvent("serversChanged", ["servers": servers])
        },
        failed: { [weak self] in
          // A failed search (such as before Local Network access is granted) stops the browser;
          // dropping it lets the next `start` try again.
          self?.discovery?.stop()
          self?.discovery = nil
        }
      )
    }.runOnQueue(.main)

    AsyncFunction("stop") { [weak self] in
      self?.discovery?.stop()
      self?.discovery = nil
    }.runOnQueue(.main)

    OnDestroy {
      let active = self.discovery
      self.discovery = nil
      DispatchQueue.main.async {
        active?.stop()
      }
    }
  }
}

private final class Discovery: NSObject, NetServiceBrowserDelegate, NetServiceDelegate {
  private let browser = NetServiceBrowser()
  private var services: [String: NetService] = [:]
  private var resolved: [String: [String: String]] = [:]
  private let changed: ([[String: String]]) -> Void
  private let failed: () -> Void
  private var stopped = false

  init(changed: @escaping ([[String: String]]) -> Void, failed: @escaping () -> Void) {
    self.changed = changed
    self.failed = failed
    super.init()
    browser.delegate = self
    browser.searchForServices(ofType: "_squirmy._tcp.", inDomain: "local.")
  }

  deinit {
    stop()
  }

  func stop() {
    guard !stopped else { return }
    stopped = true
    browser.delegate = nil
    browser.stop()
    for service in services.values {
      service.delegate = nil
      service.stop()
    }
    services.removeAll()
    resolved.removeAll()
  }

  func publishCurrent() {
    if !resolved.isEmpty { publish() }
  }

  func netServiceBrowser(_ browser: NetServiceBrowser, didNotSearch errorDict: [String: NSNumber]) {
    failed()
  }

  func netServiceBrowser(_ browser: NetServiceBrowser, didFind service: NetService, moreComing: Bool) {
    guard !stopped, services[service.name] == nil, services.count < 32 else { return }
    services[service.name] = service
    service.delegate = self
    service.resolve(withTimeout: 5)
  }

  func netServiceBrowser(_ browser: NetServiceBrowser, didRemove service: NetService, moreComing: Bool) {
    if let existing = services.removeValue(forKey: service.name) {
      existing.delegate = nil
      existing.stop()
    }
    if resolved.removeValue(forKey: service.name) != nil { publish() }
  }

  func netServiceDidResolveAddress(_ sender: NetService) {
    guard !stopped, services[sender.name] === sender, let rawHost = sender.hostName, sender.port > 0 else { return }
    let host = rawHost.hasSuffix(".") ? String(rawHost.dropLast()) : rawHost
    guard !host.isEmpty else { return }
    // Keep the .local name so the connection can use whichever of its addresses is reachable.
    var address = URLComponents()
    address.scheme = "http"
    address.host = host
    address.port = sender.port
    guard let url = address.url?.absoluteString else { return }
    resolved[sender.name] = ["name": sender.name, "url": url]
    publish()
  }

  func netService(_ sender: NetService, didNotResolve errorDict: [String: NSNumber]) {
    if services[sender.name] === sender {
      sender.delegate = nil
      services.removeValue(forKey: sender.name)
    }
  }

  private func publish() {
    changed(resolved.keys.sorted().compactMap { resolved[$0] })
  }
}
