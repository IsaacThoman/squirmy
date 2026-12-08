import ExpoModulesCore
import UIKit

/// Activates WatchConnectivity as the app launches, so a watch's message that launched it in the background is heard.
public class WatchAppDelegate: ExpoAppDelegateSubscriber {
  public func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    WatchBridge.shared.start()
    return true
  }
}

/**
 * JavaScript's side of the Apple Watch (`src/watch`): the watch's state and status (`onState`,
 * `getState`), its requests (`onRequest`, answered with `respond`), the phone's account
 * (`setContext`) and download and sign-out messages (`send`).
 */
public class WatchModule: Module {
  public func definition() -> ModuleDefinition {
    let bridge = WatchBridge.shared
    Name("SquirmyWatch")
    Events("onState", "onRequest")

    /// The build embeds the watch app.
    Constant("isAvailable") { WatchBridge.embedsWatchApp }

    OnCreate {
      bridge.start()
      bridge.queue.async {
        bridge.attach { [weak self] name, body in self?.sendEvent(name, body) }
      }
    }

    OnDestroy {
      bridge.queue.async { bridge.detach() }
    }

    AsyncFunction("getState") { bridge.state() }.runOnQueue(bridge.queue)

    AsyncFunction("setContext") { (context: [String: Any]) in bridge.setContext(context) }.runOnQueue(bridge.queue)

    AsyncFunction("send") { (message: [String: Any]) in try bridge.send(message) }.runOnQueue(bridge.queue)

    AsyncFunction("retryDelivery") { (id: String) in try bridge.retryDelivery(id) }.runOnQueue(bridge.queue)

    Function("setListening") { (listening: Bool) in
      bridge.queue.async { bridge.setListening(listening) }
    }

    Function("respond") { (id: String, reply: [String: Any]) in
      bridge.queue.async { bridge.respond(id, reply) }
    }
  }
}
