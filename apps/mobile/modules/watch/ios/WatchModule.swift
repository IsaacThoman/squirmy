import ExpoModulesCore
import UIKit

/// Activates WatchConnectivity early when iOS launched the app in the background for a watch message.
/// Foreground cold launches defer activation until JavaScript attaches so WCSession XPC does not compete with startup.
public class WatchAppDelegate: ExpoAppDelegateSubscriber {
  public func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    if application.applicationState == .background {
      WatchBridge.shared.startSynchronously()
    }
    return true
  }
}

/**
 * JavaScript's side of the Apple Watch (`src/watch`): the watch's state and status (`onState`,
 * `getState`), its requests (`onRequest`, answered with `respond`), the phone's account
 * (`setContext`) and download and sign-out messages (`send`).
 */
public class WatchModule: Module {
  private let attachmentToken = UUID()

  public func definition() -> ModuleDefinition {
    let bridge = WatchBridge.shared
    let token = attachmentToken
    Name("SquirmyWatch")
    Events("onState", "onRequest")

    /// The build embeds the watch app.
    Constant("isAvailable") { WatchBridge.embedsWatchApp }

    OnCreate {
      bridge.queue.async {
        bridge.attach(token: token) { [weak self] name, body in self?.sendEvent(name, body) }
      }
    }

    OnDestroy {
      bridge.queue.async { bridge.detach(token: token) }
    }

    AsyncFunction("getState") {
      bridge.startSync()
      return bridge.state()
    }.runOnQueue(bridge.queue)

    AsyncFunction("setContext") { (context: [String: Any]) in
      bridge.startSync()
      bridge.setContext(context)
    }.runOnQueue(bridge.queue)

    AsyncFunction("send") { (message: [String: Any]) in
      bridge.startSync()
      try bridge.send(message)
    }.runOnQueue(bridge.queue)

    AsyncFunction("retryDelivery") { (id: String) in
      bridge.startSync()
      try bridge.retryDelivery(id)
    }.runOnQueue(bridge.queue)

    Function("setListening") { (listening: Bool) in
      bridge.queue.async {
        if listening { bridge.startSync() }
        bridge.setListening(listening)
      }
    }

    Function("respond") { (id: String, reply: [String: Any]) in
      bridge.queue.async { bridge.respond(id, reply) }
    }
  }
}
