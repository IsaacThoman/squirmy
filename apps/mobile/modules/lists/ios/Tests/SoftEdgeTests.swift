import UIKit
import XCTest
@testable import SquirmyLists
@testable import SquirmyScrollEdges

@MainActor
final class SoftEdgeTests: XCTestCase {
  func testTopEdgeStaysSoftAfterScrollViewLayout() throws {
    guard #available(iOS 26, *) else { throw XCTSkip("Scroll edge styles require iOS 26.") }
    UIScrollView.hideSystemEdgeEffects()
    UIScrollView.followPageScrollViews()

    let frame = CGRect(x: 0, y: 0, width: 320, height: 480)
    let window = UIWindow(frame: frame)
    let list = ListCollectionView(frame: .zero, collectionViewLayout: UICollectionViewFlowLayout())
    window.addSubview(list)
    XCTAssertTrue(list.topEdgeEffect.isHidden)
    list.softEdge = true
    XCTAssertFalse(list.topEdgeEffect.isHidden)
    list.frame = frame
    list.layoutSubviews()
    XCTAssertTrue(list.squirmy_followedWindow === window)
    XCTAssertFalse(list.topEdgeEffect.isHidden)
    XCTAssertEqual(list.topEdgeEffect.style, .soft)
    XCTAssertTrue(list.bottomEdgeEffect.isHidden)
    XCTAssertTrue(list.leftEdgeEffect.isHidden)
    XCTAssertTrue(list.rightEdgeEffect.isHidden)

    list.softEdge = false
    list.layoutSubviews()
    XCTAssertTrue(list.topEdgeEffect.isHidden)
  }

  func testPinnedToggleOverlayIsReusedAndRemovedWithItsSection() throws {
    let list = ListView()
    list.frame = CGRect(x: 0, y: 0, width: 320, height: 240)
    list.headerMode = "soft"
    list.layoutIfNeeded()
    let collection = try XCTUnwrap(list.subviews.compactMap { $0 as? UICollectionView }.first)
    let overlay = try XCTUnwrap(list.subviews.compactMap { $0 as? EdgeOverlayView }.first)
    let snapshot = try JSONDecoder().decode(ListSnapshot.self, from: Data("""
      {"sections":[{"id":"controls","header":"modes","headerKind":"toggles","pin":{"limit":"none"}}],"bottomPadding":500}
      """.utf8))
    list.apply(snapshot: snapshot)

    collection.setContentOffset(CGPoint(x: 0, y: 100), animated: false)
    let header = try XCTUnwrap(overlay.subviews.compactMap { $0 as? TogglesView }.first)
    XCTAssertFalse(header.isHidden)

    collection.setContentOffset(.zero, animated: false)
    XCTAssertTrue(header.isHidden)
    XCTAssertTrue(header.superview === overlay)

    collection.setContentOffset(CGPoint(x: 0, y: 100), animated: false)
    XCTAssertFalse(header.isHidden)
    XCTAssertEqual(overlay.subviews, [header])

    var withoutHeader = snapshot
    withoutHeader.sections = []
    list.apply(snapshot: withoutHeader)
    XCTAssertNil(header.superview)
    XCTAssertTrue(overlay.subviews.isEmpty)
  }
}
