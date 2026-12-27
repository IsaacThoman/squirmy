#if os(iOS)
import UIKit

/**
 * Fonts and measurements of the browse screens' rows, as the SwiftUI and React Native views
 * they replace drew them (`library/BrowseControls.ios.tsx`, `SectionTitle` in `library/shared.tsx`).
 * The layout works out every row's height from these, as for the queue's rows.
 */
enum BrowseMetrics {
  /** Between the tiles of a row, and between a rail's. */
  static let tileGap: CGFloat = 12
  /** Between two rows of a grid. */
  static let gridRowGap: CGFloat = 19
  /** Between a tile's cover and its titles, and between its title and subtitle. */
  static let tileSpacing: CGFloat = 6
  static let titleSpacing: CGFloat = 2
  /** A pinned collection's pin, before its subtitle. */
  static let pinSize: CGFloat = 10
  static let pinGap: CGFloat = 4

  /**
   * From the largest of the standard text sizes (XXXL) on, tiles and rows give their titles more
   * lines: a title wraps before it is cut, as Dynamic Type asks.
   */
  static func large(_ category: UIContentSizeCategory) -> Bool {
    category >= .extraExtraExtraLarge
  }

  static func titleFont(_ category: UIContentSizeCategory) -> UIFont {
    ListMetrics.font(.subheadline, category, weight: .semibold)
  }

  static func subtitleFont(_ category: UIContentSizeCategory) -> UIFont {
    ListMetrics.font(.footnote, category)
  }

  /** A height as SwiftUI lays it out: on whole pixels. */
  static func pixels(_ value: CGFloat) -> CGFloat {
    let scale = UIScreen.main.scale
    return ceil(value * scale - 0.01) / scale
  }

  private static let leadingSizes: [UIContentSizeCategory] = [
    .extraSmall, .small, .medium, .large, .extraLarge, .extraExtraLarge, .extraExtraExtraLarge,
    .accessibilityMedium, .accessibilityLarge, .accessibilityExtraLarge, .accessibilityExtraExtraLarge, .accessibilityExtraExtraExtraLarge,
  ]
  private static let footnoteLeading: [CGFloat] = [16, 16, 16, 18, 20, 22, 24, 29, 33, 40, 45, 52]
  private static let subheadlineLeading: [CGFloat] = [16, 18, 19, 20, 22, 24, 28, 31, 37, 43, 50, 58]

  /**
   * How far apart SwiftUI sets the lines of wrapped text in a text style: the style's leading (its
   * line height in the Dynamic Type table), which is more than the font's own line height. One
   * line is the font's height; each further line adds the leading.
   */
  static func leading(_ style: UIFont.TextStyle, _ category: UIContentSizeCategory) -> CGFloat {
    let table = style == .footnote ? footnoteLeading : subheadlineLeading
    return table[leadingSizes.firstIndex(of: category) ?? 3]
  }

  /** The room between two lines of `style` set in `font`, past the font's own line height. */
  static func lineSpacing(_ style: UIFont.TextStyle, _ category: UIContentSizeCategory, font: UIFont) -> CGFloat {
    max(0, leading(style, category) - font.lineHeight)
  }

  /** `text` in `font`, its lines set apart as SwiftUI sets them (`lineSpacing`), for a label of several lines. */
  static func lines(_ text: String, font: UIFont, spacing: CGFloat, color: UIColor) -> NSAttributedString {
    let paragraph = NSMutableParagraphStyle()
    paragraph.lineSpacing = spacing
    // The system's own line breaking, which a label's text takes without a paragraph style: it
    // keeps a last word from standing alone on its line ("Dream / road storm").
    paragraph.lineBreakStrategy = .standard
    return NSAttributedString(string: text, attributes: [.font: font, .foregroundColor: color, .paragraphStyle: paragraph])
  }

