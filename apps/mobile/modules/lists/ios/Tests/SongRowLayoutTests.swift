import UIKit
import XCTest
@testable import SquirmyLists

final class SongRowLayoutTests: XCTestCase {
  private func song(_ title: String) throws -> SongContent {
    let data = try JSONSerialization.data(withJSONObject: [
      "title": title, "label": "Play \(title)", "number": "4", "explicit": true, "detail": "The Strokes",
      "mark": ["symbol": "arrow.down.circle.fill", "tone": "accent"],
    ])
    return try JSONDecoder().decode(SongContent.self, from: data)
  }

  /** The middle of the title's first line's capitals, in the row: where the badge and the mark are centred. */
  private func capMiddle(_ layout: SongRowLayout, _ category: UIContentSizeCategory, scale: CGFloat) -> CGFloat {
    let font = SongRowLayout.titleFont(category)
    return layout.title.minY + SongRowLayout.firstBaseline(font, scale) - font.capHeight / 2
  }

  func testBadgeAndMarkAreCentredOnTheTitlesCapitals() throws {
    let scale: CGFloat = 3
    let categories: [UIContentSizeCategory] = [.extraSmall, .medium, .large, .extraLarge, .extraExtraExtraLarge, .accessibilityMedium, .accessibilityExtraExtraExtraLarge]
    for category in categories {
      for title in ["Barely Legal", "A Title Long Enough to Take a Second Line Beside the Heart and the Menu"] {
        let layout = SongRowLayout(try song(title), width: 390, category: category, scale: scale)
        let middle = capMiddle(layout, category, scale: scale)
        let badge = try XCTUnwrap(layout.badge)
        let mark = try XCTUnwrap(layout.mark)
        // Within the pixel the frames are rounded to.
        XCTAssertEqual(badge.midY, middle, accuracy: 0.5 / scale + 0.01, "\(category.rawValue) \(title)")
        XCTAssertEqual(mark.midY, middle, accuracy: 0.5 / scale + 0.01, "\(category.rawValue) \(title)")
        XCTAssertGreaterThan(mark.minX, badge.maxX)
      }
    }
  }

  func testBadgeSitsAsHighAsTheCapitals() throws {
    // A smaller symbol on the title's baseline sat 1.5 pt low at the default size.
    let layout = SongRowLayout(try song("Barely Legal"), width: 390, category: .large, scale: 3)
    let font = SongRowLayout.titleFont(.large)
    let badge = try XCTUnwrap(layout.badge)
    let capTop = layout.title.minY + SongRowLayout.firstBaseline(font, 3) - font.capHeight
    XCTAssertEqual(badge.minY - capTop, capTop + font.capHeight - badge.maxY, accuracy: 0.5)
  }
}
