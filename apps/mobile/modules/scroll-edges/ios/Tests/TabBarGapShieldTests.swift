#if os(iOS)
import UIKit
import XCTest
@testable import SquirmyScrollEdges

@MainActor
final class TabBarGapShieldTests: XCTestCase {
  private let portrait = CGRect(x: 0, y: 0, width: 393, height: 852)
  private let landscape = CGRect(x: 0, y: 0, width: 852, height: 393)

  func testShieldAbsorbsGapBetweenAccessoryAndTabBarWithoutBlockingControls() throws {
    guard #available(iOS 26, *) else { throw XCTSkip("Floating tab bar accessory requires iOS 26.") }
    UITabBarController.shieldTabBarGaps()

    let (window, tab, accessory, songRow) = makeHierarchy(frame: portrait)
    defer { window.isHidden = true }

    let accFrame = accessory.convert(accessory.bounds, to: window)
    let barFrame = tab.tabBar.convert(tab.tabBar.bounds, to: window)
    XCTAssertGreaterThan(barFrame.minY, accFrame.maxY, "Expected a gap between bottomAccessory and tabBar")

    // Taps above the mini-player still reach the song row.
    let abovePoint = CGPoint(x: 196, y: accFrame.minY - 6)
    XCTAssertTrue(window.hitTest(abovePoint, with: nil) === songRow)

    // Taps on the mini-player still reach the accessory.
    let accessoryPoint = CGPoint(x: 196, y: accFrame.midY)
    XCTAssertTrue(window.hitTest(accessoryPoint, with: nil)?.isDescendant(of: accessory) == true)

    // Taps in the gap between the mini-player and tab bar are absorbed by the shield, not the song row.
    let gapY = (accFrame.maxY + barFrame.minY) / 2
    let gapHit = window.hitTest(CGPoint(x: 196, y: gapY), with: nil)
    XCTAssertTrue(gapHit is TabBarGapShieldView)
    XCTAssertFalse(gapHit === songRow)

    // Taps on the outer edges of the narrow portrait gap are absorbed too.
    XCTAssertTrue(window.hitTest(CGPoint(x: 8, y: gapY), with: nil) is TabBarGapShieldView)
    XCTAssertTrue(window.hitTest(CGPoint(x: portrait.width - 8, y: gapY), with: nil) is TabBarGapShieldView)

    // Taps on the tab bar still reach the tab bar.
    let tabBarHit = window.hitTest(CGPoint(x: 100, y: barFrame.minY + 30), with: nil)
    XCTAssertTrue(tabBarHit?.isDescendant(of: tab.tabBar) == true)

    // Taps in the home-indicator strip below the floating tab bar pill do not reach the song row.
    let belowBarHit = window.hitTest(CGPoint(x: 196, y: portrait.height - 6), with: nil)
    XCTAssertTrue(belowBarHit is TabBarGapShieldView)
    XCTAssertFalse(belowBarHit === songRow)
  }