  /** Fast single-line upper-bound guard: avoids CoreText measurement when text is guaranteed to fit on one line. */
  private static func fitsSingleLine(_ text: String, font: UIFont, width: CGFloat, extraWidth: CGFloat = 0) -> Bool {
    guard !text.contains("\n") else { return false }
    // ASCII glyphs stay within 0.65× pointSize; non-ASCII (e.g. CJK/emoji) can reach ~1.1× pointSize.
    let charBound: CGFloat = text.utf8.count == text.utf16.count ? 0.65 : 1.1
    return CGFloat(text.utf16.count) * font.pointSize * charBound + extraWidth < width
  }

  /** The height of up to `lines` lines of `text` in `width`, as SwiftUI's `Text` with `lineLimit(lines)`. */
  static func textHeight(_ text: String, font: UIFont, width: CGFloat, lines: Int, spacing: CGFloat = 0) -> CGFloat {
    // A single-line cap always resolves to one line height; skip NSAttributedString and CoreText measurement.
    guard lines > 1, !text.isEmpty, width > 0 else { return pixels(font.lineHeight) }
    if fitsSingleLine(text, font: font, width: width) { return pixels(font.lineHeight) }
    return textHeight(NSAttributedString(string: text, attributes: [.font: font]), font: font, width: width, lines: lines, spacing: spacing)
  }

  static func textHeight(_ text: NSAttributedString, font: UIFont, width: CGFloat, lines: Int, spacing: CGFloat = 0) -> CGFloat {
    let line = font.lineHeight
    guard lines > 1, text.length > 0, width > 0 else { return pixels(line) }
    let bounds = text.boundingRect(with: CGSize(width: width, height: .greatestFiniteMagnitude), options: [.usesLineFragmentOrigin, .usesFontLeading], context: nil)
    let count = max(1, min(lines, Int((bounds.height / line).rounded())))
    return pixels(line * CGFloat(count) + spacing * CGFloat(count - 1))
  }

  /** `mark`: the title ends in a download's mark (`MarkBitmaps.appending`), which it wraps with. */
  static func titleHeight(_ text: String, mark: Bool = false, width: CGFloat, lines: Int, category: UIContentSizeCategory) -> CGFloat {
    let font = titleFont(category)
    guard lines > 1, !text.isEmpty, width > 0 else { return pixels(font.lineHeight) }
    let markRoom: CGFloat = mark ? font.pointSize * 1.6 : 0
    if fitsSingleLine(text, font: font, width: width, extraWidth: markRoom) { return pixels(font.lineHeight) }
    return textHeight(MarkBitmaps.measuring(text, mark: mark, font: font), font: font, width: width, lines: lines,
                      spacing: lineSpacing(.subheadline, category, font: font))
  }

  static func subtitleHeight(_ text: String, width: CGFloat, lines: Int, category: UIContentSizeCategory) -> CGFloat {
    let font = subtitleFont(category)
    return textHeight(text, font: font, width: width, lines: lines, spacing: lineSpacing(.footnote, category, font: font))
  }

  /** The pin's width with the gap after it, before a pinned collection's subtitle. */
  static func pinWidth(_ pinned: Bool?) -> CGFloat {
    pinned == true ? pinSize + pinGap : 0
  }

  // MARK: Tiles (`TileButton`)

  /**
   * One line of title and one of subtitle, as Apple Music's grids and rails, so the titles of a row
   * keep one baseline; one more of each from XXXL on (`tileLines.ts`'s `iosTileLines`).
   */
  static func titleLines(_ category: UIContentSizeCategory) -> Int { large(category) ? 2 : 1 }
  static func subtitleLines(_ category: UIContentSizeCategory) -> Int { large(category) ? 2 : 1 }
  /** A small tile's (`compact`): one line of title, two at the accessibility sizes, and no subtitle. */
  static func compactTitleLines(_ category: UIContentSizeCategory) -> Int { large(category) ? 2 : 1 }

