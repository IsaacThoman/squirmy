#if os(iOS)
#if !SQUIRMY_GUEST_UI
import SquirmyAudioEngine
#endif
import UIKit

/**
 * Where everything in a song row goes, worked out from its content, its width and the text size.
 * The layout's height and the cell's frames both come from here, so they always agree. It is the
 * SwiftUI row the cell replaced laid out by hand:
 * the number or the cover, 12 pt, the title (then the explicit badge and the download's mark) over the second line, at least
 * 5 pt, then "Continue from here", the heart and the ⋯, each 44 pt square.
 */
struct SongRowLayout {
  /** A cover's side, and a number's least width (it is centred in a column at least this wide). */
  static let cover: CGFloat = 42
  static let numberColumn: CGFloat = 26
  static let gap: CGFloat = 12
  static let spacer: CGFloat = 5
  static let buttonHeight: CGFloat = 44
  static let continueWidth = buttonHeight
  static let heartWidth = buttonHeight
  static let menuWidth = buttonHeight
  static let separatorHeight: CGFloat = 1
  static let minHeight: CGFloat = 56
  /** At accessibility text sizes the row pads its song 8 pt above and below. */
  static let largePadding: CGFloat = 8
  /** A row whose text wraps at the larger standard sizes pads it a little, so lines don't touch the separators. */
  static let wrapPadding: CGFloat = 6
  /** Between the number or cover and the text at accessibility sizes, where a number is as large as a title. */
  static let largeGap: CGFloat = 16
  /**
   * How far a row pads its number or cover in from its leading edge (`numberedRowLead` and
   * `songRowLead` in `src/library/shared.tsx`), so they line up with the page's gutter.
   */
  static let numberLead: CGFloat = 10
  static let coverLead: CGFloat = 14
  static let badgeGap: CGFloat = 5
  static let lineGap: CGFloat = 2
  static let badgeSymbol = "e.square.fill"
  static let badgePoints: CGFloat = 13
  /** The download's mark, after the title and the badge, as big and as far on as the badge. */
  static let markPoints: CGFloat = 13

  let height: CGFloat
  let lead: CGFloat
  /** The number's or the cover's column. */
  let leading: CGRect
  /** The number in its column (in the column's coordinates): its own width, centred on the pixel grid, as SwiftUI centres a `Text`. */
  let number: CGRect
  let title: CGRect
  let badge: CGRect?
  let mark: CGRect?
  let detail: CGRect?
  let continueButton: CGRect?
  let heart: CGRect?
  let menu: CGRect?
  /** The part that plays the song when tapped: the number or cover and the text. */
  let song: CGRect
  /** Where the separator starts: under the title, as in Apple's lists. */
  let separatorX: CGFloat

