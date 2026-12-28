#if os(iOS)
import UIKit
import UIKit.UIGestureRecognizerSubclass

/** What a browse cell sends back to its list: actions only, by the collection's key (`TileSpec.id`). */
protocol BrowseCellDelegate: AnyObject {
  /** A tile or row was tapped: open its page. `item` is the list row it is in. */
  func browseOpen(_ tile: String, in item: String)
  func browseRequestMenu(_ tile: String, number: Int)
  func browse(_ tile: String, didSelect entry: String)
  /** A section title's button ("See all"). */
  func browseAction(_ item: String)
  /** Where a rail was scrolled to, kept while its cell shows another rail. */
  var railOffsets: [String: CGFloat] { get set }
}

/** A long press that shows the collection's menu, its entries asked of JavaScript as it opens. */
final class TileMenuInteraction: NSObject, UIContextMenuInteractionDelegate {
  weak var delegate: BrowseCellDelegate?
  var tileId = ""
  /** A tile that takes no touches (an earlier search's result) has no menu either. */
  var enabled = true
  /** The view lifted while the menu shows. */
  weak var preview: UIView?

  func contextMenuInteraction(_ interaction: UIContextMenuInteraction, configurationForMenuAtLocation location: CGPoint) -> UIContextMenuConfiguration? {
    guard enabled else { return nil }
    let id = tileId
    return ListMenus.fixed(UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { [weak self] _ in
      ListMenus.deferred(item: { id }, request: { [weak self] id, number in
        self?.delegate?.browseRequestMenu(id, number: number)
      }, select: { [weak self] id, entry in
        self?.delegate?.browse(id, didSelect: entry)
      })
    })
  }

  func contextMenuInteraction(_ interaction: UIContextMenuInteraction, configuration: UIContextMenuConfiguration,
                              highlightPreviewForItemWithIdentifier identifier: any NSCopying) -> UITargetedPreview? {
    targetedPreview(interaction)
  }

  func contextMenuInteraction(_ interaction: UIContextMenuInteraction, configuration: UIContextMenuConfiguration,
                              dismissalPreviewForItemWithIdentifier identifier: any NSCopying) -> UITargetedPreview? {
    targetedPreview(interaction)
  }

  private func targetedPreview(_ interaction: UIContextMenuInteraction) -> UITargetedPreview? {
    guard let view = preview ?? interaction.view, view.window != nil else { return nil }
    // As SwiftUI's `contextMenu` lifts a plain button: the tile itself, on no platter of its own.
    let parameters = UIPreviewParameters()
    parameters.backgroundColor = .clear
    parameters.visiblePath = UIBezierPath(rect: view.bounds)
    return UITargetedPreview(view: view, parameters: parameters)
  }
}

/**
 * Hears a finger land on the list at once, before the scroll view hands the touch to a cell (it
 * waits, to tell a tap from a scroll), and takes no part in what the touch then does.
 */
final class TouchDownObserver: UIGestureRecognizer, UIGestureRecognizerDelegate {
  var onTouchDown: ((CGPoint) -> Void)?

  init() {
    super.init(target: nil, action: nil)
    cancelsTouchesInView = false
    delaysTouchesBegan = false
    delaysTouchesEnded = false
    delegate = self
  }

  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
    if let touch = touches.first, let view { onTouchDown?(touch.location(in: view)) }
    state = .failed
  }

  func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
    true
  }
}

/** A control that dims what it shows while pressed, as SwiftUI's plain button style does. */
class BrowsePressControl: UIControl {
  var dims: [UIView] = []
  var onTap: (() -> Void)?

  override init(frame: CGRect) {
    super.init(frame: frame)
    addTarget(self, action: #selector(tapped), for: .touchUpInside)
    isAccessibilityElement = true
    accessibilityTraits = .button
  }


  required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

  /** The opacity each dimmed view had before the press (none of them is given another while pressed). */
  private var undimmed: [ObjectIdentifier: CGFloat] = [:]

  override var isHighlighted: Bool {
    didSet {
      guard isHighlighted != oldValue else { return }
      for view in dims {
        // A cover keeps its own opacity (a gray tile's), which the list may change mid-press.
        if let cover = view as? CollectionCoverView {
          cover.pressed = isHighlighted
        } else if isHighlighted {
          undimmed[ObjectIdentifier(view)] = view.alpha
          view.alpha *= 0.55
        } else if let alpha = undimmed.removeValue(forKey: ObjectIdentifier(view)) {
          view.alpha = alpha
        }
      }
    }
  }

  @objc private func tapped() { onTap?() }

  override var isEnabled: Bool {
    didSet { accessibilityTraits = isEnabled ? .button : [.button, .notEnabled] }
  }

  override func accessibilityActivate() -> Bool {
    guard isEnabled else { return false }
    onTap?()
    return true
  }
}

/** Tinted SF Symbols shared across browse cells, keyed by symbol, point size and theme colour. */
private enum BrowseSymbols {
  private static var cache: [String: UIImage] = [:]