  /** A tile's titles under its cover. */
  static func tileTextHeight(_ tile: TileSpec, width: CGFloat, compact: Bool = false, category: UIContentSizeCategory) -> CGFloat {
    if compact { return titleHeight(tile.title, mark: tile.mark != nil, width: width, lines: compactTitleLines(category), category: category) }
    let title = titleHeight(tile.title, mark: tile.mark != nil, width: width, lines: titleLines(category), category: category)
    let subtitle = subtitleHeight(tile.subtitle, width: width - pinWidth(tile.pinned), lines: subtitleLines(category), category: category)
    return title + titleSpacing + subtitle
  }

  static func tileHeight(_ tile: TileSpec, size: CGFloat, compact: Bool = false, category: UIContentSizeCategory) -> CGFloat {
    size + tileSpacing + tileTextHeight(tile, width: size, compact: compact, category: category)
  }

  /** Jump Back In puts the gap before each subsequent row so only the next section spaces its heading. */
  static func gridInsets(_ content: BrowseContent) -> (top: CGFloat, bottom: CGFloat) {
    if content.compact == true { return (content.top.map { CGFloat($0) } ?? gridRowGap, 0) }
    return (CGFloat(content.top ?? 0), gridRowGap)
  }

  static func gridRowHeight(_ content: BrowseContent, category: UIContentSizeCategory) -> CGFloat {
    let size = CGFloat(content.size ?? 0)
    let compact = content.compact == true
    let tallest = (content.tiles ?? []).map { tileHeight($0, size: size, compact: compact, category: category) }.max() ?? size
    let insets = gridInsets(content)
    return insets.top + tallest + insets.bottom
  }

  /**
   * A rail: the tallest of the tiles within two screen widths of its start, which are the ones the
   * React Native rail had drawn at rest and took its height from. A taller tile further along
   * draws past the rail's bottom rather than move the page under it as it scrolls into view.
   */
  static func railHeight(_ content: BrowseContent, width: CGFloat, category: UIContentSizeCategory) -> CGFloat {
    let size = CGFloat(content.size ?? 0)
    let tiles = content.tiles ?? []
    let reach = max(1, Int(ceil((width * 2 - RailCell.gutter) / (size + tileGap))))
    return tiles.prefix(reach).map { tileHeight($0, size: size, category: category) }.max() ?? size
  }


  // MARK: Rows (`RowButton`)

  /** Above and below a row's cover. */
  static let rowPadding: CGFloat = 7
  /** Between the cover, the titles, the room after them and the chevron. */
  static let rowSpacing: CGFloat = 12
  static let rowTitleSpacing: CGFloat = 3
  static let rowMenuWidth: CGFloat = 44
  static let chevronSize: CGFloat = 12

  static var hairline: CGFloat { 1 / UIScreen.main.scale }

  private static let cachedChevronWidth: CGFloat =
    UIImage(systemName: "chevron.right", withConfiguration: UIImage.SymbolConfiguration(pointSize: chevronSize))?.size.width ?? 7

  static func chevronWidth() -> CGFloat {
    cachedChevronWidth
  }

  /** How wide a row's titles may be. */
  static func rowTextWidth(_ row: TileSpec, size: CGFloat, width: CGFloat) -> CGFloat {
    // Cover, 12, titles, 12, the room after them (at least 4), then 12 and the chevron, or the ⋯.
    let trailing = row.menu == true ? rowMenuWidth : rowSpacing + chevronWidth()
    return max(0, width - size - rowSpacing - rowSpacing - 4 - trailing)
  }

  /** A row's lines: two of title and one of subtitle, one more of each from XXXL on. */
  static func rowTitleLines(_ category: UIContentSizeCategory) -> Int { large(category) ? 3 : 2 }
  static func rowSubtitleLines(_ category: UIContentSizeCategory) -> Int { large(category) ? 2 : 1 }

