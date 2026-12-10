import UIKit
import XCTest
@testable import SquirmyNowPlaying

@MainActor
final class ColorFieldTests: XCTestCase {
  func testDriftStartsAndFinishesAtRestAndKeepsTheTrackFade() throws {
    let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 400, height: 700))
    window.isHidden = false
    defer { window.isHidden = true }
    let field = ColorFieldView(appContext: nil)
    field.frame = window.bounds
    window.addSubview(field)
    field.moving = false
    field.spots = [.red, .green, .blue, .purple]
    field.apply()
    field.layoutIfNeeded()
    CATransaction.flush()

    field.spots.reverse()
    field.moving = true
    field.apply()
    CATransaction.flush()
    let spots = (field.layer.sublayers ?? []).compactMap { $0 as? CAGradientLayer }
    XCTAssertEqual(spots.count, 4)
    for spot in spots {
      let drift = try XCTUnwrap(spot.animation(forKey: "drift") as? CAKeyframeAnimation)
      let path = try XCTUnwrap(drift.path)
      var start: CGPoint?
      path.applyWithBlock { element in
        if element.pointee.type == .moveToPoint { start = element.pointee.points[0] }
      }
      let first = try XCTUnwrap(start)
      for point in [first, path.currentPoint] {
        XCTAssertEqual(point.x, spot.position.x, accuracy: 0.001)
        XCTAssertEqual(point.y, spot.position.y, accuracy: 0.001)
      }
      XCTAssertNotNil(spot.animation(forKey: "colors"))
    }

    field.bounds.size.width += 25
    field.layoutIfNeeded()
    field.moving = false
    field.apply()
    for spot in spots {
      XCTAssertNil(spot.animation(forKey: "drift"))
      XCTAssertNil(spot.animation(forKey: "breath"))
      XCTAssertNotNil(spot.animation(forKey: "colors"))
    }
  }
}
