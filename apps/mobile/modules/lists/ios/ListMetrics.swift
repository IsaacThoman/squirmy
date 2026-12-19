#if os(iOS)
import UIKit

/**
 * Fonts and measurements shared by the cells and the layout, which works out every row's height
 * from the same numbers rather than asking each cell to size itself (Auto Layout's self-sizing
 * was most of what a SwiftUI list did as rows scrolled into view).
 */
enum ListMetrics {
  /** React Native's font scale for a text size (`RCTFontSizeMultiplier`), for text styled in points as React Native styles it. */
  static func fontScale(_ category: UIContentSizeCategory) -> CGFloat {
    switch category {
    case .extraSmall: return 0.823
    case .small: return 0.882
    case .medium: return 0.941
    case .large: return 1
    case .extraLarge: return 1.118
    case .extraExtraLarge: return 1.235
    case .extraExtraExtraLarge: return 1.353
    case .accessibilityMedium: return 1.786
    case .accessibilityLarge: return 2.143
    case .accessibilityExtraLarge: return 2.643
    case .accessibilityExtraExtraLarge: return 3.143
    case .accessibilityExtraExtraExtraLarge: return 3.571
    default: return 1
    }
  }

  private static let categories: [UIContentSizeCategory] = [
    .extraSmall, .small, .medium, .large, .extraLarge, .extraExtraLarge, .extraExtraExtraLarge,
    .accessibilityMedium, .accessibilityLarge, .accessibilityExtraLarge, .accessibilityExtraExtraLarge, .accessibilityExtraExtraExtraLarge,
  ]

  /**
   * `category` `steps` sizes larger, no larger than the largest standard size unless it already was
   * (smaller for negative `steps`, no smaller than the smallest).
   */
  static func stepped(_ category: UIContentSizeCategory, by steps: Int) -> UIContentSizeCategory {
    guard steps != 0, let at = categories.firstIndex(of: category) else { return category }
    let ceiling = category.isAccessibilityCategory ? categories.count - 1 : categories.firstIndex(of: .extraExtraExtraLarge)!
    return categories[max(0, min(max(at, ceiling), at + steps))]
  }

  private struct FontKey: Hashable {
    let style: String
    let category: String
    let weight: CGFloat
  }

  private static var fontCache: [FontKey: UIFont] = [:]

  /** A text style's font, as SwiftUI's `.font(.system(style))`, no larger than `limit`. */
  static func font(_ style: UIFont.TextStyle, _ category: UIContentSizeCategory, limit: UIContentSizeCategory? = nil, weight: UIFont.Weight? = nil) -> UIFont {
    var size = category
    if let limit, size > limit { size = limit }
    let key = FontKey(style: style.rawValue, category: size.rawValue, weight: weight?.rawValue ?? -100)
    if let cached = fontCache[key] { return cached }
    let base = UIFont.preferredFont(forTextStyle: style, compatibleWith: UITraitCollection(preferredContentSizeCategory: size))
    let result = weight.map { UIFont.systemFont(ofSize: base.pointSize, weight: $0) } ?? base
    fontCache[key] = result
    return result
  }

  /**
   * A font sized in points as React Native sizes text: scaled with the text size, up to `maxScale`,
   * and not rounded (`RCTFontWithFontProperties` takes the scaled size as it is: 15 pt at xLarge is 16.77 pt).
   */
  static func pointFont(_ size: CGFloat, _ category: UIContentSizeCategory, maxScale: CGFloat, weight: UIFont.Weight = .regular) -> UIFont {
    UIFont.systemFont(ofSize: size * min(fontScale(category), maxScale), weight: weight)
  }

  /** `value` rounded up onto the display's pixels, as React Native sizes a line of text (`roundToPixel<&ceil>`). */
  static func ceilToPixel(_ value: CGFloat, scale: CGFloat) -> CGFloat {
    let scale = max(1, scale)
    return ceil(value * scale) / scale
  }

  /** `value` rounded to the nearest pixel, halves up, as Yoga places a view (`YGRoundValueToPixelGrid`). */
  static func roundToPixel(_ value: CGFloat, scale: CGFloat) -> CGFloat {
    let scale = max(1, scale)
    return (value * scale).rounded(.toNearestOrAwayFromZero) / scale
  }

  static func lineHeight(_ font: UIFont) -> CGFloat {
    ceil(font.lineHeight)
  }

  /** The height of `text` in `font` within `width`, on up to `lines` lines (0: as many as it takes). */
  static func textHeight(_ text: String, font: UIFont, width: CGFloat, lines: Int) -> CGFloat {
    guard !text.isEmpty, width > 0 else { return 0 }
    let bounds = (text as NSString).boundingRect(
      with: CGSize(width: width, height: .greatestFiniteMagnitude),
      options: [.usesLineFragmentOrigin, .usesFontLeading], attributes: [.font: font], context: nil)
    let height = ceil(bounds.height)
    return lines > 0 ? min(height, lineHeight(font) * CGFloat(lines)) : height
  }

  // MARK: Queue rows (the SwiftUI row they replace: `QueueRowView`)

