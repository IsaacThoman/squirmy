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
    guard window != nil else {
      squirmy_clearFollowState()
      return
    }
    squirmy_hideEdgeEffects()
  }

  /// The four edge effects hidden: the system's dimming blur under the bars, iOS 27's uniform top bar included.
  func squirmy_hideEdgeEffects() {
    guard #available(iOS 26, *) else { return }
    for effect in [topEdgeEffect, bottomEdgeEffect, leftEdgeEffect, rightEdgeEffect] where !effect.isHidden {
      effect.isHidden = true
    }
  }
}