  static func tinted(_ name: String, pointSize: CGFloat, color: UIColor, colorId: UUID) -> UIImage? {
    let key = "\(name)@\(pointSize)@\(colorId.uuidString)"
    if let cached = cache[key] { return cached }
    guard let image = UIImage(systemName: name, withConfiguration: UIImage.SymbolConfiguration(pointSize: pointSize))?
      .withTintColor(color, renderingMode: .alwaysOriginal) else { return nil }
    if cache.count > 32 { cache.removeAll() }
    cache[key] = image
    return image
  }
}

/**
 * The titles of a tile or row: the title, with the collection's download after it, and the
 * subtitle with a pin before it when pinned.
 */
final class CollectionTitles {
  let title = UILabel()
  let subtitle = UILabel()
  let pin = UIImageView()

  init(in view: UIView) {
    for label in [title, subtitle] {
      label.isUserInteractionEnabled = false
      label.isAccessibilityElement = false
      view.addSubview(label)
    }
    title.lineBreakMode = .byTruncatingTail
    subtitle.lineBreakMode = .byTruncatingTail
    pin.isUserInteractionEnabled = false
    view.addSubview(pin)
  }

  func configure(_ tile: TileSpec, colors: ListColors, category: UIContentSizeCategory, titleLines: Int, subtitleLines: Int,
                 songSized: Bool = false) {
    let dim = tile.dim == true
    let titleFont = songSized ? SongRowLayout.titleFont(category) : BrowseMetrics.titleFont(category)
    let subtitleFont = songSized ? SongRowLayout.detailFont(category) : BrowseMetrics.subtitleFont(category)
    let scale = title.traitCollection.displayScale > 0 ? title.traitCollection.displayScale : UIScreen.main.scale
    title.numberOfLines = titleLines
    title.attributedText = MarkBitmaps.appending(tile.mark, to: BrowseMetrics.lines(tile.title, font: titleFont,
      spacing: songSized ? 0 : BrowseMetrics.lineSpacing(.subheadline, category, font: titleFont), color: colors.text),
      font: titleFont, colors: colors, faded: dim, scale: scale)
    // Cut at the end of its last line, as Apple's titles are: it has wrapped as far as it may first.
    title.lineBreakMode = .byTruncatingTail
    subtitle.numberOfLines = subtitleLines
    subtitle.attributedText = BrowseMetrics.lines(tile.subtitle, font: subtitleFont,
      spacing: songSized ? 0 : BrowseMetrics.lineSpacing(.footnote, category, font: subtitleFont), color: colors.muted)
    subtitle.lineBreakMode = .byTruncatingTail
    pin.isHidden = tile.pinned != true
    if tile.pinned == true {
      pin.image = BrowseSymbols.tinted("pin.fill", pointSize: BrowseMetrics.pinSize, color: colors.muted, colorId: colors.id)
    }
  }

  /**
   * Lays the titles out from `origin`, `width` wide, the title then the subtitle 2 (a row's 3) under
   * it. Each label is as tall as it measures itself (with the room after its last line), so its
   * text starts at its top rather than being centred in the height worked out for it.
   */
  func layout(at origin: CGPoint, width: CGFloat, titleHeight: CGFloat, subtitleHeight: CGFloat, spacing: CGFloat) {
    let fits = CGSize(width: width, height: .greatestFiniteMagnitude)
    title.frame = CGRect(x: origin.x, y: origin.y, width: width, height: max(titleHeight, ceil(title.sizeThatFits(fits).height)))
    let y = origin.y + titleHeight + spacing
    let lead = pin.isHidden ? 0 : BrowseMetrics.pinSize + BrowseMetrics.pinGap
    let subtitleFits = CGSize(width: max(0, width - lead), height: .greatestFiniteMagnitude)
    subtitle.frame = CGRect(x: origin.x + lead, y: y, width: max(0, width - lead), height: max(subtitleHeight, ceil(subtitle.sizeThatFits(subtitleFits).height)))
    if !pin.isHidden, let size = pin.image?.size {
      pin.frame = CGRect(x: origin.x + (BrowseMetrics.pinSize - size.width) / 2, y: y + (subtitleHeight - size.height) / 2, width: size.width, height: size.height)
    }
  }
}

/**
 * A collection as a tile (`TileButton`): its cover, then its title (up to two lines, three from
 * XXXL on) and subtitle; a `compact` tile has one line of title and no subtitle. A tap opens it,
 * zooming out of the cover; a long press shows its menu.
 */
final class TileView: BrowsePressControl {
  let cover = CollectionCoverView()
  private lazy var titles = CollectionTitles(in: self)
  private let menu = TileMenuInteraction()
  private var interaction: UIContextMenuInteraction?
  private(set) var tile: TileSpec?
  private var size: CGFloat = 0
  private var category = UIContentSizeCategory.large
  private var compact = false
  private var colorsId: UUID?
  weak var delegate: BrowseCellDelegate? {
    didSet { menu.delegate = delegate }
  }
  /** The list row it is in. */
  var item = ""

