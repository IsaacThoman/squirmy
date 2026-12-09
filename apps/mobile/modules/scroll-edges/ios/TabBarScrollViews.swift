import ObjectiveC
import UIKit

private final class WeakWindow {
  weak var value: UIWindow?
  init(_ value: UIWindow) { self.value = value }
}

/**
 * Tells each tab's pages which scroll view is theirs (`setContentScrollView(_:for: .bottom)`), so
 * the tab bar minimizes as it scrolls down (`minimizeBehavior` in `app/(tabs)/_layout.tsx`).
 * UIKit looks for it only near the top of a page's views, where React Native and the native
 * lists never put it, and asks react-native-screens' tab controller (which holds the tab's
 * navigation stack) rather than the page in front.
 *
 * A scroll view takes the page the first time it lays out at a real size in a window; a page
 * that appears again (going back) hands its own to the tab.
 *
 * The tab bar grows back only when a page scrolls up, so a page that appears at its top (pushed,
 * or gone back to) or jumps there (a new Library section) would keep the bar its previous page
 * minimized. Those bring it back, as Apple Music's does at a scroll view's top.
 */
extension UIScrollView {
  private static var following = false
  private static var followedKey: UInt8 = 0

  static func followPageScrollViews() {
    guard #available(iOS 26, *), !following else { return }
    following = true
    exchange(UIScrollView.self, #selector(UIScrollView.layoutSubviews), #selector(UIScrollView.squirmy_layoutSubviews))
    exchange(UIViewController.self, #selector(UIViewController.viewDidAppear(_:)), #selector(UIViewController.squirmy_viewDidAppear(_:)))
    exchange(UIScrollView.self, #selector(UIScrollView.setContentOffset(_:animated:)), #selector(UIScrollView.squirmy_setContentOffset(_:animated:)))
  }

  /**
   * A jump straight to the top (not an animated scroll up, which grows the bar on its own). Never
   * under a finger or a fling: a list keeping its place as its insets change sets its offset then.
   */
  @objc func squirmy_setContentOffset(_ offset: CGPoint, animated: Bool) {
    let jumpedFromBelowTop = !animated && !squirmy_atTop
    squirmy_setContentOffset(offset, animated: animated)
    guard #available(iOS 26, *), jumpedFromBelowTop, !isTracking, !isDecelerating, window != nil, squirmy_atTop,
          let (_, tab) = tabPage(of: self), tab.contentScrollView(for: .bottom) === self else { return }
    tab.tabBarController?.squirmy_expandTabBar()
  }

  /** Whether this rests at its top. */
  fileprivate var squirmy_atTop: Bool {
    contentOffset.y <= -adjustedContentInset.top + 1
  }

  private static func exchange(_ type: AnyClass, _ original: Selector, _ replacement: Selector) {
    guard let originalMethod = class_getInstanceMethod(type, original),
          let replacementMethod = class_getInstanceMethod(type, replacement) else { return }
    // Install an override for inherited methods so the superclass keeps its implementation.
    if class_addMethod(type, original, method_getImplementation(replacementMethod), method_getTypeEncoding(replacementMethod)) {
      class_replaceMethod(type, replacement, method_getImplementation(originalMethod), method_getTypeEncoding(originalMethod))
    } else {
      method_exchangeImplementations(originalMethod, replacementMethod)
    }
  }

  var squirmy_followedWindow: UIWindow? {
    (objc_getAssociatedObject(self, &Self.followedKey) as? WeakWindow)?.value
  }

  @objc func squirmy_layoutSubviews() {
    squirmy_layoutSubviews()
    // Once per window: a scroll view lays out on every frame it scrolls.
    guard let window, squirmy_followedWindow !== window else { return }
    // Here as well as on joining a window (`ScrollEdgesAppDelegate`): on iOS 27 a scroll view can
    // be given its edge effects again after it joins one, by the page it lands in.
    squirmy_hideEdgeEffects()
    // Fabric can lay out the scroll view before it has a frame, or before its page has one.
    guard bounds.width > 0, bounds.height > 0 else { return }
    let pageAndTab = tabPage(of: self)
    if let (page, _) = pageAndTab, page.view.bounds.width <= 0 { return }
    objc_setAssociatedObject(self, &Self.followedKey, WeakWindow(window), .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
    if let (page, tab) = pageAndTab { squirmy_takePage(page, tab: tab) }
  }

  /**
   * Makes this the page's scroll view when it is the page's own: as wide as the page and at
   * least half as tall, so a rail, a field or a small SwiftUI form never takes it, and only while
   * the page has no such view on screen already. The tab follows the page in front of its stack.
   */
  private func squirmy_takePage(_ page: UIViewController, tab: UIViewController) {
    guard #available(iOS 26, *), !(self is UITextView) else { return }
    let bounds = page.view.bounds
    guard frame.width >= bounds.width * 0.9, frame.height >= bounds.height * 0.5 else { return }
    if let current = page.contentScrollView(for: .bottom), current !== self, current.window != nil { return }
    page.setContentScrollView(self, for: .bottom)
    page.squirmy_handToTab(tab)
  }
}

extension UIViewController {
  @objc func squirmy_viewDidAppear(_ animated: Bool) {
    squirmy_viewDidAppear(animated)
    guard #available(iOS 26, *), parent is UINavigationController, let tab = tabController(of: self) else { return }
    squirmy_handToTab(tab)
    if navigationController?.topViewController === self, contentScrollView(for: .bottom)?.squirmy_atTop ?? true {
      tab.tabBarController?.squirmy_expandTabBar()
    }
  }

  /** The tab follows this page's scroll view while the page is in front of its stack. */
  fileprivate func squirmy_handToTab(_ tab: UIViewController) {
    guard #available(iOS 26, *), tab !== self, let scrollView = contentScrollView(for: .bottom), scrollView.window != nil else { return }
    if let stack = navigationController, stack.topViewController !== self { return }
    if tab.contentScrollView(for: .bottom) !== scrollView { tab.setContentScrollView(scrollView, for: .bottom) }
  }
}

extension UITabBarController {
  /**
   * Brings a minimized tab bar back. UIKit has no call for it, but a tab bar that may not minimize
   * is full, and it keeps that once allowed to again.
   */
  fileprivate func squirmy_expandTabBar() {
    guard #available(iOS 26, *) else { return }
    let behavior = tabBarMinimizeBehavior
    guard behavior != .never else { return }
    tabBarMinimizeBehavior = .never
    tabBarMinimizeBehavior = behavior
  }
}

/** The tab bar controller's child that `controller` is in: the tab's own controller. */
func tabController(of controller: UIViewController) -> UIViewController? {
  var current: UIViewController? = controller
  while let candidate = current {
    if candidate.parent is UITabBarController { return candidate }
    current = candidate.parent
  }
  return nil
}

/**
 * The page `view` is on (the screen in a tab's stack, or the tab itself) and the tab's own
 * controller; never a sheet or an overlay.
 */
private func tabPage(of view: UIView) -> (UIViewController, UIViewController)? {
  var responder: UIResponder? = view.next
  while let current = responder, !(current is UIViewController) { responder = current.next }
  var controller = responder as? UIViewController
  var page: UIViewController?
  while let current = controller {
    if page == nil, current.parent is UINavigationController || current.parent is UITabBarController { page = current }
    if current.parent is UITabBarController, let page { return (page, current) }
    controller = current.parent
  }
  return nil
}
