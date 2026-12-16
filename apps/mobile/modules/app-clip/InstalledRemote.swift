internal import Expo
import SwiftUI
import UIKit

/// When the full app is installed, iOS sends App Clip invocations to its scene.
/// A warm launch keeps the existing navigation stack, sheets and playback intact.
@MainActor
final class InstalledRemote {
  private var overlay: UIWindow?

  func open(_ activity: NSUserActivity, in scene: UIScene, delegate: SquirmySceneDelegate) -> Bool {
    guard activity.activityType == NSUserActivityTypeBrowsingWeb,
          let invite = JamInvitation(activity.webpageURL),
          let scene = scene as? UIWindowScene else { return false }
    let overlay = self.overlay ?? UIWindow(windowScene: scene)
    self.overlay = overlay
    overlay.windowLevel = .normal + 1
    overlay.rootViewController = UIHostingController(rootView: RemoteView(invitation: invite) { [weak self, weak delegate] in
      guard let self, let delegate, let scene = self.overlay?.windowScene else { return }
      if delegate.window == nil {
        SquirmyReactHost.startIfNeeded()
        let phone = UIWindow(windowScene: scene)
        phone.rootViewController = SquirmyReactHost.controller
        delegate.window = phone
        (UIApplication.shared.delegate as? ExpoReactNativeFactoryProvider)?.window = phone
      }
      delegate.window?.makeKeyAndVisible()
      self.disconnect()
    })
    overlay.makeKeyAndVisible()
    return true
  }

  func disconnect() {
    overlay?.isHidden = true
    overlay?.rootViewController = nil
    overlay = nil
  }
}
