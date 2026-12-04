import ExpoModulesCore
import UIKit

public class WatchConnectivityAppDelegate: ExpoAppDelegateSubscriber {
  public func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    WatchSessionBridge.shared.start()
    return true
  }
}

public class WatchConnectivityModule: Module {
  private let listener = UUID()

  public func definition() -> ModuleDefinition {
    let bridge = WatchSessionBridge.shared
    let listener = self.listener
    Name("SquirmyWatchConnectivity")
    Events("onCommand", "onStatus")

    OnCreate { [weak self] in
      bridge.start()
      bridge.queue.async {
        bridge.attach(listener) { [weak self] name, body in
          self?.sendEvent(name, body)
        }
      }
    }

    OnDestroy {
      bridge.queue.async { bridge.detach(listener) }
    }

    AsyncFunction("setContext") { (context: [String: Any]) in
      try bridge.setContext(context)
    }.runOnQueue(bridge.queue)

    AsyncFunction("getStatus") { bridge.status() }.runOnQueue(bridge.queue)

    AsyncFunction("enqueueFile") { (file: String, track: [String: Any]) in
      try bridge.enqueueFile(file, track: track)
    }.runOnQueue(bridge.queue)

    Function("setListening") { (listening: Bool) in
      bridge.queue.async { bridge.setListening(listening, owner: listener) }
    }

    Function("respond") { (requestId: String, ok: Bool) in
      bridge.queue.async { bridge.respond(requestId, ok: ok, owner: listener) }
    }
  }
}
