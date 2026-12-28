import ObjectiveC
import UIKit

private final class FollowState {
  weak var window: UIWindow?
  var size: CGSize
  init(window: UIWindow, size: CGSize) {
    self.window = window
    self.size = size
  }
}

/**
 * Tells each tab's pages which scroll view is theirs (`setContentScrollView(_:for: .bottom)`), so
 * the tab bar minimizes and expands smoothly as the user scrolls (`minimizeBehavior` in
 * `app/(tabs)/_layout.tsx`). UIKit looks for a scroll view only near the top of a page's views,
 * where React Native and the native lists never put it, and asks react-native-screens' tab
 * controller (which holds the tab's navigation stack) rather than the page in front.
 *
 * A scroll view takes its page once it lays out at a real vertical size in a window, re-evaluating
 * if Fabric resizes or recycles it across pages. Navigation transitions hand off the active page's
 * scroll view cleanly across push, pop, interactive swipe-back (completed or cancelled), and tab
 * switches without toggling `tabBarMinimizeBehavior` (which UIKit snaps without animating).
 */
extension UIScrollView {
  private static var following = false
  private static var followedKey: UInt8 = 0

  static func followPageScrollViews() {
    guard #available(iOS 26, *), !following else { return }
    following = true
    hideSystemEdgeEffects()
    exchange(UIScrollView.self, #selector(UIScrollView.layoutSubviews), #selector(UIScrollView.squirmy_layoutSubviews))
    exchange(UIViewController.self, #selector(UIViewController.viewWillAppear(_:)), #selector(UIViewController.squirmy_viewWillAppear(_:)))
    exchange(UIViewController.self, #selector(UIViewController.viewDidAppear(_:)), #selector(UIViewController.squirmy_viewDidAppear(_:)))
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

  private var squirmy_followState: FollowState? {
    get { objc_getAssociatedObject(self, &Self.followedKey) as? FollowState }
    set { objc_setAssociatedObject(self, &Self.followedKey, newValue, .OBJC_ASSOCIATION_RETAIN_NONATOMIC) }
  }

  var squirmy_followedWindow: UIWindow? {
    squirmy_followState?.window
  }

  func squirmy_clearFollowState() {
    squirmy_followState = nil
  }

  @objc func squirmy_layoutSubviews() {
    squirmy_layoutSubviews()
    guard let window, !window.squirmy_excludesScrollEdges else { return }
    let state = squirmy_followState
    // Fast path during scrolling: bounds.size is constant while contentOffset changes.
    if let state, state.window === window, state.size == bounds.size { return }
    // Here as well as on joining a window (`ScrollEdgesAppDelegate`): on iOS 27 a scroll view can
    // be given its edge effects again after it joins one, by the page it lands in.
    if state?.window !== window { squirmy_hideEdgeEffects() }
    // Fabric can lay out the scroll view before it has a frame, or before its page has one.
    guard bounds.width > 0, bounds.height > 0 else { return }
    let pageAndTab = tabPage(of: self)
    if let (page, _) = pageAndTab, page.view.bounds.width <= 0 || page.view.bounds.height <= 0 { return }
    squirmy_followState = FollowState(window: window, size: bounds.size)
    if let (page, tab) = pageAndTab { squirmy_takePage(page, tab: tab) }
  }

  /**
   * Whether this scroll view is eligible to own `page`'s tab-bar scroll tracking: enabled, visible,
   * vertical, and at least as wide as the page and half as tall (using `bounds`, which zoom
   * transition transforms do not shrink).
   */
  fileprivate func squirmy_canDriveTabBar(in page: UIViewController) -> Bool {
    guard !(self is UITextView), isScrollEnabled, !isHidden, alpha > 0.01 else { return false }
    if let collection = self as? UICollectionView,
       let flow = collection.collectionViewLayout as? UICollectionViewFlowLayout,
       flow.scrollDirection == .horizontal {
      return false
    }
    if alwaysBounceHorizontal && !alwaysBounceVertical { return false }
    let pageBounds = page.view.bounds
    guard pageBounds.width > 0, pageBounds.height > 0 else { return false }
    return bounds.width >= pageBounds.width * 0.9 && bounds.height >= pageBounds.height * 0.5
  }

  /**
   * Makes this the page's scroll view when it is the page's own and the page has no active scroll
   * view already. The tab follows the page in front of its stack (never mid-interactive-swipe).
   */
  private func squirmy_takePage(_ page: UIViewController, tab: UIViewController) {
    guard #available(iOS 26, *), squirmy_canDriveTabBar(in: page) else { return }
    if let current = page.contentScrollView(for: .bottom), current !== self,
       current.window != nil, current.isDescendant(of: page.view), current.squirmy_canDriveTabBar(in: page) {
      return
    }
    page.setContentScrollView(self, for: .bottom)
    page.squirmy_handToTab(tab)
  }
}

extension UIViewController {
  @objc func squirmy_viewWillAppear(_ animated: Bool) {
    squirmy_viewWillAppear(animated)
    guard #available(iOS 26, *),
          !squirmy_inExcludedScrollEdgesWindow,
          parent is UINavigationController,
          let tab = tabController(of: self),
          !tab.squirmy_inExcludedScrollEdgesWindow else { return }

    if let coordinator = transitionCoordinator {
      if coordinator.isInteractive {
        // Wait for the user to commit an interactive pop before swapping the tab's scroll view.
        var committed = false
        coordinator.notifyWhenInteractionChanges { [weak self, weak tab] context in
          guard let self, let tab, !context.isCancelled, !committed else { return }
          committed = true
          self.squirmy_syncTabScrollView(in: tab, allowInteractive: true)
        }
        coordinator.animate(alongsideTransition: nil) { [weak self, weak tab] context in
          guard let self, let tab else { return }
          if context.isCancelled {
            self.navigationController?.topViewController?.squirmy_syncTabScrollView(in: tab)
          } else {
            self.squirmy_syncTabScrollView(in: tab, clearIfMissing: true)
          }
        }
      } else {
        // Non-interactive push or pop: hand off as soon as the incoming scroll view is in the window.
        squirmy_syncTabScrollView(in: tab, allowInteractive: true)
        coordinator.animate(alongsideTransition: { [weak self, weak tab] _ in
          guard let self, let tab else { return }
          self.squirmy_syncTabScrollView(in: tab, allowInteractive: true)
        }) { [weak self, weak tab] context in
          guard let self, let tab else { return }
          if context.isCancelled {
            self.navigationController?.topViewController?.squirmy_syncTabScrollView(in: tab)
          } else {
            self.squirmy_syncTabScrollView(in: tab, clearIfMissing: true)
          }
        }
      }
    } else {
      squirmy_syncTabScrollView(in: tab, clearIfMissing: true)
    }
  }

  @objc func squirmy_viewDidAppear(_ animated: Bool) {
    squirmy_viewDidAppear(animated)
    guard #available(iOS 26, *),
          !squirmy_inExcludedScrollEdgesWindow,
          parent is UINavigationController,
          let tab = tabController(of: self),
          !tab.squirmy_inExcludedScrollEdgesWindow else { return }
    squirmy_syncTabScrollView(in: tab, clearIfMissing: true)
  }

  /**
   * Ensures `tab` observes this page's scroll view when it is the active top of its stack.
   * When `clearIfMissing` is true and the page has no scroll view (e.g., an empty/error state),
   * detaches any stale scroll view from a previous page.
   */
  fileprivate func squirmy_syncTabScrollView(
    in tab: UIViewController,
    allowInteractive: Bool = false,
    clearIfMissing: Bool = false
  ) {
    guard #available(iOS 26, *),
          !squirmy_inExcludedScrollEdgesWindow,
          !tab.squirmy_inExcludedScrollEdgesWindow,
          navigationController?.topViewController === self else { return }
    if let scrollView = squirmy_resolveContentScrollView() {
      if scrollView.window != nil {
        squirmy_handToTab(tab, allowInteractive: allowInteractive)
      }
    } else if clearIfMissing, tab !== self, tab.contentScrollView(for: .bottom) != nil {
      tab.setContentScrollView(nil, for: .bottom)
    }
  }

  /** Returns the page's active bottom content scroll view, finding one in the hierarchy if needed. */
  fileprivate func squirmy_resolveContentScrollView() -> UIScrollView? {
    guard #available(iOS 26, *), let root = viewIfLoaded else { return nil }
    if let existing = contentScrollView(for: .bottom),
       existing.isDescendant(of: root), existing.squirmy_canDriveTabBar(in: self) {
      return existing
    }
    if let found = squirmy_findScrollView(in: root) {
      setContentScrollView(found, for: .bottom)
      return found
    }
    return nil
  }

  private func squirmy_findScrollView(in root: UIView) -> UIScrollView? {
    if let scrollView = root as? UIScrollView, scrollView.squirmy_canDriveTabBar(in: self) {
      return scrollView
    }
    for subview in root.subviews {
      if let found = squirmy_findScrollView(in: subview) { return found }
    }
    return nil
  }

  /** The tab follows this page's scroll view while the page is in front of its stack. */
  fileprivate func squirmy_handToTab(_ tab: UIViewController, allowInteractive: Bool = false) {
    guard #available(iOS 26, *), tab !== self,
          let scrollView = contentScrollView(for: .bottom), scrollView.window != nil else { return }
    if let stack = navigationController {
      if stack.topViewController !== self { return }
      if !allowInteractive, let coordinator = stack.transitionCoordinator, coordinator.isInteractive { return }
    }
    if tab.contentScrollView(for: .bottom) !== scrollView { tab.setContentScrollView(scrollView, for: .bottom) }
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
