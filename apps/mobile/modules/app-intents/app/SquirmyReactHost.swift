internal import Expo
internal import SquirmyAppIntents
import React
import UIKit

/**
 * React Native runs once per process. It starts in the phone's window, as Expo starts it, or,
 * when Siri, Shortcuts or a widget launches the app in the background for an intent, without a
 * window: the intent needs the JavaScript session client. A window that connects later shows
 * that same React Native root rather than starting a second app beside it.
 */
@MainActor
enum SquirmyReactHost {
  /// The root view controller React Native renders into, once it has started either way.
  private(set) static var controller: UIViewController?

  static func startIfNeeded() {
    guard controller == nil,
          let provider = UIApplication.shared.delegate as? ExpoReactNativeFactoryProvider,
          let factory = provider.reactNativeFactory,
          let delegate = factory.delegate else {
      return
    }
    NSLog("[surfaces] Starting React Native without a window")
    // Fabric starts the surface when the bundle has loaded, with or without a window.
    // Use the 3-argument overload so Objective-C supplies the default devMenuConfiguration:
    // in Release builds (`RCT_DEV_MENU == 0`), `RCTDevMenuConfiguration.default()` returns nil
    // through an unannotated Objective-C header, which traps in Swift when unwrapped for the
    // non-null `devMenuConfiguration` parameter of the 5-argument overload.
    let view = factory.rootViewFactory.view(
      withModuleName: provider.reactNativeFactoryModuleName,
      initialProperties: nil,
      launchOptions: nil
    )
    let root = delegate.createRootViewController()
    delegate.setRootView(view, toRootViewController: root)
    controller = root
  }

  fileprivate static func adopt(_ root: UIViewController?) {
    if controller == nil { controller = root }
  }
}

/// The phone's scene: Expo's, unless React Native already started without a window.
class SquirmySceneDelegate: ExpoAppSceneDelegate {
  #if SQUIRMY_APP_CLIP
  private let remote = InstalledRemote()
  #endif

  /// Whether this scene currently owns the phone UI (the React Native window, or a
  /// cold-launched Listen Together overlay before React Native has started).
  var ownsPhoneScene: Bool {
    if window != nil { return true }
    #if SQUIRMY_APP_CLIP
    if remote.isOpen { return true }
    #endif
    return false
  }

  /// Returns an already-connected phone scene other than `incoming`, including a cold
  /// Listen Together scene that has not created `provider.window` yet.
  static func existingPhoneScene(excluding incoming: UIScene) -> UIWindowScene? {
    let connected = UIApplication.shared.connectedScenes
    if let provider = UIApplication.shared.delegate as? ExpoReactNativeFactoryProvider,
       let current = provider.window?.windowScene,
       current !== incoming,
       connected.contains(where: { $0 === current }) {
      return current
    }
    for candidate in connected {
      guard let windowScene = candidate as? UIWindowScene,
            windowScene !== incoming,
            let delegate = windowScene.delegate as? SquirmySceneDelegate,
            delegate.ownsPhoneScene else { continue }
      return windowScene
    }
    return nil
  }

  /// Forwards connection-time links, user activities and quick actions to an existing scene's
  /// own delegate so an ephemeral duplicate scene never owns or tears down state on `scene`.
  static func forward(_ connectionOptions: UIScene.ConnectionOptions, to scene: UIWindowScene) {
    if let target = scene.delegate as? SquirmySceneDelegate {
      if !connectionOptions.urlContexts.isEmpty {
        target.scene(scene, openURLContexts: connectionOptions.urlContexts)
      }
      connectionOptions.userActivities.forEach { target.scene(scene, continue: $0) }
      #if os(iOS)
      if let shortcut = connectionOptions.shortcutItem {
        target.windowScene(scene, performActionFor: shortcut) { _ in }
      }
      #endif
    } else if let target = scene.delegate as? UIWindowSceneDelegate {
      if !connectionOptions.urlContexts.isEmpty {
        target.scene?(scene, openURLContexts: connectionOptions.urlContexts)
      }
      connectionOptions.userActivities.forEach { target.scene?(scene, continue: $0) }
      #if os(iOS)
      if let shortcut = connectionOptions.shortcutItem {
        target.windowScene?(scene, performActionFor: shortcut) { _ in }
      }
      #endif
    }
  }

