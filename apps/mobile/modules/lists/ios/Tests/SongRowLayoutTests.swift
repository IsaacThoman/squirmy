import UIKit
import XCTest
@testable import SquirmyLists

final class SongRowLayoutTests: XCTestCase {
  private func song(_ title: String, canContinue: Bool = false, hasHeart: Bool = true) throws -> SongContent {
    var fields: [String: Any] = [
      "title": title, "label": "Play \(title)", "explicit": true, "detail": "The Strokes",
      "mark": ["symbol": "arrow.down.circle.fill", "tone": "accent"],
    ]
    if hasHeart {
      fields["heart"] = ["icon": "heart", "label": "Save", "selected": false]
    }
    if canContinue {
      fields["cover"] = ["uri": ""]
      fields["continueLabel"] = "Continue from here"
    } else {
      fields["number"] = "4"
    }
    let data = try JSONSerialization.data(withJSONObject: fields)
    return try JSONDecoder().decode(SongContent.self, from: data)
  }

  /** The middle of the capitals on the title's first line, or on its `line`th (from 0), in the row. */
  private func capMiddle(_ layout: SongRowLayout, _ category: UIContentSizeCategory, scale: CGFloat, line: Int = 0) -> CGFloat {
    let font = SongRowLayout.titleFont(category)
    return layout.title.minY + SongRowLayout.firstBaseline(font, scale) - font.capHeight / 2 + CGFloat(line) * font.lineHeight
  }

  /** How many lines the title takes. */
  private func lines(_ layout: SongRowLayout, _ category: UIContentSizeCategory, scale: CGFloat) -> Int {
    Int((layout.title.height / SongRowLayout.line(SongRowLayout.titleFont(category), scale)).rounded())
  }

  func testWrappedSongClearsThreeSquareButtons() throws {
    let content = try song("A long title that wraps before the controls even on a wider phone", canContinue: true)
    for width: CGFloat in [290, 372] {
      for category: UIContentSizeCategory in [.large, .extraExtraExtraLarge, .accessibilityMedium] {
        let layout = SongRowLayout(content, width: width, category: category, scale: 3)
        let resume = try XCTUnwrap(layout.continueButton)
        let heart = try XCTUnwrap(layout.heart)
        let menu = try XCTUnwrap(layout.menu)
        XCTAssertGreaterThan(lines(layout, category, scale: 3), 1)
        for frame in [resume, heart, menu] {
          XCTAssertEqual(frame.size, CGSize(width: 44, height: 44))
        }
        if category.isAccessibilityCategory {
          XCTAssertEqual(layout.song.maxY, resume.minY)
        } else {
          XCTAssertEqual(layout.song.maxX, resume.minX)
        }
        XCTAssertEqual(resume.maxX, heart.minX)
        XCTAssertEqual(heart.maxX, menu.minX)
        XCTAssertEqual(menu.maxX, width)
        XCTAssertLessThanOrEqual(try XCTUnwrap(layout.mark).maxX, layout.song.maxX - SongRowLayout.spacer + 0.01)
      }
    }
  }

  func testBadgeAndMarkAreCentredOnTheTitlesCapitals() throws {
    let scale: CGFloat = 3
    let categories: [UIContentSizeCategory] = [.extraSmall, .medium, .large, .extraLarge, .extraExtraExtraLarge, .accessibilityMedium, .accessibilityExtraExtraExtraLarge]
    for category in categories {
      for title in ["Barely Legal", "A Title Long Enough to Take a Second Line Beside the Heart and the Menu"] {
        let layout = SongRowLayout(try song(title), width: 390, category: category, scale: scale)
        // A wrapped title's marks follow its last line.
        let middle = capMiddle(layout, category, scale: scale, line: lines(layout, category, scale: scale) - 1)
        let badge = try XCTUnwrap(layout.badge)
        let mark = try XCTUnwrap(layout.mark)
        // Within the pixel the frames are rounded to.
        XCTAssertEqual(badge.midY, middle, accuracy: 0.5 / scale + 0.01, "\(category.rawValue) \(title)")
        XCTAssertEqual(mark.midY, middle, accuracy: 0.5 / scale + 0.01, "\(category.rawValue) \(title)")
        XCTAssertGreaterThan(mark.minX, badge.maxX)
      }
    }
  }

