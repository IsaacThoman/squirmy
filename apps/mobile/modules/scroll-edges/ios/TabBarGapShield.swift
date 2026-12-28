#if os(iOS)
import ObjectiveC
import UIKit

/**
 * Stops accidental taps through the gaps around iOS 26's floating glass tab bar and bottom
 * accessory (the mini-player) from reaching the page behind them.
 *
 * UIKit places the floating tab bar and `bottomAccessory` inside a passthrough container above
 * the tab's content, leaving an 8-point vertical gap between the two pills (plus the narrow
 * margins around them and the home-indicator strip beneath the bar). A thumb that misses the
 * mini-player or tab bar by a few points otherwise falls straight through to a hidden song row
 * underneath and starts playing it.
 *
 * A transparent shield view sits directly below the tab bar's container inside
 * `UITabBarController.view`: UIKit still hit-tests the tab bar and mini-player first with their
 * own capsule shapes, and only touches that neither claimed are absorbed within the bottom
 * chrome's footprint. Top-docked iPad tab bars, hidden tab bars, and the open sides in landscape
 * stay untouched.
 */
extension UITabBarController {
  private static var shielding = false
  private static var shieldKey: UInt8 = 0

  static func shieldTabBarGaps() {
    guard #available(iOS 26, *), !shielding else { return }
    shielding = true
    let original = #selector(UIViewController.viewDidLayoutSubviews)
    let replacement = #selector(UITabBarController.squirmy_tabBarViewDidLayoutSubviews)
    guard let originalMethod = class_getInstanceMethod(UITabBarController.self, original),
          let replacementMethod = class_getInstanceMethod(UITabBarController.self, replacement) else { return }
    // Install on UITabBarController itself when it inherits UIViewController's implementation so
    // other view controllers keep theirs unchanged.
    if class_addMethod(UITabBarController.self, original, method_getImplementation(replacementMethod), method_getTypeEncoding(replacementMethod)) {
      class_replaceMethod(UITabBarController.self, replacement, method_getImplementation(originalMethod), method_getTypeEncoding(originalMethod))
    } else {
      method_exchangeImplementations(originalMethod, replacementMethod)
    }
  }

  private var squirmy_gapShield: TabBarGapShieldView? {
    get { objc_getAssociatedObject(self, &Self.shieldKey) as? TabBarGapShieldView }
    set { objc_setAssociatedObject(self, &Self.shieldKey, newValue, .OBJC_ASSOCIATION_RETAIN_NONATOMIC) }
  }

  @objc func squirmy_tabBarViewDidLayoutSubviews() {
    squirmy_tabBarViewDidLayoutSubviews()
    guard #available(iOS 26, *) else { return }
    squirmy_positionGapShield()
  }

  @available(iOS 26, *)
  func squirmy_positionGapShield() {
    guard let container = viewIfLoaded else { return }
    if squirmy_inExcludedScrollEdgesWindow {
      squirmy_gapShield?.removeFromSuperview()
      return
    }
    // Find the lowest-indexed direct subview of the tab controller's view that hosts the tab bar
    // or bottom accessory, so the shield always sits beneath both pills and above the page.
    let barHost = Self.directSubview(of: container, containing: tabBar)
    let accessoryHost = bottomAccessory.flatMap { Self.directSubview(of: container, containing: $0.contentView) }
    let hosts = [barHost, accessoryHost].compactMap { $0 }
    guard let chromeHost = hosts.min(by: {
      (container.subviews.firstIndex(of: $0) ?? .max) < (container.subviews.firstIndex(of: $1) ?? .max)
    }) else { return }

    // Bail out if the selected page somehow shares a direct host with the chrome.
    if let contentView = selectedViewController?.viewIfLoaded,
       let contentHost = Self.directSubview(of: container, containing: contentView) {
      if contentHost === chromeHost {
        squirmy_gapShield?.removeFromSuperview()
        return
      }
      if let contentIndex = container.subviews.firstIndex(of: contentHost),
         let chromeIndex = container.subviews.firstIndex(of: chromeHost),
         chromeIndex <= contentIndex {
        squirmy_gapShield?.removeFromSuperview()
        return
      }
    }

    let shield = squirmy_gapShield ?? {
      let created = TabBarGapShieldView(tabController: self)
      squirmy_gapShield = created
      return created
    }()

    if shield.frame != container.bounds {
      shield.frame = container.bounds
    }

    if shield.superview !== container {
      container.insertSubview(shield, belowSubview: chromeHost)
    } else if let shieldIndex = container.subviews.firstIndex(of: shield),
              let hostIndex = container.subviews.firstIndex(of: chromeHost),
              shieldIndex != hostIndex - 1 {
      container.insertSubview(shield, belowSubview: chromeHost)
    }
  }