  override init(frame: CGRect) {
    super.init(frame: frame)
    addSubview(cover)
    _ = titles
    dims = [cover, titles.title, titles.subtitle, titles.pin]
    menu.preview = self
    onTap = { [weak self] in
      guard let self, let tile = self.tile else { return }
      self.delegate?.browseOpen(tile.id, in: self.item)
    }
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

  func clear() {
    tile = nil
    colorsId = nil
    cover.clear()
  }

  func configure(_ tile: TileSpec, size: CGFloat, item: String, colors: ListColors, category: UIContentSizeCategory, compact: Bool = false) {
    self.item = item
    let changed = tile != self.tile || size != self.size || category != self.category || compact != self.compact
    if !changed && colorsId == colors.id { return }
    self.tile = tile
    self.size = size
    self.category = category
    self.compact = compact
    self.colorsId = colors.id
    let titleLines = compact ? BrowseMetrics.compactTitleLines(category) : BrowseMetrics.titleLines(category)
    titles.configure(tile, colors: colors, category: category, titleLines: titleLines, subtitleLines: BrowseMetrics.subtitleLines(category))
    cover.configure(tile.cover, size: size, colors: colors, dim: tile.dim == true)
    titles.subtitle.isHidden = compact
    if compact { titles.pin.isHidden = true }
    // A station while another starts, or offline: it takes no touches, and looks as it did.
    isEnabled = tile.disabled != true
    accessibilityLabel = tile.label ?? tile.title
    // A station starting ("Starting…" in its label): VoiceOver reads the label again as it changes.
    accessibilityTraits = tile.busy == true ? accessibilityTraits.union(.updatesFrequently) : accessibilityTraits.subtracting(.updatesFrequently)
    menu.tileId = tile.id
    menu.enabled = isEnabled
    if tile.menu == true, interaction == nil {
      let interaction = UIContextMenuInteraction(delegate: menu)
      addInteraction(interaction)
      self.interaction = interaction
    } else if tile.menu != true, let interaction {
      removeInteraction(interaction)
      self.interaction = nil
    }
    if changed { setNeedsLayout() }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    guard let tile else { return }
    cover.frame = CGRect(x: 0, y: 0, width: size, height: size)
    let lines = compact ? BrowseMetrics.compactTitleLines(category) : BrowseMetrics.titleLines(category)
    let titleHeight = BrowseMetrics.titleHeight(tile.title, mark: tile.mark != nil, width: size, lines: lines, category: category)
    let subtitleHeight = BrowseMetrics.subtitleHeight(tile.subtitle, width: size - BrowseMetrics.pinWidth(tile.pinned),
                                                      lines: BrowseMetrics.subtitleLines(category), category: category)
    titles.layout(at: CGPoint(x: 0, y: size + BrowseMetrics.tileSpacing), width: size, titleHeight: titleHeight,
                  subtitleHeight: subtitleHeight, spacing: BrowseMetrics.titleSpacing)
  }
}

/** A row of a grid of tiles: up to a row's worth, side by side, top-aligned. */
final class TileRowCell: UICollectionViewCell {
  weak var delegate: BrowseCellDelegate?
  private(set) var itemId = ""
  private(set) var content: ItemContent?
  private var tiles: [TileView] = []
  private var size: CGFloat = 0
  private var category = UIContentSizeCategory.large
  private var colorsId: UUID?
  private var configured = false

  override func prepareForReuse() {
    super.prepareForReuse()
    configured = false
  }

  func configure(id: String, content: ItemContent?, colors: ListColors, category: UIContentSizeCategory) {
    if configured, id == itemId, content == self.content, colorsId == colors.id, category == self.category {
      for tile in tiles { tile.delegate = delegate }
      return
    }
    configured = true
    itemId = id
    self.content = content
    self.category = category
    self.colorsId = colors.id
    let specs = content?.browse?.tiles ?? []
    size = CGFloat(content?.browse?.size ?? 0)
    let compact = content?.browse?.compact == true
    while tiles.count < specs.count {
      let tile = TileView()
      contentView.addSubview(tile)
      tiles.append(tile)
    }
    for (index, tile) in tiles.enumerated() {
      tile.delegate = delegate
      if index < specs.count {
        tile.isHidden = false
        tile.configure(specs[index], size: size, item: id, colors: colors, category: category, compact: compact)
      } else if !tile.isHidden {
        tile.isHidden = true
        tile.clear()
      }
    }
    setNeedsLayout()
  }

  /** The cover of `tile`, when this row shows it. */
  func cover(of tile: String) -> UIView? {
    tiles.first { !$0.isHidden && $0.tile?.id == tile }?.cover
  }

  /** The tile whose cover is at `point`, if it opens a page: a finger landing there starts loading it. */
  func pressTarget(at point: CGPoint) -> (tile: String, item: String)? {
    let hit = tiles.first { view in
      guard !view.isHidden, let tile = view.tile, tile.zoom == true, tile.disabled != true else { return false }
      return view.cover.bounds.contains(view.cover.convert(point, from: self))
    }
    return hit?.tile.map { ($0.id, itemId) }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    guard let browse = content?.browse else { return }
    let insets = BrowseMetrics.gridInsets(browse)
    let height = contentView.bounds.height - insets.top - insets.bottom
    let gap = browse.gap.map { CGFloat($0) } ?? BrowseMetrics.tileGap
    let scale = max(1, traitCollection.displayScale)
    for (index, tile) in tiles.enumerated() where !tile.isHidden {
      // On a whole pixel: a gap of a fraction of a point would otherwise blur a cover's edges.
      let x = (CGFloat(index) * (size + gap) * scale).rounded() / scale
      tile.frame = CGRect(x: x, y: insets.top, width: size, height: max(0, height))
    }
  }