  static let rowCover: CGFloat = 48
  /** The heart's column, as wide as a song row's (`SongRowLayout.heartWidth`). */
  static let rowHeartWidth = SongRowLayout.heartWidth
  /** The cover, then 12 pt, then the text, then at least 4 pt before the heart. */
  static let rowTextLead: CGFloat = rowCover + 12
  static let rowTextTrail: CGFloat = 4

  /** The least height of a row: 56 pt, as dense as Apple Music's, or the system's row height as text grows. */
  static func rowFloor(_ category: UIContentSizeCategory) -> CGFloat {
    max(56, ceil(44 * fontScale(category)))
  }

  /** Titles and details wrap at accessibility text sizes, where one line holds a few letters. */
  static func rowWraps(_ category: UIContentSizeCategory) -> Bool {
    category.isAccessibilityCategory
  }

  static func rowHeight(_ content: ItemContent, width: CGFloat, category: UIContentSizeCategory) -> CGFloat {
    let title = font(.body, category)
    let detail = font(.subheadline, category)
    let wraps = rowWraps(category)
    let textWidth = width - rowTextLead - rowTextTrail - rowHeartWidth
    let titleHeight = wraps ? textHeight(content.title ?? "", font: title, width: textWidth, lines: 0) : lineHeight(title)
    var text = max(titleHeight, lineHeight(title))
    if let line = content.detail, !line.isEmpty {
      text += 2 + (wraps ? textHeight(line, font: detail, width: textWidth, lines: 0) : lineHeight(detail))
    }
    // The song's button is at least 44 pt tall, padded 4 pt above and below.
    return max(rowFloor(category), max(44, rowCover, text) + 8)
  }

  // MARK: The song playing (as Now Playing's compact header sets it, so the hand-over between them changes nothing: Headline over Subheadline)

  static let nowArtwork: CGFloat = 54
  static let nowTop: CGFloat = 7
  static let nowBottom: CGFloat = 9
  static let nowInset: CGFloat = 24

  static func nowTitleFont(_ category: UIContentSizeCategory) -> UIFont {
    pointFont(17, category, maxScale: 1.3, weight: .semibold)
  }

  static func nowDetailFont(_ category: UIContentSizeCategory, status: Bool) -> UIFont {
    pointFont(15, category, maxScale: 1.6, weight: status ? .semibold : .regular)
  }

  /** Between the title and the artist, as `compactTrackArtist`'s `marginTop`. */
  static let nowTextGap: CGFloat = 1

  /**
   * Where the title and artist sit in the row, from its top: each line as tall as React Native
   * measures it (the font's line height, up to a whole pixel), the pair centred on the artwork
   * as Yoga centres them (on whole pixels). Set any other way, the artist moved a pixel or more
   * when the player handed the song over to the queue.
   */
  struct NowText: Equatable {
    var titleY: CGFloat
    var titleHeight: CGFloat
    var detailY: CGFloat
    var detailHeight: CGFloat
    /** The row's height between `nowTop` and `nowBottom`. */
    var rowHeight: CGFloat
  }

  static func nowText(category: UIContentSizeCategory, status: Bool, scale: CGFloat) -> NowText {
    let title = ceilToPixel(nowTitleFont(category).lineHeight, scale: scale)
    let detail = ceilToPixel(nowDetailFont(category, status: status).lineHeight, scale: scale)
    let text = title + nowTextGap + detail
    // The heart and ⋯ are 44 pt; the artwork is taller.
    let row = max(nowArtwork, 44, text)
    let titleY = nowTop + roundToPixel((row - text) / 2, scale: scale)
    return NowText(titleY: titleY, titleHeight: title, detailY: titleY + title + nowTextGap, detailHeight: detail, rowHeight: row)
  }

  static func nowHeight(_ content: ItemContent, category: UIContentSizeCategory, scale: CGFloat) -> CGFloat {
    nowTop + nowText(category: category, status: content.status != nil, scale: scale).rowHeight + nowBottom
  }

  // MARK: Headings

  /** Headings and their quieter lines stop growing here, so they stay a line or two beside the lists. */
  static let headingLimit = UIContentSizeCategory.extraExtraExtraLarge
  static let togglesHeight: CGFloat = 52

  static func headingHeight(_ content: ItemContent, width: CGFloat, category: UIContentSizeCategory) -> CGFloat {
    if content.kind == "toggles" { return togglesHeight }
    let title = font(.headline, category, limit: headingLimit)
    let detail = font(.footnote, category, limit: headingLimit)
    let action = content.action.map { actionWidth($0, category: category) } ?? 0
    guard let line = content.detail, !line.isEmpty else {
      return max(44, lineHeight(title))
    }
    let textWidth = width - action
    let text = lineHeight(title) + 1 + textHeight(line, font: detail, width: textWidth, lines: 2)
    return max(62, text + 18)
  }

  static func actionFont(_ category: UIContentSizeCategory) -> UIFont {
    font(.body, category, limit: headingLimit)
  }

  static func actionWidth(_ action: HeaderActionSpec, category: UIContentSizeCategory) -> CGFloat {
    let width = ceil((action.label as NSString).size(withAttributes: [.font: actionFont(category)]).width)
    return max(44, width)
  }
}
#endif
