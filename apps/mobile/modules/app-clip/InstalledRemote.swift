internal import Expo
#if canImport(SquirmyScrollEdges)
internal import SquirmyScrollEdges
#endif
import SwiftUI
import UIKit

/// When the full app is installed, iOS sends App Clip invocations to its scene.
/// A warm launch keeps the existing navigation stack, sheets and playback intact.
@MainActor
final class InstalledRemote {
  private enum Presentation: Equatable {
    case invitation(JamInvitation)
    case unavailable
  }

  private var overlay: UIWindow?
  private var presentation: Presentation?
  private weak var hiddenHostWindow: UIWindow?

  var isOpen: Bool { overlay != nil }
  var windowScene: UIWindowScene? { overlay?.windowScene }

  /// Whether `url` targets a Listen Together invite path (`/jam/...` or `/s/...`) on an
  /// associated domain, even when its authority or token is malformed.
  static func isJamLink(
    _ url: URL?,
    domains: [String] = Bundle.main.object(forInfoDictionaryKey: "SquirmyClipDomains") as? [String] ?? []
  ) -> Bool {
    guard let url,
          let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
          let host = parts.encodedHost?.lowercased() else { return false }
    let scheme = parts.scheme?.lowercased()
    var allowedHost = scheme == "https" && domains.contains { $0.lowercased() == host }
    #if targetEnvironment(simulator)
    if scheme == "http", ["localhost", "127.0.0.1"].contains(host) { allowedHost = true }
    #endif
    guard allowedHost else { return false }
    let path = parts.percentEncodedPath
    return path == "/jam" || path.hasPrefix("/jam/") || path == "/s" || path.hasPrefix("/s/")
  }

  func open(_ activity: NSUserActivity, in scene: UIScene, delegate: SquirmySceneDelegate) -> Bool {
    guard activity.activityType == NSUserActivityTypeBrowsingWeb,
          let windowScene = scene as? UIWindowScene else { return false }
    let next: Presentation
    if let invite = JamInvitation(activity.webpageURL) {
      next = .invitation(invite)
    } else if Self.isJamLink(activity.webpageURL) {
      next = .unavailable
    } else {
      return false
    }

    if let existing = overlay, existing.windowScene === windowScene, presentation == next {
      existing.makeKeyAndVisible()
      hideHostWindow(of: delegate, excluding: existing)
      return true
    }

    if let existing = overlay, existing.windowScene !== windowScene {
      disconnect(restoreHost: false)
    }

    let overlay: UIWindow
    if let existing = self.overlay {
      if existing.rootViewController?.presentedViewController != nil {
        existing.rootViewController?.dismiss(animated: false)
      }
      overlay = existing
    } else {
      overlay = UIWindow(windowScene: windowScene)
      #if canImport(SquirmyScrollEdges)
      overlay.squirmy_excludesScrollEdges = true
      #endif
      self.overlay = overlay
    }

    overlay.windowLevel = .normal + 1
    overlay.tintColor = UIColor(.jamAccent)
    let close: () -> Void = { [weak self, weak delegate] in
      guard let self, let delegate, let scene = self.overlay?.windowScene else { return }
      self.dismissToMainApp(in: scene, delegate: delegate)
    }
    switch next {
    case .invitation(let invite):
      let remote = RemoteView(invitation: invite, close: close, onEnd: { [weak self] in
        if self?.presentation == next { self?.presentation = nil }
      })
      overlay.rootViewController = UIHostingController(rootView: remote)
    case .unavailable:
      overlay.rootViewController = UIHostingController(rootView: UnavailableRemoteView(close: close))
    }
    presentation = next
    overlay.makeKeyAndVisible()
    hideHostWindow(of: delegate, excluding: overlay)
    return true
  }

  func dismissToMainApp(
    in windowScene: UIWindowScene,
    delegate: SquirmySceneDelegate,
    launchURL: URL? = nil,
    launchUserActivity: NSUserActivity? = nil
  ) {
    let restored = delegate.ensureMainWindow(
      in: windowScene,
      launchURL: launchURL,
      launchUserActivity: launchUserActivity
    )
    if restored || delegate.window != nil {
      disconnect(restoreHost: true)
    }
  }

  func disconnect(restoreHost: Bool = false) {
    if overlay?.rootViewController?.presentedViewController != nil {
      overlay?.rootViewController?.dismiss(animated: false)
    }
    overlay?.isHidden = true
    overlay?.rootViewController = nil
    overlay = nil
    presentation = nil
    if restoreHost {
      hiddenHostWindow?.isHidden = false
    }
    hiddenHostWindow = nil
  }

  private func hideHostWindow(of delegate: SquirmySceneDelegate, excluding overlay: UIWindow) {
    guard let hostWindow = delegate.window, hostWindow !== overlay else { return }
    hiddenHostWindow = hostWindow
    if !hostWindow.isHidden {
      hostWindow.isHidden = true
    }
  }
}

private struct UnavailableRemoteView: View {
  let close: () -> Void

  var body: some View {
    RemoteEmpty(
      title: "Link Unavailable",
      symbol: "person.2.slash",
      message: "Ask the host for a new link or scan the current code."
    ) {
      Button("Close", action: close)
        .buttonStyle(.borderedProminent)
    }
    .tint(.jamAccent)
  }
}
