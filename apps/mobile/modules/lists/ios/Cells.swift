#if os(iOS)
import UIKit

/** What a cell sends back to the list: actions only, by item id. */
protocol ListCellDelegate: AnyObject {
  func cellDidPlay(_ id: String)
  func cell(_ id: String, didSelect entry: String)
  func cell(_ id: String, requestMenu menu: String, number: Int)
  func cellDidHeart(_ id: String)
  func cellDidStatusAction(_ id: String)
  /** The row was picked up by its reorder handle, or put down. */
  func cell(_ id: String, reordering: Bool)
  /** "Continue from here" on a song row. */
  func cellDidContinue(_ id: String)
  /** A swipe action, chosen through VoiceOver's actions. */
  func cell(_ id: String, didSwipe action: String)
}

/**
 * Cuts the top `clipTop` points off a cell, for a row going under a pinned heading that has no
 * background. A mask only while the row is partly under it; touches there go to what is above.
 */
private func applyClip(_ clipTop: CGFloat, to view: UIView) {
  guard clipTop > 0 else {
    view.layer.mask = nil
    return
  }
  let mask = view.layer.mask ?? {
    let layer = CALayer()
    layer.backgroundColor = UIColor.black.cgColor
    view.layer.mask = layer
    return layer
  }()
  CATransaction.begin()
  CATransaction.setDisableActions(true)
  // Wide of the cell, so a lifted row's shadow is not cut at its sides.
  mask.frame = CGRect(x: -64, y: clipTop, width: view.bounds.width + 128, height: max(0, view.bounds.height - clipTop + 64))
  CATransaction.commit()
}

/** A button that runs on a tap and dims while pressed, as SwiftUI's plain button style does. */
final class PressArea: UIControl {
  var onTap: (() -> Void)?
  var dims: [UIView] = []

