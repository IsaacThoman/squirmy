import UIKit
import XCTest
@testable import SquirmyScrollEdges

@MainActor
final class TabBarScrollViewsTests: XCTestCase {
  private let frame = CGRect(x: 0, y: 0, width: 320, height: 480)

  func testFollowingDoesNotRetainWindowOrScrollView() throws {
    guard #available(iOS 26, *) else { throw XCTSkip("Scroll view following requires iOS 26.") }
    UIScrollView.followPageScrollViews()

    weak var releasedWindow: UIWindow?
    weak var releasedScrollView: UIScrollView?
    autoreleasepool {
      let window = UIWindow(frame: frame)
      let scrollView = UIScrollView(frame: frame)
      releasedWindow = window
      releasedScrollView = scrollView
      window.addSubview(scrollView)
      scrollView.layoutSubviews()
      XCTAssertTrue(scrollView.squirmy_followedWindow === window)
    }
    XCTAssertNil(releasedWindow)
    XCTAssertNil(releasedScrollView)
  }

  func testFollowingWaitsForScrollViewAndTabPageToLayOut() throws {
    guard #available(iOS 26, *) else { throw XCTSkip("Scroll view following requires iOS 26.") }
    UIScrollView.followPageScrollViews()

    let window = UIWindow(frame: frame)
    let tab = UITabBarController()
    let page = UIViewController()
    tab.viewControllers = [page]
    window.rootViewController = tab
    window.isHidden = false
    defer { window.isHidden = true }
    window.layoutIfNeeded()

    let scrollView = UIScrollView(frame: .zero)
    page.view.addSubview(scrollView)
    XCTAssertTrue(scrollView.window === window)
    scrollView.layoutSubviews()
    XCTAssertNil(scrollView.squirmy_followedWindow)

    let pageBounds = page.view.bounds
    page.view.bounds.size.width = 0
    scrollView.frame = pageBounds
    scrollView.layoutSubviews()
    XCTAssertNil(scrollView.squirmy_followedWindow)

    page.view.bounds = pageBounds
    scrollView.layoutSubviews()
    XCTAssertTrue(scrollView.squirmy_followedWindow === window)
    XCTAssertTrue(page.contentScrollView(for: .bottom) === scrollView)
  }

  func testNavigationAndScrollToTopNeverToggleMinimizeBehavior() throws {
    guard #available(iOS 26, *) else { throw XCTSkip("Tab bar minimization requires iOS 26.") }
    UIScrollView.followPageScrollViews()

    let (window, tabBar, tabWrapper, stack, root) = makeTabHierarchy()
    defer { window.isHidden = true }

    let rootScroll = makeScrollView(in: root)
    rootScroll.layoutSubviews()
    XCTAssertTrue(tabWrapper.contentScrollView(for: .bottom) === rootScroll)
    tabBar.behaviorWrites.removeAll()

    // Jumping to top programmatically must not snap tabBarMinimizeBehavior.
    rootScroll.setContentOffset(CGPoint(x: 0, y: 120), animated: false)
    rootScroll.setContentOffset(.zero, animated: false)
    XCTAssertTrue(tabBar.behaviorWrites.isEmpty)

    // Pushing and popping pages must not toggle tabBarMinimizeBehavior.
    let pushed = UIViewController()
    stack.pushViewController(pushed, animated: false)
    window.layoutIfNeeded()
    let pushedScroll = makeScrollView(in: pushed)
    pushedScroll.layoutSubviews()
    pushed.viewWillAppear(false)
    pushed.viewDidAppear(false)
    XCTAssertTrue(tabWrapper.contentScrollView(for: .bottom) === pushedScroll)
    XCTAssertTrue(tabBar.behaviorWrites.isEmpty)

    stack.popViewController(animated: false)
    window.layoutIfNeeded()
    root.viewWillAppear(false)
    root.viewDidAppear(false)
    XCTAssertTrue(tabWrapper.contentScrollView(for: .bottom) === rootScroll)
    XCTAssertTrue(tabBar.behaviorWrites.isEmpty)
  }

  func testRecycledScrollViewReattachesToNewPageInSameWindow() throws {
    guard #available(iOS 26, *) else { throw XCTSkip("Scroll view following requires iOS 26.") }
    UIScrollView.followPageScrollViews()

    let (window, _, tabWrapper, stack, root) = makeTabHierarchy()
    defer { window.isHidden = true }

    let recycled = makeScrollView(in: root)
    recycled.layoutSubviews()
    XCTAssertTrue(root.contentScrollView(for: .bottom) === recycled)
    XCTAssertTrue(tabWrapper.contentScrollView(for: .bottom) === recycled)

    // Simulate Fabric detaching the scroll view into its recycle pool and mounting it on a pushed page.
    recycled.removeFromSuperview()
    XCTAssertNil(recycled.squirmy_followedWindow)

    let artist = UIViewController()
    stack.pushViewController(artist, animated: false)
    window.layoutIfNeeded()
    recycled.frame = artist.view.bounds
    artist.view.addSubview(recycled)
    recycled.layoutSubviews()

    XCTAssertTrue(recycled.squirmy_followedWindow === window)
    XCTAssertTrue(artist.contentScrollView(for: .bottom) === recycled)
    XCTAssertTrue(tabWrapper.contentScrollView(for: .bottom) === recycled)
  }

