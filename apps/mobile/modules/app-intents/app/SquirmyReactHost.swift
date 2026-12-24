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

  override func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
    if remote.open(userActivity, in: scene, delegate: self) { return }
    super.scene(scene, continue: userActivity)
  }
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
    if let url = JamInvitation.simulatorURL {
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
    let phoneWindow = UIWindow(windowScene: windowScene)
    window = phoneWindow
    provider.window = phoneWindow
    phoneWindow.rootViewController = root
    phoneWindow.makeKeyAndVisible()
    // JavaScript is running, so links and activities arrive as events rather than launch options.
    // If React Native was just woken headlessly and SystemSurfaces has not yet drained pending
    // URLs, buffer them here instead of emitting via openURLContexts (which would either drop
    // them before JS subscribes or double-deliver them).
    if SquirmyIntentBridge.shared.isURLHandlerReady {
      self.scene(scene, openURLContexts: connectionOptions.urlContexts)
    } else {
      for context in connectionOptions.urlContexts {
        SquirmyIntentBridge.shared.bufferURL(context.url)
      }
    }
    connectionOptions.userActivities.forEach { self.scene(scene, continue: $0) }
    if let shortcut = connectionOptions.shortcutItem {
      self.windowScene(windowScene, performActionFor: shortcut) { _ in }
    }
  }

  override func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
    if !SquirmyIntentBridge.shared.isURLHandlerReady {
      for context in URLContexts {
        SquirmyIntentBridge.shared.bufferURL(context.url)
      }
      return
    }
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