  /**
   * `trailing`: room left after the ⋯ (while the list is editing, between the row's content and
   * its reorder handle, as SwiftUI's edit mode leaves it). `editing`: the list is reordering, and
   * the row shows only its song beside the handle, without its buttons, as Apple's edit mode does.
   *
   * Larger text wraps before it truncates: from the extra large size the title and the second
   * line take two lines each (a title too long for its line takes two at any size); at the accessibility sizes the text takes the row's whole width, up
   * to four lines, and the buttons go under it, at its trailing edge (wrap, then stack).
   */
  init(_ content: SongContent?, width: CGFloat, category: UIContentSizeCategory, scale: CGFloat, trailing trailingRoom: CGFloat = 0,
       editing: Bool = false, showMenu: Bool = true) {
    let large = category.isAccessibilityCategory
    let wraps = large || category >= .extraLarge
    let titleFont = Self.titleFont(category)
    let detailFont = Self.detailFont(category)
    lead = Self.lead(content)
    let leadingSize = Self.leadingSize(content, category: category, scale: scale)
    let end = width - trailingRoom
    let textX = lead + leadingSize.width + (large ? Self.largeGap : Self.gap)
    let hasMenu = !editing && content != nil && showMenu
    let hasHeart = !editing && content?.heart != nil
    let hasContinue = !editing && content?.continueLabel != nil
    let hasButtons = hasMenu || hasHeart || hasContinue
    // The buttons, laid out from the row's end: on the song's line, or (stacked) on a line of their own under it.
    let buttonsWidth = (hasMenu ? Self.menuWidth : 0) + (hasHeart ? Self.heartWidth : 0) + (hasContinue ? Self.continueWidth : 0)
    let stacked = large && hasButtons
    let textEnd = stacked || !hasButtons ? end - Self.spacer : end - buttonsWidth - Self.spacer
    let textWidth = max(0, textEnd - textX)
    // The title, then the explicit badge 5 pt after it and the download's mark 5 pt after that, centred on the title's first line's capitals.
    let badgeSize = content?.explicit == true ? Self.symbolSize(Self.badgeSymbol, points: Self.badgePoints) : nil
    let markSize = content?.mark.map { _ in MarkBitmaps.size(points: Self.markPoints) }
    let after = (badgeSize.map { $0.width + Self.badgeGap } ?? 0) + (markSize.map { $0.width + Self.badgeGap } ?? 0)
    let titleRoom = max(0, textWidth - after)
    let titleText = content?.title ?? ""
    // A title too long for its line beside the heart and ⋯ takes a second one, as Apple Music's
    // rows do, rather than lose its end. Measured only when it could be too long: no glyph is
    // wider than the font's size, so a title that short fits.
    let longTitle = !wraps && CGFloat(titleText.count) * titleFont.pointSize > titleRoom
      && Self.textWidth(titleText, font: titleFont, scale: scale) > titleRoom
    let titleLines = large ? 4 : wraps || longTitle ? 2 : 1
    let titleHeight = titleLines > 1 ? Self.wrappedHeight(titleText, font: titleFont, width: titleRoom, lines: titleLines, scale: scale) : Self.line(titleFont, scale)
    let titleWraps = titleHeight > Self.line(titleFont, scale) + 0.5
    // The title's own width places what follows it; without either the label takes the room. A
    // wrapped title takes the room, and the badge and the mark follow its last line's end, as the
    // next words of the line would (a collection header's do the same).
    let titleWidth = after == 0 || titleWraps ? titleRoom : min(titleRoom, Self.textWidth(titleText, font: titleFont, scale: scale))
    let lastLine = after > 0 && titleWraps ? Self.lastLine(titleText, font: titleFont, width: titleRoom, lines: titleLines, scale: scale) : nil
    let detailText = content?.detail
    let detailLines = large ? 3 : wraps ? 2 : 1
    let detailHeight = detailText.map { detailLines > 1 ? Self.wrappedHeight($0, font: detailFont, width: textWidth, lines: detailLines, scale: scale) : Self.line(detailFont, scale) } ?? 0
    let block = titleHeight + (detailText != nil ? Self.lineGap + detailHeight : 0)
    let contentHeight = max(leadingSize.height, block)
    let padding = large ? Self.largePadding : (wraps || longTitle) && block > Self.minHeight - 12 ? Self.wrapPadding : 0
    let songHeight = max(Self.minHeight, contentHeight + padding * 2)
    height = stacked ? songHeight + Self.buttonHeight - Self.largePadding : songHeight
    // The song's middle: the row's, or with the buttons under it the middle of what is above them.
    let mid = songHeight / 2
    leading = CGRect(x: lead, y: Self.pixel(mid - leadingSize.height / 2, scale), width: leadingSize.width, height: leadingSize.height)
    let numberWidth = Self.numberWidth(content?.number ?? "", category: category, scale: scale)
    number = CGRect(x: Self.pixel((leadingSize.width - numberWidth) / 2, scale), y: 0, width: numberWidth, height: leadingSize.height)
    let top = Self.pixel(mid - block / 2, scale)
    title = CGRect(x: textX, y: top, width: titleWidth, height: titleHeight)
    // Centred on the capitals of the line they follow: the first, or a wrapped title's last.
    let capMiddle = Self.capMiddle(titleFont, top: top, scale: scale) + CGFloat(lastLine?.index ?? 0) * titleFont.lineHeight
    var x = textX + (lastLine.map { min(titleRoom, $0.end) } ?? titleWidth)
    if let badgeSize {
      badge = CGRect(x: x + Self.badgeGap, y: Self.pixel(capMiddle - badgeSize.height / 2, scale),
                     width: badgeSize.width, height: badgeSize.height)
      x += Self.badgeGap + badgeSize.width
    } else {
      badge = nil
    }
    if let markSize {
      mark = CGRect(x: x + Self.badgeGap, y: Self.pixel(capMiddle - markSize.height / 2, scale),
                    width: markSize.width, height: markSize.height)
    } else {
      mark = nil
    }
    detail = detailText.map { _ in
      CGRect(x: textX, y: Self.pixel(top + titleHeight + Self.lineGap, scale), width: textWidth, height: detailHeight)
    }
    // The buttons: beside the song, centred on it, or stacked under it at the row's end.
    let buttonsY = stacked ? songHeight - Self.largePadding : Self.pixel(mid - Self.buttonHeight / 2, scale)
    var trailing = end
    if hasMenu {
      trailing -= Self.menuWidth
      menu = CGRect(x: trailing, y: buttonsY, width: Self.menuWidth, height: Self.buttonHeight)
    } else {
      menu = nil
    }
    if hasHeart {
      trailing -= Self.heartWidth
      heart = CGRect(x: trailing, y: buttonsY, width: Self.heartWidth, height: Self.buttonHeight)
    } else {
      heart = nil
    }
    if hasContinue {
      trailing -= Self.continueWidth
      continueButton = CGRect(x: trailing, y: buttonsY, width: Self.continueWidth, height: Self.buttonHeight)
    } else {
      continueButton = nil
    }
    // A tap anywhere on the song plays it: beside the buttons, or (stacked) everything above them.
    song = stacked ? CGRect(x: 0, y: 0, width: end, height: songHeight - Self.largePadding)
      : CGRect(x: 0, y: 0, width: trailing, height: height)
    separatorX = textX
  }

  static func lead(_ content: SongContent?) -> CGFloat {
    content?.number != nil || content?.cover == nil ? numberLead : coverLead
  }