  /// Ensures the main React Native window is visible and key in `windowScene` (or hands off to
  /// another live scene that already hosts the single React Native root controller).
  @discardableResult
  func ensureMainWindow(
    in windowScene: UIWindowScene,
    launchURL: URL? = nil,
    launchUserActivity: NSUserActivity? = nil
  ) -> Bool {
    if let existing = window {
      existing.isHidden = false
      existing.makeKeyAndVisible()
      return true
    }

    // Never steal the shared React Native root controller from another live scene's window.
    if let root = SquirmyReactHost.controller,
       let otherWindow = root.viewIfLoaded?.window,
       let otherScene = otherWindow.windowScene,
       otherScene !== windowScene {
      otherWindow.isHidden = false
      otherWindow.makeKeyAndVisible()
      UIApplication.shared.requestSceneSessionActivation(otherScene.session, userActivity: nil, options: nil)
      if UIApplication.shared.supportsMultipleScenes {
        UIApplication.shared.requestSceneSessionDestruction(windowScene.session, options: nil)
      }
      return true
    }

    guard let provider = UIApplication.shared.delegate as? ExpoReactNativeFactoryProvider else {
      return false
    }

    if let root = SquirmyReactHost.controller {
      let phone = UIWindow(windowScene: windowScene)
      phone.rootViewController = root
      window = phone
      provider.window = phone
      phone.makeKeyAndVisible()
      return true
    }

    // Bootstrap via Expo's factory just like ExpoAppSceneDelegate so cold guest-to-app
    // transitions get normal React Native initialization and launch options.
    if let factory = provider.reactNativeFactory {
      let phone = UIWindow(windowScene: windowScene)
      window = phone
      provider.window = phone
      let browsingActivity = launchUserActivity?.activityType == NSUserActivityTypeBrowsingWeb
        ? launchUserActivity
        : nil
      factory.startReactNative(
        withModuleName: provider.reactNativeFactoryModuleName,
        in: phone,
        initialProperties: initialProperties,
        launchOptions: Self.reactLaunchOptions(url: launchURL, userActivity: browsingActivity)
      )
      if let root = phone.rootViewController {
        SquirmyReactHost.adopt(root)
        phone.makeKeyAndVisible()
        return true
      }
      phone.isHidden = true
      if window === phone { window = nil }
      if provider.window === phone { provider.window = nil }
    }

    SquirmyReactHost.startIfNeeded()
    guard let root = SquirmyReactHost.controller else { return false }
    let phone = UIWindow(windowScene: windowScene)
    phone.rootViewController = root
    window = phone
    provider.window = phone
    phone.makeKeyAndVisible()
    return true
  }

  private static func reactLaunchOptions(
    url: URL? = nil,
    userActivity: NSUserActivity? = nil
  ) -> [UIApplication.LaunchOptionsKey: Any]? {
    var options: [UIApplication.LaunchOptionsKey: Any] = [:]
    if let url {
      options[UIApplication.LaunchOptionsKey(rawValue: "UIApplicationLaunchOptionsURLKey")] = url
    }
    if let userActivity {
      options[UIApplication.LaunchOptionsKey(rawValue: "UIApplicationLaunchOptionsUserActivityDictionaryKey")] = [
        "UIApplicationLaunchOptionsUserActivityTypeKey": userActivity.activityType,
        "UIApplicationLaunchOptionsUserActivityKey": userActivity,
      ]
    }
    return options.isEmpty ? nil : options
  }

  #if SQUIRMY_APP_CLIP
  private func dismissRemoteToMainApp(
    in windowScene: UIWindowScene,
    launchURL: URL? = nil,
    launchUserActivity: NSUserActivity? = nil
  ) {
    remote.dismissToMainApp(
      in: windowScene,
      delegate: self,
      launchURL: launchURL,
      launchUserActivity: launchUserActivity
    )
  }