  func testScrollViewResizedFromSmallToFullHeightClaimsPage() throws {
    guard #available(iOS 26, *) else { throw XCTSkip("Scroll view following requires iOS 26.") }
    UIScrollView.followPageScrollViews()

    let (window, _, tabWrapper, _, root) = makeTabHierarchy()
    defer { window.isHidden = true }

    let scrollView = UIScrollView(frame: CGRect(x: 0, y: 0, width: frame.width, height: 100))
    root.view.addSubview(scrollView)
    scrollView.layoutSubviews()
    XCTAssertNil(root.contentScrollView(for: .bottom))

    scrollView.frame = root.view.bounds
    scrollView.layoutSubviews()
    XCTAssertTrue(root.contentScrollView(for: .bottom) === scrollView)
    XCTAssertTrue(tabWrapper.contentScrollView(for: .bottom) === scrollView)
  }

  func testZoomTransformDoesNotPreventClaimingPage() throws {
    guard #available(iOS 26, *) else { throw XCTSkip("Scroll view following requires iOS 26.") }
    UIScrollView.followPageScrollViews()

    let (window, _, tabWrapper, stack, _) = makeTabHierarchy()
    defer { window.isHidden = true }

    let zoomed = UIViewController()
    stack.pushViewController(zoomed, animated: false)
    window.layoutIfNeeded()

    let scrollView = UIScrollView(frame: zoomed.view.bounds)
    scrollView.transform = CGAffineTransform(scaleX: 0.3, y: 0.3)
    zoomed.view.addSubview(scrollView)
    scrollView.layoutSubviews()

    XCTAssertTrue(zoomed.contentScrollView(for: .bottom) === scrollView)
    XCTAssertTrue(tabWrapper.contentScrollView(for: .bottom) === scrollView)
  }

  func testNonScrollableAndHorizontalScrollViewsAreIgnored() throws {
    guard #available(iOS 26, *) else { throw XCTSkip("Scroll view following requires iOS 26.") }
    UIScrollView.followPageScrollViews()

    let (window, _, tabWrapper, _, root) = makeTabHierarchy()
    defer { window.isHidden = true }

    let disabled = UICollectionView(frame: root.view.bounds, collectionViewLayout: UICollectionViewFlowLayout())
    disabled.isScrollEnabled = false
    root.view.addSubview(disabled)
    disabled.layoutSubviews()
    XCTAssertNil(root.contentScrollView(for: .bottom))

    let horizontalLayout = UICollectionViewFlowLayout()
    horizontalLayout.scrollDirection = .horizontal
    let rail = UICollectionView(frame: root.view.bounds, collectionViewLayout: horizontalLayout)
    root.view.addSubview(rail)
    rail.layoutSubviews()
    XCTAssertNil(root.contentScrollView(for: .bottom))

    let pager = UIScrollView(frame: root.view.bounds)
    pager.alwaysBounceHorizontal = true
    pager.alwaysBounceVertical = false
    root.view.addSubview(pager)
    pager.layoutSubviews()
    XCTAssertNil(root.contentScrollView(for: .bottom))

    let pageScroll = makeScrollView(in: root)
    pageScroll.layoutSubviews()
    XCTAssertTrue(root.contentScrollView(for: .bottom) === pageScroll)
    XCTAssertTrue(tabWrapper.contentScrollView(for: .bottom) === pageScroll)
  }

  func testPushAndPopSyncTabScrollViewAndClearForScrolllessPage() throws {
    guard #available(iOS 26, *) else { throw XCTSkip("Scroll view following requires iOS 26.") }
    UIScrollView.followPageScrollViews()

    let (window, _, tabWrapper, stack, root) = makeTabHierarchy()
    defer { window.isHidden = true }

    let rootScroll = makeScrollView(in: root)
    rootScroll.layoutSubviews()
    XCTAssertTrue(tabWrapper.contentScrollView(for: .bottom) === rootScroll)

    let artist = UIViewController()
    stack.pushViewController(artist, animated: false)
    window.layoutIfNeeded()
    let artistScroll = makeScrollView(in: artist)
    artistScroll.layoutSubviews()
    XCTAssertTrue(tabWrapper.contentScrollView(for: .bottom) === artistScroll)

    let emptyErrorPage = UIViewController()
    stack.pushViewController(emptyErrorPage, animated: false)
    window.layoutIfNeeded()
    emptyErrorPage.viewWillAppear(false)
    emptyErrorPage.viewDidAppear(false)
    XCTAssertNil(tabWrapper.contentScrollView(for: .bottom))

    stack.popViewController(animated: false)
    window.layoutIfNeeded()
    artist.viewWillAppear(false)
    artist.viewDidAppear(false)
    XCTAssertTrue(tabWrapper.contentScrollView(for: .bottom) === artistScroll)

    stack.popViewController(animated: false)
    window.layoutIfNeeded()
    root.viewWillAppear(false)
    root.viewDidAppear(false)
    XCTAssertTrue(tabWrapper.contentScrollView(for: .bottom) === rootScroll)
  }