  /** The number's or the cover's column: a number's fits what it holds now, the number or the bars or the spinner in its place. */
  static func leadingSize(_ content: SongContent?, category: UIContentSizeCategory, scale: CGFloat) -> CGSize {
    guard content?.number != nil || content?.cover == nil else { return CGSize(width: cover, height: cover) }
    let inside: CGFloat
    switch content?.state {
    case "loading": inside = spinnerSize
    case "playing", "paused": inside = PlayingBarsLayerView.size().width
    default: inside = numberWidth(content?.number ?? "", category: category, scale: scale)
    }
    return CGSize(width: max(numberColumn, inside), height: line(numberFont(category), scale))
  }

  /** Where the title starts, and the separator under it, without laying the rest of the row out. */
  static func textX(_ content: SongContent?, category: UIContentSizeCategory, scale: CGFloat) -> CGFloat {
    lead(content) + leadingSize(content, category: category, scale: scale).width + (category.isAccessibilityCategory ? largeGap : gap)
  }

  private static var numberWidths: [String: CGFloat] = [:]

  /** A track number's width; the same few numbers come back on every row of every album. */
  static func numberWidth(_ number: String, category: UIContentSizeCategory, scale: CGFloat) -> CGFloat {
    let key = "\(category.rawValue)|\(scale)|\(number)"
    if let known = numberWidths[key] { return known }
    let width = textWidth(number, font: numberFont(category), scale: scale)
    numberWidths[key] = width
    return width
  }

  // MARK: Fonts and sizes

  static let spinnerSize: CGFloat = 20

  /** Fonts by text size: every row of a list asks for the same few, as it is laid out and as it is drawn. */
  private static var fonts: [String: UIFont] = [:]

  private static func cachedFont(_ name: String, _ category: UIContentSizeCategory, _ make: () -> UIFont) -> UIFont {
    let key = "\(name)|\(category.rawValue)"
    if let font = fonts[key] { return font }
    let font = make()
    fonts[key] = font
    return font
  }

  static func titleFont(_ category: UIContentSizeCategory) -> UIFont { cachedFont("title", category) { ListMetrics.font(.body, category) } }
  static func detailFont(_ category: UIContentSizeCategory) -> UIFont { cachedFont("detail", category) { ListMetrics.font(.subheadline, category) } }

  /** The body font with figures of one width, as SwiftUI's `monospacedDigit()`. */
  static func numberFont(_ category: UIContentSizeCategory) -> UIFont {
    cachedFont("number", category) { UIFont.monospacedDigitSystemFont(ofSize: titleFont(category).pointSize, weight: .regular) }
  }

  /** A line of text's height, as SwiftUI lays it out: the font's line height on the pixel grid. */
  static func line(_ font: UIFont, _ scale: CGFloat) -> CGFloat {
    ceil(font.lineHeight * scale) / scale
  }

  static func firstBaseline(_ font: UIFont, _ scale: CGFloat) -> CGFloat {
    // A label puts its first line's baseline the ascender below its top, plus half the line's leading.
    font.ascender + max(0, line(font, scale) - (font.ascender - font.descender)) / 2
  }

  /**
   * The middle of the capitals on a title's first line, from the title's top: where a symbol after
   * it is centred, as a symbol in a line of text sits. Sitting a smaller symbol on the title's
   * baseline instead centres it on its own, smaller capitals, lower than the title's.
   */
  static func capMiddle(_ font: UIFont, top: CGFloat, scale: CGFloat) -> CGFloat {
    top + firstBaseline(font, scale) - font.capHeight / 2
  }

  static func pixel(_ value: CGFloat, _ scale: CGFloat) -> CGFloat {
    (value * scale).rounded() / scale
  }

  /** A line of text's width, rounded up to the pixel grid as SwiftUI sizes a `Text`. */
  static func textWidth(_ text: String, font: UIFont, scale: CGFloat) -> CGFloat {
    guard !text.isEmpty else { return 0 }
    return ceil((text as NSString).size(withAttributes: [.font: font]).width * scale) / scale
  }

  static func wrappedHeight(_ text: String, font: UIFont, width: CGFloat, lines: Int, scale: CGFloat) -> CGFloat {
    let one = line(font, scale)
    guard !text.isEmpty, width > 0 else { return one }
    let bounds = (text as NSString).boundingRect(
      with: CGSize(width: width, height: .greatestFiniteMagnitude),
      options: [.usesLineFragmentOrigin, .usesFontLeading], attributes: [.font: font], context: nil)
    let count = max(1, min(lines, Int((bounds.height / font.lineHeight).rounded())))
    return line(font, scale) * CGFloat(count)
  }