  override func preferredLayoutAttributesFitting(_ layoutAttributes: UICollectionViewLayoutAttributes) -> UICollectionViewLayoutAttributes {
    guard let browse = content?.browse else { return layoutAttributes }
    let attributes = layoutAttributes.copy() as! UICollectionViewLayoutAttributes
    attributes.size.height = BrowseMetrics.gridRowHeight(browse, category: category)
    return attributes
  }
}

/**
 * A collection as a list row (`RowButton`): its cover, title (two lines, three from XXXL on) and
 * subtitle, then a chevron, or with a menu its ⋯ (a long press on the row opens the same menu).
 * A separator under it starts where the titles do, in the theme's separator colour, which
 * Increase Contrast strengthens.
 */
final class CollectionRowCell: UICollectionViewCell {
  weak var delegate: BrowseCellDelegate? {
    didSet { menu.delegate = delegate }
  }
  private(set) var itemId = ""
  private(set) var content: ItemContent?
  private let button = BrowsePressControl()
  let cover = CollectionCoverView()
  private lazy var titles = CollectionTitles(in: button)
  private let chevron = UIImageView()
  private let menuButton = RowMenuButton(size: 19)
  private let separator = UIView()
  private let menu = TileMenuInteraction()
  private var interaction: UIContextMenuInteraction?
  private var category = UIContentSizeCategory.large
  private var size: CGFloat = 0
  private var colorsId: UUID?
  private var configured = false

  override func prepareForReuse() {
    super.prepareForReuse()
    configured = false
  }

  override init(frame: CGRect) {
    super.init(frame: frame)
    contentView.addSubview(button)
    button.addSubview(cover)
    _ = titles
    button.addSubview(chevron)
    button.dims = [cover, titles.title, titles.subtitle, titles.pin, chevron]
    contentView.addSubview(menuButton)
    menuButton.showsMenuAsPrimaryAction = true
    menuButton.preferredMenuElementOrder = .fixed
    contentView.addSubview(separator)
    menu.preview = button
    button.onTap = { [weak self] in
      guard let self, let row = self.content?.browse?.row else { return }
      self.delegate?.browseOpen(row.id, in: self.itemId)
    }
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

  func configure(id: String, content: ItemContent?, colors: ListColors, category: UIContentSizeCategory) {
    if configured, id == itemId, content == self.content, colorsId == colors.id, category == self.category { return }
    configured = true
    itemId = id
    self.content = content
    self.category = category
    self.colorsId = colors.id
    guard let row = content?.browse?.row else {
      contentView.isHidden = true
      cover.clear()
      return
    }
    contentView.isHidden = false
    size = CGFloat(content?.browse?.size ?? 50)
    cover.configure(row.cover, size: size, colors: colors, dim: row.dim == true)
    let songSized = size == SongRowLayout.cover
    titles.configure(row, colors: colors, category: category, titleLines: BrowseMetrics.rowTitleLines(category),
                     subtitleLines: BrowseMetrics.rowSubtitleLines(category), songSized: songSized)
    button.accessibilityLabel = row.label ?? row.title
    // An earlier search's results, faded while the next load, take no touches.
    button.isEnabled = row.disabled != true
    menuButton.isEnabled = row.disabled != true
    menu.enabled = button.isEnabled
    separator.backgroundColor = colors.stroke
    let hasMenu = row.menu == true
    chevron.isHidden = hasMenu
    if !hasMenu {
      chevron.image = BrowseSymbols.tinted("chevron.right", pointSize: BrowseMetrics.chevronSize, color: colors.muted, colorId: colors.id)
    }
    menuButton.isHidden = !hasMenu
    menu.tileId = row.id
    if hasMenu {
      menuButton.set(symbol: "ellipsis", color: songSized ? colors.text : colors.muted)
      menuButton.accessibilityLabel = row.menuLabel ?? "More options for \(row.title)"
      // Asks for the row the cell shows as it opens, so a recycled cell keeps its menu.
      if menuButton.menu == nil {
        menuButton.menu = ListMenus.deferred(item: { [weak self] in self?.content?.browse?.row?.id ?? "" }, request: { [weak self] id, number in
          self?.delegate?.browseRequestMenu(id, number: number)
        }, select: { [weak self] id, entry in
          self?.delegate?.browse(id, didSelect: entry)
        })
      }
      if interaction == nil {
        let interaction = UIContextMenuInteraction(delegate: menu)
        button.addInteraction(interaction)
        self.interaction = interaction
      }
    } else if let interaction {
      button.removeInteraction(interaction)
      self.interaction = nil
    }
    setNeedsLayout()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    guard let row = content?.browse?.row else { return }
    let bounds = contentView.bounds
    let songSized = size == SongRowLayout.cover
    let thickness = songSized ? SongRowLayout.separatorHeight : BrowseMetrics.hairline
    let height = songSized ? bounds.height : bounds.height - thickness
    let hasMenu = row.menu == true
    let buttonWidth = bounds.width - (hasMenu ? BrowseMetrics.rowMenuWidth : 0)
    button.frame = CGRect(x: 0, y: 0, width: buttonWidth, height: height)
    menuButton.frame = CGRect(x: buttonWidth, y: (height - 44) / 2, width: BrowseMetrics.rowMenuWidth, height: 44)
    cover.frame = CGRect(x: 0, y: (height - size) / 2, width: size, height: size)
    let textWidth = BrowseMetrics.rowTextWidth(row, size: size, width: bounds.width)
    let text = BrowseMetrics.rowText(row, size: size, width: textWidth, category: category)
    let textHeight = text.title + text.spacing + text.subtitle
    titles.layout(at: CGPoint(x: size + BrowseMetrics.rowSpacing, y: (height - textHeight) / 2), width: textWidth,
                  titleHeight: text.title, subtitleHeight: text.subtitle, spacing: text.spacing)
    if let image = chevron.image, !chevron.isHidden {
      chevron.frame = CGRect(x: buttonWidth - image.size.width, y: (height - image.size.height) / 2, width: image.size.width, height: image.size.height)
    }
    let start = size + BrowseMetrics.rowSpacing
    separator.frame = CGRect(x: start, y: bounds.height - thickness, width: bounds.width - start, height: thickness)
  }

  /** This row's collection, when `point` is on its cover and it opens a page. */
  func pressTarget(at point: CGPoint) -> (tile: String, item: String)? {
    guard let row = content?.browse?.row, row.zoom == true, row.disabled != true, cover.bounds.contains(cover.convert(point, from: self)) else { return nil }
    return (row.id, itemId)
  }

  override func preferredLayoutAttributesFitting(_ layoutAttributes: UICollectionViewLayoutAttributes) -> UICollectionViewLayoutAttributes {
    let attributes = layoutAttributes.copy() as! UICollectionViewLayoutAttributes
    if let browse = content?.browse, let row = browse.row {
      attributes.size.height = BrowseMetrics.rowHeight(row, size: CGFloat(browse.size ?? 50), width: attributes.size.width, category: category)
    } else {
      attributes.size.height = BrowseMetrics.defaultCollectionRowHeight(size: size > 0 ? size : 50, category: category)
    }
    return attributes
  }
}

/**
 * A row's ⋯, drawn as `SymbolButton` draws it, whose menu grows out of the glyph, as SwiftUI's
 * `Menu` grew the row's out of its label, rather than out of the whole 44 point button.
 */
final class RowMenuButton: UIButton {
  private let pointSize: CGFloat
  private var symbol: String?
  private var color: UIColor?