  func testShieldReleasesTouchesWhenTabBarIsHidden() throws {
    guard #available(iOS 26, *) else { throw XCTSkip("Floating tab bar accessory requires iOS 26.") }
    UITabBarController.shieldTabBarGaps()

    let (window, tab, accessory, songRow) = makeHierarchy(frame: portrait)
    defer { window.isHidden = true }

    let accFrame = accessory.convert(accessory.bounds, to: window)
    let barFrame = tab.tabBar.convert(tab.tabBar.bounds, to: window)
    let gapPoint = CGPoint(x: 196, y: (accFrame.maxY + barFrame.minY) / 2)
    XCTAssertTrue(window.hitTest(gapPoint, with: nil) is TabBarGapShieldView)

    tab.bottomAccessory = nil
    tab.isTabBarHidden = true
    window.layoutIfNeeded()
    RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.05))
    window.layoutIfNeeded()

    XCTAssertTrue(window.hitTest(gapPoint, with: nil) === songRow)
  }

  func testShieldLeavesWideLandscapeSideMarginsInteractive() throws {
    guard #available(iOS 26, *) else { throw XCTSkip("Floating tab bar accessory requires iOS 26.") }
    UITabBarController.shieldTabBarGaps()

    let (window, tab, accessory, songRow) = makeHierarchy(frame: landscape)
    defer { window.isHidden = true }

    let accFrame = accessory.convert(accessory.bounds, to: window)
    let barFrame = tab.tabBar.convert(tab.tabBar.bounds, to: window)
    guard accFrame.minX > TabBarGapShieldView.maxEdgeMargin, barFrame.minY > accFrame.maxY else {
      throw XCTSkip("Device layout did not center floating bottom chrome with wide margins.")
    }

    let gapY = (accFrame.maxY + barFrame.minY) / 2
    // Center gap between the two pills is shielded.
    XCTAssertTrue(window.hitTest(CGPoint(x: accFrame.midX, y: gapY), with: nil) is TabBarGapShieldView)
    // Open content far to the left and right of the centered pills remains tappable.
    XCTAssertTrue(window.hitTest(CGPoint(x: 20, y: gapY), with: nil) === songRow)
    XCTAssertTrue(window.hitTest(CGPoint(x: landscape.width - 20, y: gapY), with: nil) === songRow)
  }

  func testShieldDoesNotBlockTopDockedTabBar() throws {
    guard #available(iOS 26, *) else { throw XCTSkip("Floating tab bar accessory requires iOS 26.") }
    UITabBarController.shieldTabBarGaps()

    let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 1024, height: 1366))
    let tab = UITabBarController()
    tab.viewControllers = [UIViewController()]
    window.rootViewController = tab
    window.isHidden = false
    defer { window.isHidden = true }
    window.layoutIfNeeded()

    // Simulate a top-docked iPad tab bar: the shield must stay inactive.
    tab.tabBar.frame = CGRect(x: 362, y: 24, width: 300, height: 44)
    XCTAssertNil(TabBarGapShieldView.shieldedRect(for: tab, in: tab.view))
  }

  func testShieldSkipsExcludedOverlayWindow() throws {
    guard #available(iOS 26, *) else { throw XCTSkip("Floating tab bar accessory requires iOS 26.") }
    UITabBarController.shieldTabBarGaps()

    let (window, tab, accessory, songRow) = makeHierarchy(frame: portrait, excluded: true)
    defer { window.isHidden = true }

    let accFrame = accessory.convert(accessory.bounds, to: window)
    let barFrame = tab.tabBar.convert(tab.tabBar.bounds, to: window)
    let gapPoint = CGPoint(x: 196, y: (accFrame.maxY + barFrame.minY) / 2)
    XCTAssertNil(TabBarGapShieldView.shieldedRect(for: tab, in: tab.view))
    XCTAssertFalse(window.hitTest(gapPoint, with: nil) is TabBarGapShieldView)
    XCTAssertTrue(window.hitTest(gapPoint, with: nil) === songRow)
  }

  func testShieldSurvivesTabSwitchWithoutRetainingController() throws {
    guard #available(iOS 26, *) else { throw XCTSkip("Floating tab bar accessory requires iOS 26.") }
    UITabBarController.shieldTabBarGaps()

    weak var releasedTab: UITabBarController?
    weak var releasedShield: TabBarGapShieldView?
    autoreleasepool {
      let (window, tab, accessory, songRow) = makeHierarchy(frame: portrait)
      releasedTab = tab

      tab.selectedIndex = 1
      window.layoutIfNeeded()
      tab.selectedIndex = 0
      window.layoutIfNeeded()

      let accFrame = accessory.convert(accessory.bounds, to: window)
      let barFrame = tab.tabBar.convert(tab.tabBar.bounds, to: window)
      let gapPoint = CGPoint(x: 196, y: (accFrame.maxY + barFrame.minY) / 2)
      let shield = window.hitTest(gapPoint, with: nil) as? TabBarGapShieldView
      XCTAssertNotNil(shield)
      releasedShield = shield
      XCTAssertTrue(window.hitTest(CGPoint(x: 196, y: accFrame.minY - 6), with: nil) === songRow)
      window.rootViewController = nil
      window.isHidden = true
    }
    RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.05))
    XCTAssertNil(releasedTab)
    XCTAssertNil(releasedShield)
  }

  @available(iOS 26, *)
  private func makeHierarchy(frame: CGRect, excluded: Bool = false) -> (UIWindow, UITabBarController, UIView, UIButton) {
    let window = UIWindow(frame: frame)
    window.squirmy_excludesScrollEdges = excluded
    let tab = UITabBarController()

    let vc1 = UIViewController()
    vc1.view.frame = frame
    let scroll = UIScrollView(frame: vc1.view.bounds)
    scroll.contentInsetAdjustmentBehavior = .never
    scroll.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    scroll.contentSize = CGSize(width: frame.width, height: frame.height * 2)
    let songRow = UIButton(frame: CGRect(x: 0, y: 0, width: frame.width, height: frame.height))
    songRow.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    scroll.addSubview(songRow)
    vc1.view.addSubview(scroll)

    let vc2 = UIViewController()
    let t1 = UITab(title: "Home", image: UIImage(systemName: "house"), identifier: "home") { _ in vc1 }
    let t2 = UITab(title: "Library", image: UIImage(systemName: "music.note.list"), identifier: "library") { _ in vc2 }
    let t3 = UISearchTab { _ in UIViewController() }
    tab.tabs = [t1, t2, t3]

    let accessory = UIView()
    tab.bottomAccessory = UITabAccessory(contentView: accessory)

    window.rootViewController = tab
    window.isHidden = false
    window.layoutIfNeeded()
    RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.1))
    window.layoutIfNeeded()
    return (window, tab, accessory, songRow)
  }
}
#endif