  override func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
    if remote.open(userActivity, in: scene, delegate: self) { return }
    if remote.isOpen, let windowScene = scene as? UIWindowScene {
      let wasCold = window == nil && SquirmyReactHost.controller == nil
      dismissRemoteToMainApp(in: windowScene, launchUserActivity: userActivity)
      if !wasCold,
         userActivity.activityType == NSUserActivityTypeBrowsingWeb,
         let url = userActivity.webpageURL,
         !SquirmyIntentBridge.shared.isURLHandlerReady {
        SquirmyIntentBridge.shared.bufferURL(url)
      }
    }
    super.scene(scene, continue: userActivity)
  }

  #if os(iOS)
  override func windowScene(
    _ windowScene: UIWindowScene,
    performActionFor shortcutItem: UIApplicationShortcutItem,
    completionHandler: @escaping (Bool) -> Void
  ) {
    if remote.isOpen {
      dismissRemoteToMainApp(in: windowScene)
    }
    super.windowScene(windowScene, performActionFor: shortcutItem, completionHandler: completionHandler)
  }
  #endif
  #endif

  override func scene(
    _ scene: UIScene,
    willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    #if SQUIRMY_APP_CLIP
    // A cold guest launch must not spin up the signed-in account or hand its link to Expo Router.
    for activity in connectionOptions.userActivities where remote.open(activity, in: scene, delegate: self) {
      return
    }
    #if targetEnvironment(simulator)
    if connectionOptions.urlContexts.isEmpty,
       connectionOptions.shortcutItem == nil,
       let url = JamInvitation.simulatorURL {
      let activity = NSUserActivity(activityType: NSUserActivityTypeBrowsingWeb)
      activity.webpageURL = url
      if remote.open(activity, in: scene, delegate: self) { return }
    }
    #endif
    #endif
    guard let windowScene = scene as? UIWindowScene,
          let provider = UIApplication.shared.delegate as? ExpoReactNativeFactoryProvider,
          let root = SquirmyReactHost.controller else {
      super.scene(scene, willConnectTo: session, options: connectionOptions)
      SquirmyReactHost.adopt(window?.rootViewController)
      return
    }
    if let otherWindow = root.viewIfLoaded?.window,
       let otherScene = otherWindow.windowScene,
       otherScene !== windowScene {
      Self.forward(connectionOptions, to: otherScene)
      if UIApplication.shared.supportsMultipleScenes {
        UIApplication.shared.requestSceneSessionDestruction(session, options: nil)
      }
      UIApplication.shared.requestSceneSessionActivation(otherScene.session, userActivity: nil, options: nil)
      return
    }
    let phoneWindow = UIWindow(windowScene: windowScene)
    window = phoneWindow
    provider.window = phoneWindow
    phoneWindow.rootViewController = root
    phoneWindow.makeKeyAndVisible()
    // JavaScript is running, so links and activities arrive as events rather than launch options.
    // If React Native was just woken headlessly and SystemSurfaces has not yet drained pending
    // URLs, buffer them here instead of emitting via openURLContexts (which would either drop
    // them before JS subscribes or double-deliver them).
    if !connectionOptions.urlContexts.isEmpty {
      if SquirmyIntentBridge.shared.isURLHandlerReady {
        self.scene(scene, openURLContexts: connectionOptions.urlContexts)
      } else {
        for context in connectionOptions.urlContexts {
          SquirmyIntentBridge.shared.bufferURL(context.url)
        }
      }
    }
    connectionOptions.userActivities.forEach { self.scene(scene, continue: $0) }
    #if os(iOS)
    if let shortcut = connectionOptions.shortcutItem {
      self.windowScene(windowScene, performActionFor: shortcut) { _ in }
    }
    #endif
  }

  override func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
    guard !URLContexts.isEmpty else { return }
    #if SQUIRMY_APP_CLIP
    var startedColdWithLaunchOptions = false
    if remote.isOpen, let windowScene = scene as? UIWindowScene {
      startedColdWithLaunchOptions = window == nil && SquirmyReactHost.controller == nil
      dismissRemoteToMainApp(in: windowScene, launchURL: URLContexts.first?.url)
    }
    #endif
    if !SquirmyIntentBridge.shared.isURLHandlerReady {
      for context in URLContexts {
        SquirmyIntentBridge.shared.bufferURL(context.url)
      }
      return
    }
    #if SQUIRMY_APP_CLIP
    if startedColdWithLaunchOptions { return }
    #endif
    super.scene(scene, openURLContexts: URLContexts)
  }

  override func sceneDidDisconnect(_ scene: UIScene) {
    #if SQUIRMY_APP_CLIP
    remote.disconnect()
    #endif
    // The root outlives its window: a background intent may still be using it.
    if let phoneWindow = window {
      phoneWindow.rootViewController = nil
      if let provider = UIApplication.shared.delegate as? ExpoReactNativeFactoryProvider, provider.window === phoneWindow {
        provider.window = nil
      }
    }
    super.sceneDidDisconnect(scene)
  }
}