  init(size: CGFloat) {
    pointSize = size
    super.init(frame: .zero)
    adjustsImageWhenHighlighted = false
    tintAdjustmentMode = .normal
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

  func set(symbol: String, color: UIColor) {
    guard symbol != self.symbol || color !== self.color else { return }
    self.symbol = symbol
    self.color = color
    let image = UIImage(systemName: symbol, withConfiguration: UIImage.SymbolConfiguration(pointSize: pointSize))
    setImage(image?.withTintColor(color, renderingMode: .alwaysOriginal), for: .normal)
  }

  override var isHighlighted: Bool {
    didSet { imageView?.alpha = isHighlighted ? 0.55 : 1 }
  }

  override func contextMenuInteraction(_ interaction: UIContextMenuInteraction, configuration: UIContextMenuConfiguration,
                                       highlightPreviewForItemWithIdentifier identifier: any NSCopying) -> UITargetedPreview? {
    guard let imageView, imageView.window != nil, imageView.bounds.width > 0 else {
      return super.contextMenuInteraction(interaction, configuration: configuration, highlightPreviewForItemWithIdentifier: identifier)
    }
    let parameters = UIPreviewParameters()
    parameters.backgroundColor = .clear
    return UITargetedPreview(view: imageView, parameters: parameters)
  }
}

/** A section's title: Title 2, bold, with "See All" in the secondary colour at the end when the section leads somewhere. */
final class BrowseTitleCell: UICollectionViewCell {
  weak var delegate: BrowseCellDelegate?
  private(set) var itemId = ""
  private(set) var content: ItemContent?
  private let titleLabel = UILabel()
  private let detailLabel = UILabel()
  private let action = BrowsePressControl()
  private let actionLabel = UILabel()
  private let actionIcon = UIImageView()
  private var category = UIContentSizeCategory.large
  private var colorsId: UUID?
  private var configured = false

  override func prepareForReuse() {
    super.prepareForReuse()
    configured = false
  }