  func testBadgeFollowsTheEndOfAWrappedTitlesLastLine() throws {
    // Two lines whose last is short: the marks follow its words, not the line's far end.
    let scale: CGFloat = 3
    let layout = SongRowLayout(try song("Streetlights Streetlights Glass"), width: 390, category: .large, scale: scale)
    XCTAssertEqual(lines(layout, .large, scale: scale), 2)
    let badge = try XCTUnwrap(layout.badge)
    let mark = try XCTUnwrap(layout.mark)
    let font = SongRowLayout.titleFont(.large)
    let last = SongRowLayout.lastLine("Streetlights Streetlights Glass", font: font, width: layout.title.width, lines: 2, scale: scale)
    XCTAssertEqual(last.index, 1)
    XCTAssertEqual(badge.minX, layout.title.minX + last.end + SongRowLayout.badgeGap, accuracy: 0.01)
    // The last line is far shorter than the room for it.
    XCTAssertLessThan(badge.minX, layout.title.minX + layout.title.width * 0.75)
    XCTAssertGreaterThan(last.end, SongRowLayout.textWidth("Glass", font: font, scale: scale) - 0.01)
    // On the last line's capitals, a line below the first's.
    XCTAssertEqual(badge.midY, capMiddle(layout, .large, scale: scale, line: 1), accuracy: 0.5 / scale + 0.01)
    XCTAssertEqual(mark.minX, badge.maxX + SongRowLayout.badgeGap, accuracy: 0.01)
    XCTAssertLessThanOrEqual(mark.maxX, layout.title.maxX + SongRowLayout.badgeGap * 2 + badge.width + mark.width)
  }

  func testBadgeOfAOneLineTitleFollowsIt() throws {
    let scale: CGFloat = 3
    let layout = SongRowLayout(try song("Barely Legal"), width: 390, category: .large, scale: scale)
    let badge = try XCTUnwrap(layout.badge)
    XCTAssertEqual(badge.minX, layout.title.maxX + SongRowLayout.badgeGap, accuracy: 0.01)
    XCTAssertEqual(layout.title.width, SongRowLayout.textWidth("Barely Legal", font: SongRowLayout.titleFont(.large), scale: scale), accuracy: 0.01)
  }

  func testBadgeSitsAsHighAsTheCapitals() throws {
    // A smaller symbol on the title's baseline sat 1.5 pt low at the default size.
    let layout = SongRowLayout(try song("Barely Legal"), width: 390, category: .large, scale: 3)
    let font = SongRowLayout.titleFont(.large)
    let badge = try XCTUnwrap(layout.badge)
    let capTop = layout.title.minY + SongRowLayout.firstBaseline(font, 3) - font.capHeight
    XCTAssertEqual(badge.minY - capTop, capTop + font.capHeight - badge.maxY, accuracy: 0.5)
  }

  func testHiddenHeartAndMenuReclaimWidthAndSkipAccessibilityStacking() throws {
    let width: CGFloat = 360
    // No heart, menu + continue shown: continue sits flush against menu, song spans to continue.
    let noHeartContinue = try song("Barely Legal", canContinue: true, hasHeart: false)
    let layoutA = SongRowLayout(noHeartContinue, width: width, category: .large, scale: 3)
    XCTAssertNil(layoutA.heart)
    let menuA = try XCTUnwrap(layoutA.menu)
    let continueA = try XCTUnwrap(layoutA.continueButton)
    XCTAssertEqual(menuA.maxX, width)
    XCTAssertEqual(continueA.maxX, menuA.minX)
    XCTAssertEqual(layoutA.song.maxX, continueA.minX)

    // No heart, menu only: song reclaims the 44 pt heart column.
    let noHeart = try song("Barely Legal", canContinue: false, hasHeart: false)
    let layoutB = SongRowLayout(noHeart, width: width, category: .large, scale: 3)
    XCTAssertNil(layoutB.heart)
    XCTAssertNil(layoutB.continueButton)
    let menuB = try XCTUnwrap(layoutB.menu)
    XCTAssertEqual(menuB.maxX, width)
    XCTAssertEqual(layoutB.song.maxX, menuB.minX)

    // Neither heart nor menu: song spans the full width, and Accessibility Dynamic Type does not stack an empty button row.
    let layoutC = SongRowLayout(noHeart, width: width, category: .large, scale: 3, showMenu: false)
    XCTAssertNil(layoutC.heart)
    XCTAssertNil(layoutC.menu)
    XCTAssertNil(layoutC.continueButton)
    XCTAssertEqual(layoutC.song.maxX, width)

    let largeWithMenu = SongRowLayout(noHeart, width: width, category: .accessibilityMedium, scale: 3, showMenu: true)
    let largeNoButtons = SongRowLayout(noHeart, width: width, category: .accessibilityMedium, scale: 3, showMenu: false)
    let largeEditing = SongRowLayout(noHeart, width: width, category: .accessibilityMedium, scale: 3, editing: true)
    XCTAssertNil(largeNoButtons.menu)
    XCTAssertEqual(largeNoButtons.height, largeEditing.height, accuracy: 0.01)
    XCTAssertEqual(largeWithMenu.height - largeNoButtons.height, SongRowLayout.buttonHeight - SongRowLayout.largePadding, accuracy: 0.01)
    XCTAssertEqual(largeNoButtons.song.height, largeNoButtons.height, accuracy: 0.01)

    // Nil content reserves no buttons even when showMenu defaults to true.
    let empty = SongRowLayout(nil, width: width, category: .accessibilityMedium, scale: 3)
    XCTAssertNil(empty.menu)
    XCTAssertNil(empty.heart)
    XCTAssertEqual(empty.song.maxX, width)
  }
}