  override init(frame: CGRect) {
    super.init(frame: frame)
    addTarget(self, action: #selector(tapped), for: .touchUpInside)
    isAccessibilityElement = true
    accessibilityTraits = .button
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

  override var isHighlighted: Bool {
    didSet {
      guard isHighlighted != oldValue else { return }
      for view in dims { view.alpha = isHighlighted ? 0.55 : 1 }
    }
  }

  @objc private func tapped() { onTap?() }

  override func accessibilityActivate() -> Bool {
    onTap?()
    return true
  }
}

/**
 * An SF Symbol button, as the app's `IconButton` draws one in SwiftUI (`Image` at a font size,
 * in a 44 pt frame). A plain image rather than a `UIButton.Configuration`, whose symbol came out a
 * quarter larger than SwiftUI's at the same point size.
 */
final class SymbolButton: UIButton {
  private let pointSize: CGFloat
  private var symbol: String?
  private var color: UIColor?

  init(size: CGFloat) {
    pointSize = size
    super.init(frame: .zero)
    adjustsImageWhenHighlighted = false
    // No tint change while a menu shows, as SwiftUI's buttons keep their colour.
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
}

/** A song of the queue: cover, title and detail as a button that plays it, and its ⋯ menu. */
final class QueueRowCell: UICollectionViewListCell {
  static let reuseId = "queue"

  weak var delegate: ListCellDelegate?
  private(set) var itemId = ""
  private let cover = ArtworkView(radius: 5, iconPoints: max(14, ListMetrics.rowCover * 0.34))
  private let titleLabel = UILabel()
  private let detailLabel = UILabel()
  private let song = PressArea()
  private let menuButton = SymbolButton(size: 19)
  private var clipTop: CGFloat = 0
  private(set) var content: ItemContent?
  private var category = UIContentSizeCategory.large

  override init(frame: CGRect) {
    super.init(frame: frame)
    backgroundConfiguration = .clear()
    preservesSuperviewLayoutMargins = false
    insetsLayoutMarginsFromSafeArea = false
    directionalLayoutMargins = .zero
    song.addSubview(cover)
    song.addSubview(titleLabel)
    song.addSubview(detailLabel)
    song.dims = [cover, titleLabel, detailLabel]
    cover.isUserInteractionEnabled = false
    titleLabel.isUserInteractionEnabled = false
    detailLabel.isUserInteractionEnabled = false
    contentView.addSubview(song)
    contentView.addSubview(menuButton)
    menuButton.showsMenuAsPrimaryAction = true
    menuButton.preferredMenuElementOrder = .fixed
    song.onTap = { [weak self] in
      guard let self else { return }
      self.delegate?.cellDidPlay(self.itemId)
    }
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

  func configure(id: String, content: ItemContent?, colors: ListColors, reorders: Bool, category: UIContentSizeCategory) {
    itemId = id
    self.content = content
    self.category = category
    let wraps = ListMetrics.rowWraps(category)
    titleLabel.font = ListMetrics.font(.body, category)
    detailLabel.font = ListMetrics.font(.subheadline, category)
    titleLabel.numberOfLines = wraps ? 0 : 1
    detailLabel.numberOfLines = wraps ? 0 : 1
    titleLabel.text = content?.title ?? ""
    titleLabel.textColor = colors.title(content?.titleTone)
    detailLabel.text = content?.detail ?? ""
    detailLabel.textColor = colors.detail(content?.detailTone)
    detailLabel.isHidden = (content?.detail ?? "").isEmpty
    cover.apply(colors: colors)
    cover.alpha = content?.faded == true ? colors.fadedOpacity : 1
    cover.setCover(content?.cover)
    song.accessibilityLabel = content?.label
    song.accessibilityCustomActions = (content?.actions ?? []).map { action in
      UIAccessibilityCustomAction(name: action.title) { [weak self] _ in
        self?.delegate?.cell(id, didSelect: action.id)
        return self != nil
      }
    }
    if content?.menu == true {
      menuButton.isHidden = false
      menuButton.set(symbol: "ellipsis", color: colors.muted)
      menuButton.accessibilityLabel = content?.menuLabel
      if menuButton.menu == nil {
        // The menu asks for the row the cell shows when it opens, so a recycled cell keeps its menu.
        menuButton.menu = ListMenus.deferred(item: { [weak self] in self?.itemId ?? "" }, request: { [weak self] id, number in
          self?.delegate?.cell(id, requestMenu: "row", number: number)
        }, select: { [weak self] id, entry in
          self?.delegate?.cell(id, didSelect: entry)
        })
      }
    } else {
      menuButton.isHidden = true
    }
    // Up next and the suggestions show the system's reorder handle, as Apple Music's queue does,
    // where SwiftUI's List put it: 16 pt further in than a UIKit list cell does, 8 of them the
    // room the layout leaves after the row (`PinnedListLayout.handleMargin`), 8 a margin here.
    if accessories.isEmpty == reorders {
      accessories = reorders ? [.reorder(displayed: .always)] : []
      directionalLayoutMargins.trailing = reorders ? PinnedListLayout.handleMargin : 0
    }
    setNeedsLayout()
  }


  /** Picked up by a press and hold on the row (the handle's drag is the system's own). */
  var carried = false {
    didSet { if carried != oldValue { setNeedsUpdateConfiguration() } }
  }

  private var reordering = false

  override func updateConfiguration(using state: UICellConfigurationState) {
    super.updateConfiguration(using: state)
    if state.isReordering != reordering {
      reordering = state.isReordering
      delegate?.cell(itemId, reordering: reordering)
    }
    // A row picked up to move is drawn on the system's lifted background, as SwiftUI's List draws it.
    var lifted = state
    if carried { lifted.isReordering = true }
    let isCarried = lifted.isReordering || state.cellDragState != .none
    guard isCarried else {
      backgroundConfiguration = .clear()
      return
    }
    var background = UIBackgroundConfiguration.listPlainCell().updated(for: lifted)
    // Across the room the layout leaves after the handle (`PinnedListLayout.handleMargin`), as SwiftUI's row is.
    background.backgroundInsets.trailing = -PinnedListLayout.handleMargin
    backgroundConfiguration = background
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    let bounds = contentView.bounds
    let menu = ListMetrics.rowMenuWidth
    menuButton.frame = CGRect(x: bounds.width - menu, y: (bounds.height - 44) / 2, width: menu, height: 44)
    let songWidth = bounds.width - (menuButton.isHidden ? 0 : menu)
    song.frame = CGRect(x: 0, y: 0, width: songWidth, height: bounds.height)
    let size = ListMetrics.rowCover
    cover.frame = CGRect(x: 0, y: ((bounds.height - size) / 2).rounded(), width: size, height: size)
    let textX = ListMetrics.rowTextLead
    let textWidth = max(0, songWidth - textX - ListMetrics.rowTextTrail)
    // One line each, but at accessibility sizes, where they wrap and are measured.
    let wraps = titleLabel.numberOfLines == 0
    let fits = CGSize(width: textWidth, height: .greatestFiniteMagnitude)
    let titleHeight = wraps ? ceil(titleLabel.sizeThatFits(fits).height) : ListMetrics.lineHeight(titleLabel.font)
    let detailHeight = detailLabel.isHidden ? 0 : wraps ? ceil(detailLabel.sizeThatFits(fits).height) : ListMetrics.lineHeight(detailLabel.font)
    let total = titleHeight + (detailLabel.isHidden ? 0 : 2 + detailHeight)
    var y = ((bounds.height - total) / 2).rounded()
    titleLabel.frame = CGRect(x: textX, y: y, width: textWidth, height: titleHeight)
    y += titleHeight + 2
    detailLabel.frame = CGRect(x: textX, y: y, width: textWidth, height: detailHeight)
    applyClip(clipTop, to: self)
  }

  override func apply(_ layoutAttributes: UICollectionViewLayoutAttributes) {
    super.apply(layoutAttributes)
    clipTop = (layoutAttributes as? ListLayoutAttributes)?.clipTop ?? 0
    applyClip(clipTop, to: self)
  }

  override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
    point.y >= clipTop && super.point(inside: point, with: event)
  }

  override func preferredLayoutAttributesFitting(_ layoutAttributes: UICollectionViewLayoutAttributes) -> UICollectionViewLayoutAttributes {
    // The layout knows every row's height already.
    layoutAttributes
  }

  override func prepareForReuse() {
    super.prepareForReuse()
    clipTop = 0
    layer.mask = nil
    if reordering {
      reordering = false
      delegate?.cell(itemId, reordering: false)
    }
  }
}

/** The song playing, at the top of the queue: its artwork, title and artist, heart and ⋯ menu. */
final class NowPlayingCell: UICollectionViewCell {
  static let reuseId = "nowPlaying"

  weak var delegate: ListCellDelegate?
  private(set) var itemId = ""
  private let artwork = ArtworkView(radius: 9, iconPoints: 22)
  private let titleLabel = UILabel()
  private let detailLabel = UILabel()
  /** The title and artist open a menu of where they lead (the album, each artist). */
  private let linksButton = UIButton(type: .custom)
  private let statusButton = UIButton(type: .system)
  private let heartButton = SymbolButton(size: 20)
  private let menuButton = SymbolButton(size: 19)
  private(set) var content: ItemContent?
  private var category = UIContentSizeCategory.large

  var artworkHidden = false {
    didSet { artwork.imageHidden = artworkHidden }
  }

  override init(frame: CGRect) {
    super.init(frame: frame)
    contentView.addSubview(artwork)
    contentView.addSubview(titleLabel)
    contentView.addSubview(detailLabel)
    contentView.addSubview(linksButton)
    contentView.addSubview(statusButton)
    contentView.addSubview(heartButton)
    contentView.addSubview(menuButton)
    titleLabel.isAccessibilityElement = false
    detailLabel.isAccessibilityElement = false
    linksButton.showsMenuAsPrimaryAction = true
    linksButton.preferredMenuElementOrder = .fixed
    menuButton.showsMenuAsPrimaryAction = true
    menuButton.preferredMenuElementOrder = .fixed
    heartButton.addAction(UIAction { [weak self] _ in
      guard let self else { return }
      self.delegate?.cellDidHeart(self.itemId)
    }, for: .primaryActionTriggered)
    statusButton.addAction(UIAction { [weak self] _ in
      guard let self else { return }
      self.delegate?.cellDidStatusAction(self.itemId)
    }, for: .primaryActionTriggered)
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

  func configure(id: String, content: ItemContent?, colors: ListColors, category: UIContentSizeCategory) {
    let changedItem = id != itemId
    itemId = id
    self.content = content
    self.category = category
    artwork.apply(colors: colors)
    artwork.setCover(content?.cover)
    titleLabel.font = ListMetrics.nowTitleFont(category)
    titleLabel.textColor = colors.text
    titleLabel.text = content?.title ?? ""
    let status = content?.status
    detailLabel.font = ListMetrics.nowDetailFont(category, status: status != nil)
    detailLabel.textColor = status != nil ? colors.accent : colors.muted
    detailLabel.text = status ?? content?.detail ?? ""
    let label = content?.label ?? [content?.title, status ?? content?.detail].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: ", ")
    if content?.links == true {
      linksButton.isHidden = false
      linksButton.isAccessibilityElement = true
      linksButton.accessibilityLabel = label
      linksButton.accessibilityHint = content?.linksHint
      if changedItem || linksButton.menu == nil {
        linksButton.menu = ListMenus.deferred(item: { [weak self] in self?.itemId ?? "" }, request: { [weak self] id, number in
          self?.delegate?.cell(id, requestMenu: "links", number: number)
        }, select: { [weak self] id, entry in
          self?.delegate?.cell(id, didSelect: entry)
        })
      }
      titleLabel.isAccessibilityElement = false
      detailLabel.isAccessibilityElement = false
    } else {
      linksButton.isHidden = true
      titleLabel.isAccessibilityElement = true
      titleLabel.accessibilityLabel = label
    }
    if let action = content?.statusAction {
      statusButton.isHidden = false
      statusButton.setAttributedTitle(NSAttributedString(string: action, attributes: [
        .font: ListMetrics.pointFont(15, category, maxScale: 1.6, weight: .semibold), .foregroundColor: colors.accent,
      ]), for: .normal)
      statusButton.accessibilityLabel = action
    } else {
      statusButton.isHidden = true
    }
    if let heart = content?.heart {
      heartButton.isHidden = false
      heartButton.set(symbol: heart.icon, color: colors.heart(heart.tone))
      heartButton.accessibilityLabel = heart.label
      heartButton.accessibilityTraits = heart.selected ? [.button, .selected] : .button
    } else {
      heartButton.isHidden = true
    }
    if content?.menu == true {
      menuButton.isHidden = false
      menuButton.set(symbol: "ellipsis", color: colors.text)
      menuButton.accessibilityLabel = content?.menuLabel
      if changedItem || menuButton.menu == nil {
        menuButton.menu = ListMenus.deferred(item: { [weak self] in self?.itemId ?? "" }, request: { [weak self] id, number in
          self?.delegate?.cell(id, requestMenu: "row", number: number)
        }, select: { [weak self] id, entry in
          self?.delegate?.cell(id, didSelect: entry)
        })
      }
    } else {
      menuButton.isHidden = true
    }
    setNeedsLayout()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    let bounds = contentView.bounds
    let inset = ListMetrics.nowInset
    let size = ListMetrics.nowArtwork
    let top = ListMetrics.nowTop
    let rowHeight = bounds.height - top - ListMetrics.nowBottom
    artwork.frame = CGRect(x: inset, y: top, width: size, height: size)
    // Trailing buttons, 5 pt apart, each 44 pt square, centred on the lines.
    var trailing = bounds.width - inset
    let centre = top + rowHeight / 2
    for button in [menuButton, heartButton] where !button.isHidden {
      trailing -= 44
      button.frame = CGRect(x: trailing, y: centre - 22, width: 44, height: 44)
      trailing -= 5
    }
    if !statusButton.isHidden {
      let width = max(44, ceil(statusButton.intrinsicContentSize.width) + 16)
      trailing -= width
      statusButton.frame = CGRect(x: trailing, y: centre - 22, width: width, height: 44)
      trailing -= 5
    }
    let textX = inset + size + 12
    let textWidth = max(0, trailing - textX)
    let titleHeight = ListMetrics.lineHeight(titleLabel.font)
    let detailHeight = ListMetrics.lineHeight(detailLabel.font)
    let total = titleHeight + 2 + detailHeight
    let textY = (centre - total / 2).rounded()
    titleLabel.frame = CGRect(x: textX, y: textY, width: textWidth, height: titleHeight)
    detailLabel.frame = CGRect(x: textX, y: textY + titleHeight + 2, width: textWidth, height: detailHeight)
    linksButton.frame = CGRect(x: textX, y: top, width: textWidth, height: rowHeight)
  }

  override func preferredLayoutAttributesFitting(_ layoutAttributes: UICollectionViewLayoutAttributes) -> UICollectionViewLayoutAttributes {
    layoutAttributes
  }

  override var accessibilityElements: [Any]? {
    get {
      [linksButton.isHidden ? titleLabel : linksButton, statusButton, heartButton, menuButton].filter { !$0.isHidden }
    }
    set {}
  }
}

/** A section's heading: its title (with a symbol), a quieter line under it, and a text button at the end. */
final class HeadingView: UICollectionReusableView {
  weak var delegate: ListHeaderDelegate?
  private(set) var itemId = ""
  private let symbolView = UIImageView()
  private let titleLabel = UILabel()
  private let detailLabel = UILabel()
  private let actionButton = UIButton(type: .system)
  private(set) var content: ItemContent?

  override init(frame: CGRect) {
    super.init(frame: frame)
    addSubview(symbolView)
    addSubview(titleLabel)
    addSubview(detailLabel)
    addSubview(actionButton)
    titleLabel.accessibilityTraits = .header
    detailLabel.numberOfLines = 2
    symbolView.isAccessibilityElement = false
    actionButton.contentHorizontalAlignment = .center
    actionButton.addAction(UIAction { [weak self] _ in
      guard let self, let id = self.content?.action?.id else { return }
      self.delegate?.header(self.itemId, didAct: id)
    }, for: .primaryActionTriggered)
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

  func configure(id: String, content: ItemContent?, colors: ListColors, category: UIContentSizeCategory) {
    itemId = id
    self.content = content
    titleLabel.font = ListMetrics.font(.headline, category, limit: ListMetrics.headingLimit)
    titleLabel.textColor = colors.text
    titleLabel.text = content?.title
    detailLabel.font = ListMetrics.font(.footnote, category, limit: ListMetrics.headingLimit)
    detailLabel.textColor = colors.muted
    detailLabel.text = content?.detail
    detailLabel.isHidden = (content?.detail ?? "").isEmpty
    if let symbol = content?.symbol {
      symbolView.isHidden = false
      let tint = content?.symbolTone == "quiet" ? colors.quiet : colors.text
      symbolView.image = UIImage(systemName: symbol, withConfiguration: UIImage.SymbolConfiguration(pointSize: 16))?
        .withTintColor(tint, renderingMode: .alwaysOriginal)
    } else {
      symbolView.isHidden = true
    }
    if let action = content?.action {
      actionButton.isHidden = false
      actionButton.setAttributedTitle(NSAttributedString(string: action.label, attributes: [
        .font: ListMetrics.actionFont(category), .foregroundColor: colors.muted,
      ]), for: .normal)
      actionButton.accessibilityLabel = action.spoken ?? action.label
    } else {
      actionButton.isHidden = true
    }
    setNeedsLayout()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    let category = traitCollection.preferredContentSizeCategory
    var trailing = bounds.width
    if !actionButton.isHidden, let action = content?.action {
      let width = ListMetrics.actionWidth(action, category: category)
      actionButton.frame = CGRect(x: trailing - width, y: (bounds.height - 44) / 2, width: width, height: max(44, bounds.height > 44 ? 44 : bounds.height))
      trailing -= width
    }
    let titleHeight = ListMetrics.lineHeight(titleLabel.font)
    var x: CGFloat = 0
    if !symbolView.isHidden, let size = symbolView.image?.size {
      symbolView.frame = CGRect(x: 0, y: 0, width: size.width, height: size.height)
      x = size.width + 6
    }
    if detailLabel.isHidden {
      // A heading on its own is centred in its 44 pt, as History's is.
      let y = ((bounds.height - titleHeight) / 2).rounded()
      titleLabel.frame = CGRect(x: x, y: y, width: trailing - x, height: titleHeight)
    } else {
      let detailHeight = ceil(detailLabel.sizeThatFits(CGSize(width: trailing, height: .greatestFiniteMagnitude)).height)
      let total = titleHeight + 1 + detailHeight
      let y = max(10, ((bounds.height - total - 18) / 2).rounded() + 10)
      titleLabel.frame = CGRect(x: x, y: y, width: trailing - x, height: titleHeight)
      detailLabel.frame = CGRect(x: 0, y: y + titleHeight + 1, width: trailing, height: detailHeight)
    }
    if !symbolView.isHidden {
      symbolView.center = CGPoint(x: symbolView.frame.width / 2, y: titleLabel.frame.midY)
    }
  }
}

/** The row of toggles (Shuffle, Repeat, Autoplay): capsules a third of the width each, filled while on. */
final class TogglesView: UICollectionReusableView {
  weak var delegate: ListHeaderDelegate?
  private(set) var itemId = ""
  private var buttons: [CapsuleToggle] = []
  private var toggles: [ToggleSpec] = []
  private(set) var content: ItemContent?

  func configure(id: String, content: ItemContent?, colors: ListColors) {
    itemId = id
    self.content = content
    let toggles = content?.toggles ?? []
    if toggles.map(\.id) != self.toggles.map(\.id) {
      buttons.forEach { $0.removeFromSuperview() }
      buttons = toggles.map { toggle in
        let button = CapsuleToggle()
        button.addAction(UIAction { [weak self] _ in
          guard let self else { return }
          self.delegate?.header(self.itemId, didToggle: toggle.id)
        }, for: .touchUpInside)
        addSubview(button)
        return button
      }
    }
    self.toggles = toggles
    for (button, toggle) in zip(buttons, toggles) {
      button.set(symbol: toggle.symbol, fill: toggle.active ? colors.accent : colors.chip, color: toggle.active ? colors.onAccent : colors.text)
      button.accessibilityLabel = toggle.label
      button.accessibilityTraits = toggle.active ? [.button, .selected] : .button
    }
    setNeedsLayout()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    guard !buttons.isEmpty else { return }
    let spacing: CGFloat = 10
    let width = (bounds.width - spacing * CGFloat(buttons.count - 1)) / CGFloat(buttons.count)
    // 44 pt to touch, 36 pt drawn, 6 pt below the row; centred in the band.
    let top = ((bounds.height - 50) / 2).rounded()
    for (index, button) in buttons.enumerated() {
      button.frame = CGRect(x: CGFloat(index) * (width + spacing), y: top, width: width, height: 44)
    }
  }
}

/** One of the row of toggles: 44 pt to touch, a capsule 36 pt tall drawn inside it, filled while on. */
final class CapsuleToggle: UIControl {
  private let capsule = UIView()
  private let symbolView = UIImageView()

  override init(frame: CGRect) {
    super.init(frame: frame)
    capsule.isUserInteractionEnabled = false
    capsule.layer.cornerCurve = .continuous
    symbolView.contentMode = .center
    addSubview(capsule)
    capsule.addSubview(symbolView)
    isAccessibilityElement = true
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

  func set(symbol: String, fill: UIColor, color: UIColor) {
    capsule.backgroundColor = fill
    symbolView.image = UIImage(systemName: symbol, withConfiguration: UIImage.SymbolConfiguration(pointSize: 17))?
      .withTintColor(color, renderingMode: .alwaysOriginal)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    capsule.frame = bounds.insetBy(dx: 0, dy: 4)
    capsule.layer.cornerRadius = capsule.bounds.height / 2
    symbolView.frame = capsule.bounds
  }

  override var isHighlighted: Bool {
    didSet { capsule.alpha = isHighlighted ? 0.55 : 1 }
  }

  override func accessibilityActivate() -> Bool {
    sendActions(for: .touchUpInside)
    return true
  }
}

protocol ListHeaderDelegate: AnyObject {
  func header(_ id: String, didAct action: String)
  func header(_ id: String, didToggle toggle: String)
}
#endif