  override init(frame: CGRect) {
    super.init(frame: frame)
    titleLabel.accessibilityTraits = .header
    // A long title wraps, as `SectionTitle`'s did.
    titleLabel.numberOfLines = 0
    titleLabel.lineBreakStrategy = []
    contentView.addSubview(titleLabel)
    contentView.addSubview(detailLabel)
    contentView.addSubview(action)
    action.addSubview(actionLabel)
    action.addSubview(actionIcon)
    actionLabel.isUserInteractionEnabled = false
    actionIcon.isUserInteractionEnabled = false
    action.dims = [actionLabel, actionIcon]
    action.onTap = { [weak self] in
      guard let self else { return }
      self.delegate?.browseAction(self.itemId)
    }
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

  func configure(id: String, content: ItemContent?, colors: ListColors, category: UIContentSizeCategory) {
    if configured, id == itemId, content == self.content, colorsId == colors.id, category == self.category { return }
    configured = true
    itemId = id
    self.content = content
    self.category = category
    self.colorsId = colors.id
    let browse = content?.browse
    titleLabel.attributedText = BrowseMetrics.sectionTitle(browse?.title ?? "", color: colors.text, category: category)
    detailLabel.isHidden = browse?.detail == nil
    detailLabel.font = BrowseMetrics.sectionDetailFont(category)
    detailLabel.textColor = colors.quiet
    detailLabel.text = browse?.detail
    if let spec = browse?.action {
      action.isHidden = false
      action.accessibilityLabel = spec.label
      actionLabel.font = BrowseMetrics.actionFont(category)
      actionLabel.textColor = colors.muted
      actionLabel.text = spec.title
      actionIcon.image = spec.icon.flatMap {
        UIImage(systemName: $0, withConfiguration: UIImage.SymbolConfiguration(font: BrowseMetrics.actionFont(category), scale: .small))?.withTintColor(colors.muted, renderingMode: .alwaysOriginal)
      }
    } else {
      action.isHidden = true
    }
    setNeedsLayout()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    guard let browse = content?.browse else { return }
    let bounds = contentView.bounds
    let top = CGFloat(browse.top ?? 0)
    let title = browse.title ?? ""
    let font = BrowseMetrics.sectionFont(category)
    let height = BrowseMetrics.sectionTitleHeight(title, width: bounds.width, category: category)
    let titleWidth = BrowseMetrics.textWidth(title, font: font, kern: BrowseMetrics.sectionKern)
    titleLabel.frame = CGRect(x: 0, y: top, width: min(titleWidth, bounds.width), height: height)
    guard let spec = browse.action else {
      if let detail = browse.detail {
        let size = BrowseMetrics.sectionDetailSize(detail, category: category)
        if BrowseMetrics.sectionTitleFits(browse, beside: size.width, width: bounds.width, category: category) {
          // On the title's baseline, 10 after it.
          detailLabel.frame = CGRect(x: titleWidth + 10, y: top + font.ascender - detailLabel.font.ascender, width: size.width, height: size.height)
        } else {
          detailLabel.frame = CGRect(x: 0, y: top + height + 2, width: min(size.width, bounds.width), height: size.height)
        }
      }
      return
    }
    let actionWidth = BrowseMetrics.actionWidth(spec, category: category)
    if BrowseMetrics.sectionTitleFits(browse, beside: actionWidth, width: bounds.width, category: category) {
      // Keep the whole target inside the cell even at the smallest text sizes.
      let y = max(0, min(titleLabel.frame.midY - 22, bounds.height - 44))
      action.frame = CGRect(x: bounds.width - actionWidth, y: y, width: actionWidth, height: 44)
    } else {
      // The title across the width, in as many lines as it takes, and the button under it.
      action.frame = CGRect(x: 0, y: top + height + 2, width: actionWidth, height: 44)
    }
    let label = ceil(actionLabel.sizeThatFits(CGSize(width: CGFloat.greatestFiniteMagnitude, height: 44)).width)
    let icon = actionIcon.image?.size ?? .zero
    let contentWidth = label + (icon.width > 0 ? 6 + icon.width : 0)
    let x = (actionWidth - contentWidth) / 2
    actionLabel.frame = CGRect(x: x, y: 0, width: label, height: 44)
    actionIcon.frame = CGRect(x: x + label + 6, y: (44 - icon.height) / 2, width: icon.width, height: icon.height)
  }

  override func preferredLayoutAttributesFitting(_ layoutAttributes: UICollectionViewLayoutAttributes) -> UICollectionViewLayoutAttributes {
    guard let browse = content?.browse else { return layoutAttributes }
    let attributes = layoutAttributes.copy() as! UICollectionViewLayoutAttributes
    attributes.size.height = BrowseMetrics.sectionHeight(browse, width: attributes.size.width, category: category)
    return attributes
  }
}

/** A rail's own scroll: a drag that starts on a tile still scrolls. */
final class RailCollectionView: UICollectionView {
  override func touchesShouldCancel(in view: UIView) -> Bool { true }
}

/** A tile in a rail. */
final class RailTileCell: UICollectionViewCell {
  let tile = TileView()

