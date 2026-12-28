import ExpoModulesCore
import ObjectiveC
import UIKit

/**
 * Turns off the edge effects iOS 26 draws on scroll views (a dimming blur under the status bar
 * and the bars) by default. The queue's Soft Edge mode manages its own top effect. The app draws
 * its own top edge (`ScrollEdge`). It also lets the tab bar follow each page's scroll view
 * (`TabBarScrollViews.swift`), puts a tab's navigation stack on the pages' gutter
 * (`PageMargins.swift`), and absorbs stray taps in the gaps around the floating bottom tab bar and
 * mini-player (`TabBarGapShield.swift`).
 */
public class ScrollEdgesAppDelegate: ExpoAppDelegateSubscriber {
  public func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    UIScrollView.hideSystemEdgeEffects()
    UIScrollView.followPageScrollViews()
    UINavigationController.matchPageGutter()
    #if os(iOS)
    UITabBarController.shieldTabBarGaps()
    #endif
    return true
  }
}

extension UIWindow {
  private static var excludesScrollEdgesKey: UInt8 = 0

  /// Opts an overlay window (such as the installed Listen Together remote) out of the main app's
  /// global scroll-edge, tab-bar and page-gutter swizzles so it matches the standalone App Clip.
  public var squirmy_excludesScrollEdges: Bool {
    get { (objc_getAssociatedObject(self, &Self.excludesScrollEdgesKey) as? Bool) ?? false }
    set { objc_setAssociatedObject(self, &Self.excludesScrollEdgesKey, newValue, .OBJC_ASSOCIATION_RETAIN_NONATOMIC) }
  }
}

extension UIViewController {
  var squirmy_inExcludedScrollEdgesWindow: Bool {
    if let window = viewIfLoaded?.window { return window.squirmy_excludesScrollEdges }
    var ancestor = parent
    while let current = ancestor {
      if let window = current.viewIfLoaded?.window { return window.squirmy_excludesScrollEdges }
      ancestor = current.parent
    }
    if let window = navigationController?.viewIfLoaded?.window { return window.squirmy_excludesScrollEdges }
    if let window = tabBarController?.viewIfLoaded?.window { return window.squirmy_excludesScrollEdges }
    return false
  }
}

extension UIScrollView {
  private static var swizzled = false

  /// Hides each scroll view's edge effects when it joins a window, which covers React Native's,
  /// SwiftUI's and UIKit's alike, however a screen nests them.
  static func hideSystemEdgeEffects() {
    guard #available(iOS 26, *), !swizzled else { return }
    swizzled = true
    let original = #selector(UIView.didMoveToWindow)
    let replacement = #selector(UIScrollView.squirmy_didMoveToWindow)
    guard let originalMethod = class_getInstanceMethod(UIScrollView.self, original),
          let replacementMethod = class_getInstanceMethod(UIScrollView.self, replacement) else { return }
    // Add the method to UIScrollView first when it only inherits UIView's, so only scroll views change.
    if class_addMethod(UIScrollView.self, original, method_getImplementation(replacementMethod), method_getTypeEncoding(replacementMethod)) {
      class_replaceMethod(UIScrollView.self, replacement, method_getImplementation(originalMethod), method_getTypeEncoding(originalMethod))
    } else {
      method_exchangeImplementations(originalMethod, replacementMethod)
    }
  }

  @objc private func squirmy_didMoveToWindow() {
    squirmy_didMoveToWindow()
    guard let window, !window.squirmy_excludesScrollEdges else {
      squirmy_clearFollowState()
      return
    }
    squirmy_hideEdgeEffects()
  }

  /// The four edge effects hidden: the system's dimming blur under the bars, iOS 27's uniform top bar included.
  func squirmy_hideEdgeEffects() {
    guard #available(iOS 26, *), window?.squirmy_excludesScrollEdges != true else { return }
    for effect in [topEdgeEffect, bottomEdgeEffect, leftEdgeEffect, rightEdgeEffect] where !effect.isHidden {
      effect.isHidden = true
    }
  }
}