  private static func directSubview(of container: UIView, containing descendant: UIView) -> UIView? {
    var current: UIView? = descendant
    while let view = current {
      if view.superview === container { return view }
      current = view.superview
    }
    return nil
  }
}

@available(iOS 26, *)
final class TabBarGapShieldView: UIView {
  weak var tabController: UITabBarController?

  /// Side margins at most this wide (iPhone's 21 pt, compact iPad's 10 pt) are absorbed with the
  /// chrome; wider margins (landscape iPhone's 106 pt, wide windows) stay interactive.
  static let maxEdgeMargin: CGFloat = 24

  init(tabController: UITabBarController) {
    self.tabController = tabController
    super.init(frame: .zero)
    backgroundColor = .clear
    isOpaque = false
    autoresizingMask = [.flexibleWidth, .flexibleHeight]
    isAccessibilityElement = false
    accessibilityElementsHidden = true
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

  override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
    guard !isHidden, isUserInteractionEnabled, alpha > 0.01,
          let tabController,
          let region = Self.shieldedRect(for: tabController, in: self),
          region.contains(point) else {
      return nil
    }
    return self
  }

  /**
   * The bottom-chrome region where unclaimed touches must not fall through to the page underneath:
   * the union of the bottom-docked tab bar's visible platters and the bottom accessory (covering
   * the gap between them, any gap between separated/minimized pills, and the home-indicator strip
   * below them). Returns `nil` when the tab bar is hidden or docked at the top (wide iPad).
   */
  static func shieldedRect(for tabController: UITabBarController, in view: UIView) -> CGRect? {
    let bounds = view.bounds
    guard !bounds.isEmpty,
          !tabController.squirmy_inExcludedScrollEdgesWindow,
          view.window?.squirmy_excludesScrollEdges != true,
          !tabController.isTabBarHidden else { return nil }

    let tabBar = tabController.tabBar
    guard tabBar.window != nil, !tabBar.isHidden, tabBar.alpha > 0.01 else { return nil }
    let barFrame = tabBar.convert(tabBar.bounds, to: view).intersection(bounds)
    guard !barFrame.isEmpty, barFrame.midY > bounds.midY else { return nil }

    var rect = tabBarContentFrame(tabBar, within: barFrame, in: view) ?? barFrame

    if let accessory = tabController.bottomAccessory?.contentView,
       accessory.window != nil, !accessory.isHidden, accessory.alpha > 0.01 {
      let accFrame = accessory.convert(accessory.bounds, to: view).intersection(bounds)
      if !accFrame.isEmpty, accFrame.midY > bounds.midY {
        rect = rect.union(accFrame)
      }
    }

    let leftMargin = rect.minX - bounds.minX
    let rightMargin = bounds.maxX - rect.maxX
    if leftMargin <= maxEdgeMargin, rightMargin <= maxEdgeMargin {
      rect.origin.x = bounds.minX
      rect.size.width = bounds.width
    }

    // Extend to the bottom edge so the strip below the floating tab bar pill cannot pass taps
    // through either; system home-indicator gestures still preempt view hit-testing.
    rect.size.height = max(rect.height, bounds.maxY - rect.minY)
    return rect
  }

  /// Bounding rect of the tab bar's visible subviews (the floating glass platters), so centered
  /// landscape platters don't widen the shield across the open margins on either side.
  private static func tabBarContentFrame(_ tabBar: UITabBar, within barFrame: CGRect, in view: UIView) -> CGRect? {
    var narrowUnion: CGRect?
    var allUnion: CGRect?
    for subview in tabBar.subviews where !subview.isHidden && subview.alpha > 0.01 {
      let frame = subview.convert(subview.bounds, to: view).intersection(barFrame)
      guard !frame.isEmpty else { continue }
      allUnion = allUnion.map { $0.union(frame) } ?? frame
      if frame.width < barFrame.width - 1 {
        narrowUnion = narrowUnion.map { $0.union(frame) } ?? frame
      }
    }
    return narrowUnion ?? allUnion
  }
}
#endif
