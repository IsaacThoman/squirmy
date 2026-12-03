import CarPlay
import ObjectiveC
import UIKit

/**
 * Keeps JavaScript timers running while the phone shows no window of the app.
 *
 * While the app is active, React Native fires `setTimeout`, `setInterval` and
 * `requestAnimationFrame` from a display link on the phone's screen (`RCTTiming`). It switches to
 * a run-loop timer only when the whole app goes to the background. A CarPlay scene keeps the app
 * active while the phone shows none of it: when the car launches the app, or when the phone is
 * locked. That display link then never fires, and every JavaScript timer waits until the app is
 * opened on the phone. Launched from the car, CarPlay stayed on its placeholder until then.
 *
 * `RCTTiming` ships in React Native's prebuilt binary, so this changes it at runtime: it runs
 * timers as in the background whenever no phone window is in the foreground, and checks again
 * each time a scene changes state.
 */
@MainActor
enum PhoneScreenTimers {
  private typealias Call = @convention(c) (AnyObject, Selector) -> Void

  private static var installed = false
  private static let timings = NSHashTable<AnyObject>.weakObjects()
  private static var moveToForeground: (AnyObject) -> Void = { _ in }
  private static var moveToBackground: (AnyObject) -> Void = { _ in }
  private static var usedDisplayLink: Bool?

  /// Only an app with a CarPlay scene can be active with no phone window.
  static func installIfCarPlay() {
    guard !installed, declaresCarPlayScene else { return }
    installed = true
    let foreground = NSSelectorFromString("appDidMoveToForeground")
    let background = NSSelectorFromString("appDidMoveToBackground")
    let setup = NSSelectorFromString("setup")
    guard let timing = NSClassFromString("RCTTiming"),
          let foregroundMethod = class_getInstanceMethod(timing, foreground),
          let backgroundMethod = class_getInstanceMethod(timing, background),
          let setupMethod = class_getInstanceMethod(timing, setup) else {
      CarPlayLog.timers.error("React Native's RCTTiming changed; JavaScript can stall in CarPlay with the phone locked")
      return
    }

    let originalForeground = unsafeBitCast(method_getImplementation(foregroundMethod), to: Call.self)
    let originalBackground = unsafeBitCast(method_getImplementation(backgroundMethod), to: Call.self)
    let originalSetup = unsafeBitCast(method_getImplementation(setupMethod), to: Call.self)
    moveToForeground = { originalForeground($0, foreground) }
    moveToBackground = { originalBackground($0, background) }

    // React Native calls this on the main thread when the app becomes active, as well as when
    // the proximity sensor uncovers.
    let foregroundBlock: @convention(block) (AnyObject) -> Void = { timing in
      guard Thread.isMainThread else { return originalForeground(timing, foreground) }
      MainActor.assumeIsolated { apply(to: timing) }
    }
    // Called from `init` on any thread. Its own check of the app's state runs on the main queue,
    // so ours runs after it.
    let setupBlock: @convention(block) (AnyObject) -> Void = { timing in
      originalSetup(timing, setup)
      DispatchQueue.main.async {
        MainActor.assumeIsolated {
          timings.add(timing)
          apply(to: timing)
        }
      }
    }
    method_setImplementation(foregroundMethod, imp_implementationWithBlock(foregroundBlock))
    method_setImplementation(setupMethod, imp_implementationWithBlock(setupBlock))

    for name in [
      UIScene.willConnectNotification, UIScene.didDisconnectNotification,
      UIScene.willEnterForegroundNotification, UIScene.didEnterBackgroundNotification,
      UIScene.didActivateNotification, UIScene.willDeactivateNotification,
    ] {
      NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { _ in
        // A scene's state settles after its notification.
        DispatchQueue.main.async { MainActor.assumeIsolated { applyToAll() } }
      }
    }
    CarPlayLog.timers.notice("JavaScript timers follow the phone's window")
  }

  private static func applyToAll() {
    for timing in timings.allObjects { apply(to: timing) }
  }

  private static func apply(to timing: AnyObject) {
    let displayLink = canUseDisplayLink
    if usedDisplayLink != displayLink {
      usedDisplayLink = displayLink
      CarPlayLog.timers.notice(
        "JavaScript timers: \(displayLink ? "display link (phone window shown)" : "run loop (no phone window, or inactive)", privacy: .public)"
      )
    }
    if displayLink { moveToForeground(timing) } else { moveToBackground(timing) }
  }

  /// React Native's own rule (active, proximity sensor uncovered), plus a phone window on screen.
  private static var canUseDisplayLink: Bool {
    let app = UIApplication.shared
    guard app.applicationState == .active, !UIDevice.current.proximityState else { return false }
    return app.connectedScenes.contains { scene in
      scene.session.role == .windowApplication
        && (scene.activationState == .foregroundActive || scene.activationState == .foregroundInactive)
    }
  }

  private static var declaresCarPlayScene: Bool {
    let manifest = Bundle.main.object(forInfoDictionaryKey: "UIApplicationSceneManifest") as? [String: Any]
    let scenes = manifest?["UISceneConfigurations"] as? [String: Any]
    return scenes?[UISceneSession.Role.carTemplateApplication.rawValue] != nil
  }
}