  /**
   * A wrapped title's last line, as its label breaks it at `width` in at most `lines` lines: which
   * line it is (from 0) and where its text ends, on the pixel grid. UILabel breaks lines with the
   * standard strategy (no lone word on the last line where it can help it), so this does too.
   */
  static func lastLine(_ text: String, font: UIFont, width: CGFloat, lines: Int, scale: CGFloat) -> (index: Int, end: CGFloat) {
    guard !text.isEmpty, width > 0 else { return (0, 0) }
    let paragraph = NSMutableParagraphStyle()
    paragraph.lineBreakMode = .byWordWrapping
    paragraph.lineBreakStrategy = .standard
    let storage = NSTextStorage(string: text, attributes: [.font: font, .paragraphStyle: paragraph])
    let manager = NSLayoutManager()
    let container = NSTextContainer(size: CGSize(width: width, height: .greatestFiniteMagnitude))
    container.lineFragmentPadding = 0
    container.maximumNumberOfLines = lines
    container.lineBreakMode = .byTruncatingTail
    manager.addTextContainer(container)
    storage.addLayoutManager(manager)
    var index = -1
    var end: CGFloat = 0
    manager.enumerateLineFragments(forGlyphRange: manager.glyphRange(for: container)) { _, used, _, _, _ in
      index += 1
      end = used.maxX
    }
    return (max(0, index), min(width, ceil(end * scale) / scale))
  }

  private static var symbols: [String: CGSize] = [:]

  /**
   * An SF Symbol's size at a point size. The square and circle symbols a row draws after its title
   * (`e.square.fill`, the marks' circles) are centred in that box, so the box's middle is theirs.
   */
  static func symbolSize(_ name: String, points: CGFloat) -> CGSize {
    let key = "\(name)@\(points)"
    if let known = symbols[key] { return known }
    let size = symbolImage(name, points: points)?.size ?? CGSize(width: points, height: points)
    symbols[key] = size
    return size
  }

  static func symbolImage(_ name: String, points: CGFloat) -> UIImage? {
    UIImage(systemName: name, withConfiguration: UIImage.SymbolConfiguration(pointSize: points))
  }
}

/**
 * SF Symbols as plain bitmaps in a colour, drawn once each. A symbol image in a view is resolved
 * again for the view's traits whenever the view lays out (`UIButton`'s layout did so for every
 * row as it scrolled in: a sixth of the main thread while a long list was flung).
 */
enum SymbolBitmaps {
  private static var images: [String: UIImage] = [:]

  /**
   * The symbol tinted, as a bitmap of `canvas` (its own size without one) with the symbol centred
   * on the pixel grid, as SwiftUI places an `Image` in its frame: drawn half a pixel off, it blurs.
   */
  static func image(_ name: String, points: CGFloat, color: UIColor, scale: CGFloat, canvas: CGSize? = nil) -> UIImage? {
    let key = "\(name)@\(points)@\(scale)@\(colorKey(color))@\(canvas.map { "\($0.width)x\($0.height)" } ?? "")"
    if let image = images[key] { return image }
    guard let symbol = SongRowLayout.symbolImage(name, points: points)?.withTintColor(color, renderingMode: .alwaysOriginal) else { return nil }
    let size = canvas ?? symbol.size
    let origin = CGPoint(x: SongRowLayout.pixel((size.width - symbol.size.width) / 2, scale), y: SongRowLayout.pixel((size.height - symbol.size.height) / 2, scale))
    let format = UIGraphicsImageRendererFormat.preferred()
    format.scale = scale
    let image = UIGraphicsImageRenderer(size: size, format: format).image { _ in symbol.draw(at: origin) }
    if images.count > 128 { images.removeAll() }
    images[key] = image
    return image
  }

  /**
   * A colour by its value, not its object: a theme's colours are made anew for each list, and a
   * new one can take the address of one freed, which would bring back that one's bitmaps.
   */
  static func colorKey(_ color: UIColor) -> String {
    var red: CGFloat = 0, green: CGFloat = 0, blue: CGFloat = 0, alpha: CGFloat = 0
    guard color.getRed(&red, green: &green, blue: &blue, alpha: &alpha) else { return color.description }
    let byte = { (value: CGFloat) in Int((min(max(value, 0), 1) * 255).rounded()) }
    return String(byte(red) << 24 | byte(green) << 16 | byte(blue) << 8 | byte(alpha), radix: 16)
  }
}

/**
 * An SF Symbol to tap, as SwiftUI's plain button drew it (the symbol at a point size, centred in
 * its frame, dimmed while pressed): one layer showing a bitmap, with no subviews to lay out. With
 * `menu` it opens that menu on a tap, as a `UIButton` showing its menu as its primary action.
 */
final class IconControl: UIControl {
  var onTap: (() -> Void)?
  /** Made as the menu opens. */
  var menu: (() -> UIMenu)? {
    didSet {
      isContextMenuInteractionEnabled = menu != nil
      showsMenuAsPrimaryAction = menu != nil
    }
  }
  private var shown: UIImage?