  override init(frame: CGRect) {
    super.init(frame: frame)
    clipsToBounds = false
    contentView.clipsToBounds = false
    contentView.addSubview(tile)
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

  override func layoutSubviews() {
    super.layoutSubviews()
    tile.frame = contentView.bounds
  }

  override func preferredLayoutAttributesFitting(_ layoutAttributes: UICollectionViewLayoutAttributes) -> UICollectionViewLayoutAttributes {
    layoutAttributes
  }
}

/**
 * A rail (`CollectionRail`): tiles in a row that scrolls sideways, from the page's gutter, a
 * collection view of its own inside the list's cell. It keeps where it was scrolled to while its
 * cell shows another rail and comes back to it.
 */
final class RailCell: UICollectionViewCell, UICollectionViewDataSource, UICollectionViewDelegate, UICollectionViewDataSourcePrefetching {
  weak var delegate: BrowseCellDelegate?
  private(set) var itemId = ""
  private(set) var content: ItemContent?
  private let layout = UICollectionViewFlowLayout()
  private let rail: RailCollectionView
  private var tiles: [TileSpec] = []
  private var size: CGFloat = 0
  private var colors: ListColors?
  private var category = UIContentSizeCategory.large
  private var prefetches: [String: ListArtworkOperation] = [:]
  /** Saved offset waiting for `rail` to receive a non-zero width before clamping and applying. */
  private var pendingOffset: CGFloat?
  /** The page's gutter, before the first tile and after the last. */
  static let gutter: CGFloat = 22

  override init(frame: CGRect) {
    layout.scrollDirection = .horizontal
    layout.minimumLineSpacing = BrowseMetrics.tileGap
    layout.minimumInteritemSpacing = 0
    layout.sectionInset = UIEdgeInsets(top: 0, left: Self.gutter, bottom: 0, right: Self.gutter)
    rail = RailCollectionView(frame: .zero, collectionViewLayout: layout)
    super.init(frame: frame)
    rail.backgroundColor = .clear
    // A tile taller than the rail (further along than it was measured over) draws past its bottom.
    rail.clipsToBounds = false
    clipsToBounds = false
    contentView.clipsToBounds = false
    rail.showsHorizontalScrollIndicator = false
    rail.alwaysBounceHorizontal = true
    rail.contentInsetAdjustmentBehavior = .never
    rail.dataSource = self
    rail.delegate = self
    rail.prefetchDataSource = self
    rail.register(RailTileCell.self, forCellWithReuseIdentifier: "tile")
    contentView.addSubview(rail)
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

  deinit {
    prefetches.values.forEach { $0.cancel() }
  }

  func configure(id: String, content: ItemContent?, colors: ListColors, category: UIContentSizeCategory) {
    let sameRail = id == itemId
    if !sameRail { stopAndSaveOffset() }
    itemId = id
    self.content = content
    let next = content?.browse?.tiles ?? []
    let nextSize = CGFloat(content?.browse?.size ?? 131)
    // Another rail's tiles name this one's row, even where the tiles are the same.
    let changed = !sameRail || next != tiles || nextSize != size || category != self.category || colors.id != self.colors?.id
    tiles = next
    size = nextSize
    self.colors = colors
    self.category = category
    if rail.frame != contentView.bounds { rail.frame = contentView.bounds }
    if changed {
      updateItemSize()
      rail.reloadData()
    }
    if !sameRail {
      let saved = delegate?.railOffsets[id] ?? 0
      if rail.bounds.width > 0 {
        pendingOffset = nil
        rail.layoutIfNeeded()
        let clamped = clampedOffset(saved)
        rail.contentOffset = CGPoint(x: clamped, y: 0)
        if abs(clamped - saved) > 0.5 { saveOffset() }
      } else {
        pendingOffset = saved
      }
    } else if changed {
      clampOffsetIfNeeded()
    }
  }

  private func clampedOffset(_ x: CGFloat) -> CGFloat {
    let minX = -rail.adjustedContentInset.left
    let maxX = max(minX, rail.contentSize.width - rail.bounds.width + rail.adjustedContentInset.right)
    return min(max(minX, x), maxX)
  }

  private func clampOffsetIfNeeded() {
    guard rail.bounds.width > 0, !rail.isDragging, !rail.isTracking, !rail.isDecelerating else { return }
    rail.layoutIfNeeded()
    let clamped = clampedOffset(rail.contentOffset.x)
    if abs(clamped - rail.contentOffset.x) > 0.5 {
      rail.contentOffset = CGPoint(x: clamped, y: 0)
      saveOffset()
    }
  }

  private func saveOffset() {
    guard !itemId.isEmpty, pendingOffset == nil else { return }
    let x = rail.bounds.width > 0 ? clampedOffset(rail.contentOffset.x) : max(0, rail.contentOffset.x)
    delegate?.railOffsets[itemId] = x
  }

  /** Stops a rail still moving (its deceleration would go on under the next rail) and keeps where it is. */
  private func stopAndSaveOffset() {
    if rail.isDecelerating || rail.isDragging { rail.setContentOffset(rail.contentOffset, animated: false) }
    saveOffset()
  }

  override func prepareForReuse() {
    super.prepareForReuse()
    stopAndSaveOffset()
    pendingOffset = nil
    prefetches.values.forEach { $0.cancel() }
    prefetches.removeAll()
  }

  /** The cover of `tile`, when it is on screen in this rail. */
  func cover(of tile: String) -> UIView? {
    for case let cell as RailTileCell in rail.visibleCells where cell.tile.tile?.id == tile { return cell.tile.cover }
    return nil
  }

  /** The tile whose cover is at `point`, if it opens a page. */
  func pressTarget(at point: CGPoint) -> (tile: String, item: String)? {
    guard !rail.isDecelerating, let indexPath = rail.indexPathForItem(at: rail.convert(point, from: self)),
          let cell = rail.cellForItem(at: indexPath) as? RailTileCell, let tile = cell.tile.tile, tile.zoom == true, tile.disabled != true,
          cell.tile.cover.bounds.contains(cell.tile.cover.convert(point, from: self)) else { return nil }
    return (tile.id, itemId)
  }

  /** The tiles on screen, for a scenario to aim at. */
  var visibleTiles: [TileView] {
    rail.visibleCells.compactMap { ($0 as? RailTileCell)?.tile }
  }

  /** The rail's height (`railHeight`), for its width: a taller tile's titles draw past the cell's bottom. */
  private func updateItemSize() {
    let width = contentView.bounds.width > 0 ? contentView.bounds.width : UIScreen.main.bounds.width
    let next = CGSize(width: size, height: BrowseMetrics.railHeight(content?.browse ?? BrowseContent(), width: width, category: category))
    if layout.itemSize != next { layout.itemSize = next }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    let resized = rail.frame != contentView.bounds
    if resized {
      rail.frame = contentView.bounds
      // Wider (an iPad's window resized), the rail measures more tiles for its height.
      updateItemSize()
    }
    if let saved = pendingOffset, rail.bounds.width > 0 {
      pendingOffset = nil
      rail.layoutIfNeeded()
      let clamped = clampedOffset(saved)
      rail.contentOffset = CGPoint(x: clamped, y: 0)
      if abs(clamped - saved) > 0.5 { saveOffset() }
    } else if resized {
      clampOffsetIfNeeded()
    }
  }

  func collectionView(_ collectionView: UICollectionView, numberOfItemsInSection section: Int) -> Int {
    tiles.count
  }

  func collectionView(_ collectionView: UICollectionView, cellForItemAt indexPath: IndexPath) -> UICollectionViewCell {
    let cell = collectionView.dequeueReusableCell(withReuseIdentifier: "tile", for: indexPath)
    if let cell = cell as? RailTileCell, indexPath.item < tiles.count, let colors {
      cell.tile.delegate = delegate
      cell.tile.configure(tiles[indexPath.item], size: size, item: itemId, colors: colors, category: category)
    }
    return cell
  }

  func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) { saveOffset() }
  func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate decelerate: Bool) {
    if !decelerate { saveOffset() }
  }