  /** Search uses song-sized covers (`resultCover`) and mixes these rows with songs in one list. */
  static func rowText(_ row: TileSpec, size: CGFloat, width: CGFloat, category: UIContentSizeCategory)
    -> (title: CGFloat, spacing: CGFloat, subtitle: CGFloat) {
    let hasSubtitle = !row.subtitle.isEmpty || row.pinned == true
    let subtitleWidth = width - pinWidth(row.pinned)
    if size == SongRowLayout.cover {
      let font = SongRowLayout.titleFont(category)
      let markRoom: CGFloat = row.mark != nil ? font.pointSize * 1.6 : 0
      let lines = rowTitleLines(category)
      let title: CGFloat
      if lines <= 1 || row.title.isEmpty || width <= 0 || fitsSingleLine(row.title, font: font, width: width, extraWidth: markRoom) {
        title = pixels(font.lineHeight)
      } else {
        title = textHeight(MarkBitmaps.measuring(row.title, mark: row.mark != nil, font: font),
                           font: font, width: width, lines: lines)
      }
      let subtitle = hasSubtitle ? textHeight(row.subtitle, font: SongRowLayout.detailFont(category),
                                               width: subtitleWidth, lines: rowSubtitleLines(category)) : 0
      return (title, hasSubtitle ? SongRowLayout.lineGap : 0, subtitle)
    }
    let title = titleHeight(row.title, mark: row.mark != nil, width: width, lines: rowTitleLines(category), category: category)
    let subtitle = hasSubtitle ? subtitleHeight(row.subtitle, width: subtitleWidth, lines: rowSubtitleLines(category), category: category) : 0
    return (title, hasSubtitle ? rowTitleSpacing : 0, subtitle)
  }

  static func rowHeight(_ row: TileSpec, size: CGFloat, width: CGFloat, category: UIContentSizeCategory) -> CGFloat {
    let textWidth = rowTextWidth(row, size: size, width: width)
    let text = rowText(row, size: size, width: textWidth, category: category)
    let height = max(size, text.title + text.spacing + text.subtitle) + rowPadding * 2
    // The song list draws its separator over the last point of the row, inside its padding.
    return pixels(max(height, row.menu == true ? 44 : 0)) + (size == SongRowLayout.cover ? 0 : hairline)
  }

  /** Fast O(1) single-line collection row height estimate used for compositional layout sizing and unpopulated windowed rows. */
  static func defaultCollectionRowHeight(size: CGFloat, category: UIContentSizeCategory) -> CGFloat {
    let songSized = size == SongRowLayout.cover
    let title = pixels((songSized ? SongRowLayout.titleFont(category) : titleFont(category)).lineHeight)
    let subtitle = pixels((songSized ? SongRowLayout.detailFont(category) : subtitleFont(category)).lineHeight)
    let spacing = songSized ? SongRowLayout.lineGap : rowTitleSpacing
    let height = max(size, title + spacing + subtitle) + rowPadding * 2
    return pixels(max(height, 44)) + (songSized ? 0 : hairline)
  }

  // MARK: Section titles (`SectionTitle`)

  static let sectionGap: CGFloat = 10
  /**
   * A section's title: the system's Title 2, bold, as Apple Music's section headers are. It grows
   * with the text size to the first accessibility size, past which a header would take the screen.
   */
  static func sectionFont(_ category: UIContentSizeCategory) -> UIFont {
    ListMetrics.font(.title2, category, limit: .accessibilityMedium, weight: .bold)
  }

  static func sectionDetailFont(_ category: UIContentSizeCategory) -> UIFont {
    ListMetrics.font(.caption1, category, limit: .accessibilityMedium, weight: .semibold)
  }

  /** "See All": the subheadline, in the secondary colour, as Apple Music's. */
  static func actionFont(_ category: UIContentSizeCategory) -> UIFont {
    ListMetrics.font(.subheadline, category, limit: .accessibilityMedium)
  }