  override init(frame: CGRect) {
    super.init(frame: frame)
    layer.contentsGravity = .center
    isAccessibilityElement = true
    accessibilityTraits = .button
    addTarget(self, action: #selector(tapped), for: .touchUpInside)
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

  /** The symbol, centred in `size` (the control's frame) on the pixel grid. */
  func set(symbol: String, points: CGFloat, color: UIColor, scale: CGFloat, size: CGSize) {
    let image = SymbolBitmaps.image(symbol, points: points, color: color, scale: scale, canvas: size)
    guard image !== shown else { return }
    shown = image
    layer.contents = image?.cgImage
    layer.contentsScale = image?.scale ?? scale
  }

  @objc private func tapped() { if isEnabled { onTap?() } }

  override var isHighlighted: Bool {
    didSet { if isHighlighted != oldValue { layer.opacity = isHighlighted ? 0.55 : 1 } }
  }

  override func contextMenuInteraction(_ interaction: UIContextMenuInteraction, configurationForMenuAtLocation location: CGPoint) -> UIContextMenuConfiguration? {
    guard let menu else { return nil }
    return ListMenus.fixed(UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { _ in menu() })
  }

  override func accessibilityActivate() -> Bool {
    guard isEnabled, menu == nil else { return false }
    onTap?()
    return true
  }
}

/**
 * The row's leading column: its number, or its cover, and what shows it is the song playing. Each
 * part is made the first time a row needs it, so a cell scrolling through a long list carries
 * few views (UIKit works out every view's safe area again as cells move).
 */
private final class SongLeadingView: UIView {
  private(set) var numberLabel: UILabel?
  private(set) var coverView: ArtworkView?
  /** Over the cover of the song playing, under its bars. */
  private(set) var shadeView: UIView?
  private(set) var barsView: PlayingBarsLayerView?
  private(set) var spinnerView: UIActivityIndicatorView?

  override init(frame: CGRect) {
    super.init(frame: frame)
    isUserInteractionEnabled = false
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

  var number: UILabel {
    if let numberLabel { return numberLabel }
    let label = UILabel()
    label.textAlignment = .center
    insertSubview(label, at: 0)
    numberLabel = label
    return label
  }

  var cover: ArtworkView {
    if let coverView { return coverView }
    // The corners of `Cover`'s expo-image, which the row drew before (`radii.rowCover`, circular).
    let view = ArtworkView(radius: 5, iconPoints: max(14, SongRowLayout.cover * 0.34), continuous: false)
    insertSubview(view, at: 0)
    coverView = view
    return view
  }

  var shade: UIView {
    if let shadeView { return shadeView }
    let view = UIView()
    view.backgroundColor = UIColor(white: 0, alpha: 0x59 / 255)
    view.layer.cornerRadius = 5
    if let coverView { insertSubview(view, aboveSubview: coverView) } else { addSubview(view) }
    shadeView = view
    return view
  }

  var bars: PlayingBarsLayerView {
    if let barsView { return barsView }
    let view = PlayingBarsLayerView()
    addSubview(view)
    barsView = view
    return view
  }

  var spinner: UIActivityIndicatorView {
    if let spinnerView { return spinnerView }
    let view = UIActivityIndicatorView(style: .medium)
    view.hidesWhenStopped = true
    addSubview(view)
    spinnerView = view
    return view
  }
}

/**
 * A song of a list (`song` rows): an album's track, a playlist's song, a liked song. The number
 * or the cover, the title with its explicit badge, the second line, and "Continue from here",
 * the heart and the ⋯ menu. A tap plays it; its swipe actions, separator, context menu and
 * reorder handle are the list's (`ListView`'s list mode, the system's, as SwiftUI's `List` had
 * them). The song playing has the playing bars in place of its number or over its cover, drawn
 * by the audio engine's layer, with nothing for them sent from JavaScript.
 */
final class SongRowCell: UICollectionViewListCell {
  weak var delegate: ListCellDelegate?
  private(set) var itemId = ""
  private(set) var content: ItemContent?
  private var song: SongContent? { content?.song }
  private var colors = ListColors(ListTheme())
  private var category = UIContentSizeCategory.large
  /** Now Playing covers the list: the bars hold still. */
  private var covered = false
  private var cachedLayout: (width: CGFloat, layout: SongRowLayout)?

  /** The number or cover and the text: plays the song on a tap. */
  private let songArea = UIView()
  private let tapRecognizer = UITapGestureRecognizer()
  private let leading = SongLeadingView()
  private let titleLabel = UILabel()
  private var badge: UIImageView?
  private var markView: UIImageView?
  private let detailLabel = UILabel()
  private var continueButton: IconControl?
  private let heartButton = IconControl()
  private let menuButton = IconControl()
  /** The separator runs from under the title to the row's end (or `separatorTrailing` short of it). */
  private let separator = UIView()
  private var separatorTrailing: CGFloat = 0
  /** VoiceOver's actions for the row: its swipe actions. */
  private var actions: [UIAccessibilityCustomAction] = []

  override init(frame: CGRect) {
    super.init(frame: frame)
    backgroundConfiguration = .clear()
    preservesSuperviewLayoutMargins = false
    insetsLayoutMarginsFromSafeArea = false
    directionalLayoutMargins = .zero
    for view in [leading, titleLabel, detailLabel] as [UIView] {
      view.isUserInteractionEnabled = false
      songArea.addSubview(view)
    }
    contentView.addSubview(songArea)
    contentView.addSubview(heartButton)
    contentView.addSubview(menuButton)
    // On the cell, not its content: while the list is editing it reaches under the reorder handle.
    addSubview(separator)
    titleLabel.lineBreakMode = .byTruncatingTail
    detailLabel.lineBreakMode = .byTruncatingTail
    // A tap plays the song, as SwiftUI's `onTapGesture` did: a press that moved (a scroll, a
    // swipe) does not, and the row does not dim while pressed.
    tapRecognizer.addTarget(self, action: #selector(tapped))
    songArea.addGestureRecognizer(tapRecognizer)
    songArea.isAccessibilityElement = true
    songArea.accessibilityTraits = .button
    menuButton.menu = { [weak self] in
      ListMenus.deferred(item: { self?.itemId ?? "" }, request: { id, number in
        self?.delegate?.cell(id, requestMenu: "row", number: number)
      }, select: { id, entry in
        self?.delegate?.cell(id, didSelect: entry)
      })
    }
    heartButton.onTap = { [weak self] in
      guard let self else { return }
      self.delegate?.cellDidHeart(self.itemId)
    }
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

  @objc func tapped() {
    guard !editing else { return }
    delegate?.cellDidPlay(itemId)
  }

  private var displayScale: CGFloat {
    traitCollection.displayScale > 0 ? traitCollection.displayScale : UIScreen.main.scale
  }

  private var configured = false
  private var configuredSwipes: [SwipeSpec] = []

  /** RNSScreenStack's full-screen back gesture yields to the row's Add to Queue swipe. */
  @objc var squirmyHasLeadingSwipe: Bool {
    guard configured, !editing, let leading = song?.leading else { return false }
    return configuredSwipes.contains { leading.contains($0.id) }
  }

  /**
   * `reorders`: the row shows the reorder handle while the list is editing. `separatorTrailing`:
   * how far before the row's end its separator stops. `swipes`: VoiceOver's names for its swipe
   * actions, which it offers as the row's actions.
   */
  func configure(id: String, content: ItemContent?, colors: ListColors, reorders: Bool, category: UIContentSizeCategory, covered: Bool,
                 separatorTrailing: CGFloat, swipes: [SwipeSpec]) {
    if configured, id == itemId, content == self.content, colors.id == self.colors.id,
       reorders == !accessories.isEmpty, category == self.category, covered == self.covered,
       separatorTrailing == self.separatorTrailing, configuredSwipes == swipes {
      return
    }
    configured = true
    configuredSwipes = swipes
    itemId = id
    self.content = content
    self.colors = colors
    self.category = category
    self.covered = covered
    cachedLayout = nil
    invalidatedHeight = nil
    let scale = displayScale
    let song = content?.song
    let unavailable = song?.unavailable == true
    let large = category.isAccessibilityCategory
    let wraps = large || category >= .extraLarge
    titleLabel.font = SongRowLayout.titleFont(category)
    // Two lines at most below the accessibility sizes; the layout's frame says whether it takes them (`SongRowLayout`).
    titleLabel.numberOfLines = large ? 4 : 2
    titleLabel.text = song?.title ?? ""
    titleLabel.textColor = unavailable ? colors.fadedTitle : colors.text
    if song?.explicit == true {
      let view = badge ?? makeSymbolView { badge = $0 }
      view.isHidden = false
      view.image = SymbolBitmaps.image(SongRowLayout.badgeSymbol, points: SongRowLayout.badgePoints, color: unavailable ? colors.fadedCredit : colors.muted, scale: scale)
    } else {
      badge?.isHidden = true
    }
    if let mark = song?.mark {
      let view = markView ?? makeSymbolView { markView = $0 }
      view.isHidden = false
      view.image = MarkBitmaps.image(mark, points: SongRowLayout.markPoints, colors: colors, faded: unavailable, scale: scale)
    } else {
      markView?.isHidden = true
    }
    detailLabel.isHidden = song?.detail == nil
    detailLabel.font = SongRowLayout.detailFont(category)
    detailLabel.numberOfLines = large ? 3 : wraps ? 2 : 1
    detailLabel.text = song?.detail
    detailLabel.textColor = unavailable ? colors.fadedCredit : colors.muted
    configureLeading(song, unavailable: unavailable)
    if let label = song?.continueLabel {
      let button = continueButton ?? {
        let button = IconControl()
        button.onTap = { [weak self] in
          guard let self else { return }
          self.delegate?.cellDidContinue(self.itemId)
        }
        contentView.addSubview(button)
        continueButton = button
        return button
      }()
      button.isHidden = false
      button.set(symbol: "arrow.turn.down.right", points: 17, color: unavailable ? colors.fadedCredit : colors.muted, scale: scale,
                 size: CGSize(width: SongRowLayout.continueWidth, height: SongRowLayout.buttonHeight))
      button.accessibilityLabel = label
    } else {
      continueButton?.isHidden = true
    }
    if let heart = song?.heart {
      heartButton.isHidden = false
      // A song that cannot play is dimmed whole, its buttons with its text; a liked one keeps its colour, faded.
      let tone = colors.heart(heart.tone, off: colors.muted)
      heartButton.set(symbol: heart.icon, points: 18, color: unavailable ? tone.withAlphaComponent(colors.fadedOpacity) : tone,
                      scale: scale, size: CGSize(width: SongRowLayout.heartWidth, height: SongRowLayout.buttonHeight))
      heart.apply(to: heartButton)
    } else {
      heartButton.isHidden = true
    }
    menuButton.isHidden = song == nil || content?.menu == false
    menuButton.set(symbol: "ellipsis", points: 19, color: unavailable ? colors.fadedCredit : colors.text, scale: scale, size: CGSize(width: SongRowLayout.menuWidth, height: SongRowLayout.buttonHeight))
    menuButton.accessibilityLabel = song?.menuLabel
    separator.backgroundColor = colors.stroke
    separator.isHidden = song?.separator == false
    self.separatorTrailing = separatorTrailing
    if actions.map(\.name) != swipes.map(\.title) {
      actions = swipes.map { action in
        UIAccessibilityCustomAction(name: action.title) { [weak self] _ in
          guard let self else { return false }
          self.delegate?.cell(self.itemId, didSwipe: action.id)
          return true
        }
      }
    }
    updateSongLabel()
    if accessories.isEmpty == reorders {
      accessories = reorders ? [.reorder(displayed: .whenEditing)] : []
    }
    updateAccessibilityElements()
    setNeedsLayout()
  }

  private func makeSymbolView(_ keep: (UIImageView) -> Void) -> UIImageView {
    let view = UIImageView()
    view.isUserInteractionEnabled = false
    songArea.addSubview(view)
    keep(view)
    return view
  }

  private func configureLeading(_ song: SongContent?, unavailable: Bool) {
    let numbered = song?.number != nil || song?.cover == nil
    let state = song?.state
    leading.alpha = unavailable ? colors.fadedOpacity : 1
    if numbered {
      leading.coverView?.isHidden = true
      leading.coverView?.setCover(nil)
      let number = leading.number
      number.isHidden = state != nil
      number.font = SongRowLayout.numberFont(category)
      number.textColor = colors.muted
      number.text = song?.number
    } else {
      leading.numberLabel?.isHidden = true
      let cover = leading.cover
      cover.isHidden = false
      cover.apply(colors: colors)
      cover.setCover(song?.cover)
    }
    if !numbered && state != nil {
      leading.shade.isHidden = false
    } else {
      leading.shadeView?.isHidden = true
    }
    if state == "loading" {
      let spinner = leading.spinner
      spinner.color = numbered ? colors.nowPlaying : .white
      spinner.startAnimating()
    } else {
      leading.spinnerView?.stopAnimating()
    }
    if state == "playing" || state == "paused" {
      leading.bars.isHidden = false
      updateBars()
    } else {
      hideBars()
    }
  }

  private func hideBars() {
    guard let bars = leading.barsView, !bars.isHidden else { return }
    bars.isHidden = true
    bars.update(moving: false, covered: true, color: .clear, scale: 1)
  }

  private func updateBars() {
    guard let song, let bars = leading.barsView, !bars.isHidden else { return }
    let numbered = song.number != nil || song.cover == nil
    bars.update(moving: song.state == "playing" && !UIAccessibility.isReduceMotionEnabled, covered: covered,
                color: numbered ? colors.nowPlaying : .white, scale: 1)
  }

  /** Now Playing covers the list, or has moved away: the bars hold still under it. */
  func setCovered(_ covered: Bool) {
    guard covered != self.covered else { return }
    self.covered = covered
    updateBars()
  }

  private func rowLayout(width: CGFloat) -> SongRowLayout {
    if let cachedLayout, cachedLayout.width == width { return cachedLayout.layout }
    let layout = SongRowLayout(song, width: width, category: category, scale: displayScale, trailing: editing ? Self.editingRoom : 0, editing: editing, showMenu: content?.menu != false)
    cachedLayout = (width, layout)
    return layout
  }

  /**
   * While the list is editing, SwiftUI's List put the reorder handle 8 pt further in than UIKit's
   * list cell does, and left 8 pt more between the row's content and the handle.
   */
  static let editingRoom: CGFloat = 8
  private var editing = false
  /** Last layout height we invalidated for, preventing repeated invalidations before UIKit resizes the cell. */
  private var invalidatedHeight: CGFloat?

  override func layoutSubviews() {
    super.layoutSubviews()
    let bounds = contentView.bounds
    let scale = displayScale
    let layout = rowLayout(width: bounds.width)
    // Content or editing width changed after the row was measured (for example a download mark
    // wrapping a 1-line title to 2 lines, or the reorder handle coming/going): ask the list to
    // measure the cell again instead of drawing into its stale height.
    if !measuring, bounds.width > 0, self.bounds.height > 0, abs(layout.height - self.bounds.height) > 0.5 {
      if invalidatedHeight != layout.height {
        invalidatedHeight = layout.height
        invalidateIntrinsicContentSize()
      }
    } else if abs(layout.height - self.bounds.height) <= 0.5 {
      invalidatedHeight = nil
    }
    // While the list is editing the row is its song beside the reorder handle: no heart, ⋯ or Continue.
    for button in [heartButton, menuButton, continueButton].compactMap({ $0 }) { button.alpha = editing ? 0 : 1; button.isUserInteractionEnabled = !editing }
    songArea.frame = CGRect(x: 0, y: 0, width: layout.song.width, height: layout.song.height == layout.height ? bounds.height : layout.song.height)
    leading.frame = layout.leading
    leading.coverView?.frame = leading.bounds
    leading.shadeView?.frame = leading.bounds
    leading.numberLabel?.frame = layout.number
    let centre = CGPoint(x: leading.bounds.midX, y: leading.bounds.midY)
    if let bars = leading.barsView {
      let size = PlayingBarsLayerView.size()
      bars.frame = CGRect(x: SongRowLayout.pixel(centre.x - size.width / 2, scale), y: SongRowLayout.pixel(centre.y - size.height / 2, scale),
                          width: size.width, height: size.height)
    }
    leading.spinnerView?.center = centre
    // A little taller than the lines, about the same middle: UILabel wants a touch more than two
    // rounded line heights for a second line, and without it truncates on the first instead.
    titleLabel.frame = layout.title.insetBy(dx: 0, dy: -2)
    badge?.frame = layout.badge ?? .zero
    markView?.frame = layout.mark ?? .zero
    detailLabel.frame = (layout.detail ?? .zero).insetBy(dx: 0, dy: layout.detail == nil ? 0 : -2)
    continueButton?.frame = layout.continueButton ?? .zero
    heartButton.frame = layout.heart ?? .zero
    menuButton.frame = layout.menu ?? .zero
    // Over the row's last point, as the system list's separator is (a point, not a pixel, since
    // iOS 26), from under the title.
    let start = contentView.frame.minX + layout.separatorX
    let thickness = SongRowLayout.separatorHeight
    separator.frame = CGRect(x: start, y: self.bounds.height - thickness, width: max(0, self.bounds.width - separatorTrailing - start), height: thickness)
    if subviews.last !== separator { bringSubviewToFront(separator) }
  }

  /** Whether a point in the cell is on its song (the number or cover and the text), not on one of its buttons. */
  func songContains(_ point: CGPoint) -> Bool {
    songArea.frame.contains(contentView.convert(point, from: self))
  }

  override func preferredLayoutAttributesFitting(_ layoutAttributes: UICollectionViewLayoutAttributes) -> UICollectionViewLayoutAttributes {
    let attributes = layoutAttributes.copy() as! UICollectionViewLayoutAttributes
    measuring = true
    defer { measuring = false }
    attributes.size.height = rowLayout(width: contentWidth(cellWidth: attributes.size.width)).height
    return attributes
  }

  /**
   * The width the row's content is laid out at: the cell's, less the reorder handle's room while
   * the list is editing. Only where lines wrap (a long title, or any at accessibility sizes) does it change the height.
   */
  private func contentWidth(cellWidth: CGFloat) -> CGFloat {
    guard configurationState.isEditing, !accessories.isEmpty else { return cellWidth }
    layoutIfNeeded()
    return max(0, cellWidth - max(0, bounds.width - contentView.bounds.width))
  }

  private var measuring = false

  /**
   * The song's label: what a tap does and the song, or while the list is edited only the song. The
   * reorder handle reads "Reorder" and the row's label, which said "Reorder Play …".
   */
  private func updateSongLabel() {
    let song = content?.song
    songArea.accessibilityLabel = editing ? song?.editLabel ?? song?.label : song?.label
    songArea.accessibilityTraits = !editing && song != nil && song?.unavailable != true ? .button : []
    songArea.accessibilityCustomActions = editing ? [] : actions
    tapRecognizer.isEnabled = !editing
  }

  private func updateAccessibilityElements() {
    // Keep the song's controls in reading order. UIKit owns the reorder accessory outside contentView.
    contentView.accessibilityElements = editing ? [songArea] : [songArea, continueButton, heartButton, menuButton].compactMap { $0 }.filter { !$0.isHidden }
  }

  override func prepareForReuse() {
    super.prepareForReuse()
    configured = false
    invalidatedHeight = nil
    leading.coverView?.setCover(nil)
    hideBars()
    leading.spinnerView?.stopAnimating()
    if reordering {
      reordering = false
      delegate?.cell(itemId, reordering: false)
    }
  }

  // MARK: Reordering

  private var reordering = false

  override func updateConfiguration(using state: UICellConfigurationState) {
    super.updateConfiguration(using: state)
    let editing = state.isEditing && !accessories.isEmpty
    if editing != self.editing {
      self.editing = editing
      updateAccessibilityElements()
      updateSongLabel()
      directionalLayoutMargins.trailing = editing ? Self.editingRoom : 0
      cachedLayout = nil
      invalidatedHeight = nil
      setNeedsLayout()
      // Out of editing, wrapped text has its buttons' room back: the list measures the row again.
      if !editing { invalidateIntrinsicContentSize() }
    }
    if state.isReordering != reordering {
      reordering = state.isReordering
      delegate?.cell(itemId, reordering: reordering)
    }
    // A row picked up to move is drawn on the system's lifted background, as SwiftUI's List draws it.
    guard state.isReordering || state.cellDragState != .none else {
      backgroundConfiguration = .clear()
      return
    }
    backgroundConfiguration = UIBackgroundConfiguration.listPlainCell().updated(for: state)
  }
}
#endif