  func collectionView(_ collectionView: UICollectionView, prefetchItemsAt indexPaths: [IndexPath]) {
    for indexPath in indexPaths where indexPath.item < tiles.count {
      for cover in tiles[indexPath.item].cover.covers ?? [] {
        let key = ListArtwork.key(cover)
        guard prefetches[key] == nil, ListArtwork.memoryImage(cover) == nil else { continue }
        prefetches[key] = ListArtwork.load(cover) { [weak self] _, _ in self?.prefetches.removeValue(forKey: key) }
      }
    }
  }

  func collectionView(_ collectionView: UICollectionView, cancelPrefetchingForItemsAt indexPaths: [IndexPath]) {
    for indexPath in indexPaths where indexPath.item < tiles.count {
      for cover in tiles[indexPath.item].cover.covers ?? [] {
        prefetches.removeValue(forKey: ListArtwork.key(cover))?.cancel()
      }
    }
  }

  override func preferredLayoutAttributesFitting(_ layoutAttributes: UICollectionViewLayoutAttributes) -> UICollectionViewLayoutAttributes {
    guard let browse = content?.browse else { return layoutAttributes }
    let attributes = layoutAttributes.copy() as! UICollectionViewLayoutAttributes
    attributes.size.height = BrowseMetrics.railHeight(browse, width: attributes.size.width, category: category)
    return attributes
  }
}
/** A line of text under the row before it, two lines at most: what in a song a search matched. */
final class BrowseNoteCell: UICollectionViewCell {
  private(set) var itemId = ""
  private(set) var content: ItemContent?
  private var category = UIContentSizeCategory.large
  private let label = UILabel()

  override init(frame: CGRect) {
    super.init(frame: frame)
    label.numberOfLines = 2
    label.lineBreakMode = .byTruncatingTail
    contentView.addSubview(label)
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

  func configure(id: String, content: ItemContent?, colors: ListColors, category: UIContentSizeCategory) {
    itemId = id
    self.content = content
    self.category = category
    label.font = BrowseMetrics.noteFont(category)
    label.textColor = colors.muted
    label.text = content?.browse?.detail
    setNeedsLayout()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    let bounds = contentView.bounds
    let height = label.sizeThatFits(CGSize(width: bounds.width, height: .greatestFiniteMagnitude)).height
    label.frame = CGRect(x: 0, y: 0, width: bounds.width, height: min(ceil(height), max(0, bounds.height - BrowseMetrics.noteGap)))
  }

  override func preferredLayoutAttributesFitting(_ layoutAttributes: UICollectionViewLayoutAttributes) -> UICollectionViewLayoutAttributes {
    guard let browse = content?.browse else { return layoutAttributes }
    let attributes = layoutAttributes.copy() as! UICollectionViewLayoutAttributes
    attributes.size.height = BrowseMetrics.noteHeight(browse, width: attributes.size.width, category: category)
    return attributes
  }
}
#endif