  func testTabNavigationStackPreservesVerticalMargins() {
    UINavigationController.matchPageGutter()
    let tab = UITabBarController()
    let stack = UINavigationController(rootViewController: UIViewController())
    tab.viewControllers = [stack]
    stack.view.directionalLayoutMargins = NSDirectionalEdgeInsets(top: 8, leading: 0, bottom: 12, trailing: 0)
    let expectedGutter = max(22, stack.systemMinimumLayoutMargins.trailing)
    stack.viewWillLayoutSubviews()

    let margins = stack.view.directionalLayoutMargins
    XCTAssertEqual(margins.top, 8)
    XCTAssertEqual(margins.bottom, 12)
    XCTAssertEqual(margins.leading, expectedGutter)
    XCTAssertEqual(margins.trailing, expectedGutter)
  }

  func testExcludedWindowSkipsEdgeEffectsScrollFollowingAndPageMargins() throws {
    guard #available(iOS 26, *) else { throw XCTSkip("Scroll edge and tab bar swizzles require iOS 26.") }
    UIScrollView.hideSystemEdgeEffects()
    UIScrollView.followPageScrollViews()
    UINavigationController.matchPageGutter()

    let window = UIWindow(frame: frame)
    window.squirmy_excludesScrollEdges = true
    let tabBar = RecordingTabBarController()
    let root = UIViewController()
    let stack = UINavigationController(rootViewController: root)
    stack.view.directionalLayoutMargins = NSDirectionalEdgeInsets(top: 8, leading: 10, bottom: 12, trailing: 10)
    tabBar.viewControllers = [stack]
    window.rootViewController = tabBar
    window.isHidden = false
    defer { window.isHidden = true }
    window.layoutIfNeeded()

    let scrollView = makeScrollView(in: root)
    scrollView.layoutSubviews()
    XCTAssertFalse(scrollView.topEdgeEffect.isHidden)
    XCTAssertFalse(scrollView.bottomEdgeEffect.isHidden)
    XCTAssertNil(scrollView.squirmy_followedWindow)
    XCTAssertNil(root.contentScrollView(for: .bottom))

    // Explicit contentScrollView set by the guest remote must not be cleared on viewDidAppear.
    root.setContentScrollView(scrollView, for: .bottom)
    stack.setContentScrollView(scrollView, for: .bottom)
    let pushed = UIViewController()
    stack.pushViewController(pushed, animated: false)
    window.layoutIfNeeded()
    pushed.viewWillAppear(false)
    pushed.viewDidAppear(false)
    XCTAssertTrue(stack.contentScrollView(for: .bottom) === scrollView)

    // Page margins stay untouched in excluded overlay windows.
    XCTAssertTrue(stack.viewRespectsSystemMinimumLayoutMargins)
    XCTAssertEqual(stack.view.directionalLayoutMargins.leading, 10)
    XCTAssertEqual(stack.view.directionalLayoutMargins.trailing, 10)
  }

  @available(iOS 26, *)
  private func makeTabHierarchy() -> (UIWindow, RecordingTabBarController, UIViewController, UINavigationController, UIViewController) {
    let window = UIWindow(frame: frame)
    let tabBar = RecordingTabBarController()
    let tabWrapper = UIViewController()
    let root = UIViewController()
    let stack = UINavigationController(rootViewController: root)
    tabWrapper.addChild(stack)
    stack.view.frame = tabWrapper.view.bounds
    stack.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    tabWrapper.view.addSubview(stack.view)
    stack.didMove(toParent: tabWrapper)

    tabBar.viewControllers = [tabWrapper]
    tabBar.tabBarMinimizeBehavior = .onScrollDown
    window.rootViewController = tabBar
    window.isHidden = false
    window.layoutIfNeeded()
    return (window, tabBar, tabWrapper, stack, root)
  }

  private func makeScrollView(in page: UIViewController) -> UIScrollView {
    let scrollView = UIScrollView(frame: page.view.bounds)
    scrollView.contentInsetAdjustmentBehavior = .never
    scrollView.contentSize = CGSize(width: frame.width, height: frame.height * 2)
    page.view.addSubview(scrollView)
    return scrollView
  }
}

@available(iOS 26, *)
private final class RecordingTabBarController: UITabBarController {
  var behaviorWrites: [MinimizeBehavior] = []

  override var tabBarMinimizeBehavior: MinimizeBehavior {
    didSet { behaviorWrites.append(tabBarMinimizeBehavior) }
  }
}