  static let sectionKern: CGFloat = 0

  /** "See All ›": its label and chevron, 6 apart, at least 44 tall. */
  static func actionWidth(_ action: BrowseActionSpec, category: UIContentSizeCategory) -> CGFloat {
    let text = ceil((action.title as NSString).size(withAttributes: [.font: actionFont(category)]).width)
    let icon = action.icon.flatMap { UIImage(systemName: $0, withConfiguration: UIImage.SymbolConfiguration(font: actionFont(category), scale: .small))?.size.width } ?? 0
    return max(44, text + (icon > 0 ? 6 + icon : 0))
  }

  /** A section's title: bold, wrapping at the width as TextKit does, with no line-break strategy. */
  static func sectionTitle(_ text: String, color: UIColor, category: UIContentSizeCategory) -> NSAttributedString {
    let style = NSMutableParagraphStyle()
    style.lineBreakMode = .byWordWrapping
    style.lineBreakStrategy = []
    return NSAttributedString(string: text, attributes: [
      .font: sectionFont(category), .kern: sectionKern, .foregroundColor: color, .paragraphStyle: style,
    ])
  }

  /** The title's height at `width`, in as many lines as it takes, on whole pixels. */
  static func sectionTitleHeight(_ text: String, width: CGFloat, category: UIContentSizeCategory) -> CGFloat {
    let rect = sectionTitle(text, color: .label, category: category)
      .boundingRect(with: CGSize(width: width, height: .greatestFiniteMagnitude), options: [.usesLineFragmentOrigin, .usesFontLeading], context: nil)
    return pixels(max(rect.height, sectionFont(category).lineHeight))
  }

  /** Whether the title fits on one line beside what follows it (`after`, 10 apart). */
  static func sectionTitleFits(_ content: BrowseContent, beside after: CGFloat, width: CGFloat, category: UIContentSizeCategory) -> Bool {
    textWidth(content.title ?? "", font: sectionFont(category), kern: sectionKern) <= width - after - 10
  }

  /** The detail after a title ("10 songs · 49 min"): its width and height on one line. */
  static func sectionDetailSize(_ detail: String, category: UIContentSizeCategory) -> CGSize {
    let size = (detail as NSString).size(withAttributes: [.font: sectionDetailFont(category)])
    return CGSize(width: ceil(size.width), height: pixels(size.height))
  }

  /** An inline button uses the space around the title for its hit area. A stacked one needs its own row. */
  static func sectionHeight(_ content: BrowseContent, width: CGFloat, category: UIContentSizeCategory) -> CGFloat {
    let title = sectionTitleHeight(content.title ?? "", width: width, category: category)
    var height = CGFloat(content.top ?? 0) + title + sectionGap
    if let action = content.action {
      if sectionTitleFits(content, beside: actionWidth(action, category: category), width: width, category: category) {
        return max(44, height)
      }
      height += 2 + 44
    } else if let detail = content.detail {
      let size = sectionDetailSize(detail, category: category)
      if !sectionTitleFits(content, beside: size.width, width: width, category: category) { height += 2 + size.height }
    }
    return height
  }

  static func textWidth(_ text: String, font: UIFont, kern: CGFloat = 0) -> CGFloat {
    ceil((text as NSString).size(withAttributes: [.font: font, .kern: kern]).width)
  }

  // MARK: Notes (what in a song a search matched)

  /** The footnote style, scaled with the text size as far as it goes. */
  static func noteFont(_ category: UIContentSizeCategory) -> UIFont {
    ListMetrics.font(.footnote, category)
  }

  static let noteGap: CGFloat = 8

  /** Up to two lines, then the gap under them. */
  static func noteHeight(_ content: BrowseContent, width: CGFloat, category: UIContentSizeCategory) -> CGFloat {
    textHeight(content.detail ?? "", font: noteFont(category), width: width, lines: 2) + noteGap
  }
}
#endif
