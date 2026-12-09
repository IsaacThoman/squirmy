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

  func testOffsetWritesExpandTheTabBarOnlyWhenJumpingToTheTop() throws {
    guard #available(iOS 26, *) else { throw XCTSkip("Tab bar minimization requires iOS 26.") }
    UIScrollView.followPageScrollViews()

    let window = UIWindow(frame: frame)
    let tab = RecordingTabBarController()
    let page = UIViewController()
    tab.viewControllers = [page]
    tab.tabBarMinimizeBehavior = .onScrollDown
    window.rootViewController = tab
    window.isHidden = false
    defer { window.isHidden = true }
    window.layoutIfNeeded()

    let scrollView = UIScrollView(frame: page.view.bounds)
    scrollView.contentInsetAdjustmentBehavior = .never
    scrollView.contentSize = CGSize(width: frame.width, height: frame.height * 2)
    page.view.addSubview(scrollView)
    scrollView.layoutSubviews()
    XCTAssertTrue(page.contentScrollView(for: .bottom) === scrollView)
    tab.behaviorWrites.removeAll()

    scrollView.setContentOffset(.zero, animated: false)
    XCTAssertTrue(tab.behaviorWrites.isEmpty)

    scrollView.setContentOffset(CGPoint(x: 0, y: 100), animated: false)
    scrollView.setContentOffset(.zero, animated: false)
    XCTAssertEqual(tab.behaviorWrites, [.never, .onScrollDown])
  }

  func testTabNavigationStackPreservesVerticalMargins() {
    UINavigationController.clearSidebarEdges()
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
}

@available(iOS 26, *)
private final class RecordingTabBarController: UITabBarController {
  var behaviorWrites: [MinimizeBehavior] = []

  override var tabBarMinimizeBehavior: MinimizeBehavior {
    didSet { behaviorWrites.append(tabBarMinimizeBehavior) }
  }
}
