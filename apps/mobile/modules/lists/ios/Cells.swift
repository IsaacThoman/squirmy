#if os(iOS)
import SwiftUI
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

/**
 * The song part of a queue row: a tap runs it. A tap recognizer on a plain view rather than a
 * control, as on a song row: a control under the finger keeps the list's press-and-hold menu from
 * opening, and a press that moves (a scroll, a swipe) does not tap.
 */
final class PressArea: UIView {
  var onTap: (() -> Void)?

  override init(frame: CGRect) {
    super.init(frame: frame)
    addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(tapped)))
    isAccessibilityElement = true
    accessibilityTraits = .button
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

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

/**
 * A song of the queue, as Apple Music's queue draws one: cover, title and detail as a button that
 * plays it, the same heart as a song row (outlined, or filled in the liked colour), and the
 * system's reorder handle. A swipe to the left reveals Remove, and a full swipe removes the song
 * at once; a press and hold opens the row's menu (`ListView`'s context menu), as the ⋯ did.
 */
final class QueueRowCell: UICollectionViewListCell, UIGestureRecognizerDelegate {
  static let reuseId = "queue"
  /** The swipe action's id, as `onAction`'s `swipe` sends it. */
  static let removeAction = "remove"

  weak var delegate: ListCellDelegate?
  private(set) var itemId = ""
  private let cover = ArtworkView(radius: 5, iconPoints: max(14, ListMetrics.rowCover * 0.34))
  private let titleLabel = UILabel()
  private let detailLabel = UILabel()
  private let song = PressArea()
  private let heartButton = IconControl()
  /** The song and its heart, which a swipe carries: a list cell lays out its own content view, transform and all. */
  private let row = UIView()
  /** What a swipe to the left reveals at the row's end: Remove, on the system's red. */
  private let removeButton = UIButton(type: .custom)
  private let swipe = UIPanGestureRecognizer()
  private var clipTop: CGFloat = 0
  private(set) var content: ItemContent?
  private var category = UIContentSizeCategory.large
  private var colors = ListColors(ListTheme())

  /** How far the row is swiped open (0 closed, negative to the left). */
  private var swipeOffset: CGFloat = 0
  private var swipeStart: CGFloat = 0
  /** A full swipe would remove the song once let go: a tick as it crosses, as the system's rows give. */
  private var pastFull = false
  /** The one row swiped open in any queue: opening another, or scrolling, closes it. */
  private static weak var open: QueueRowCell?

  override init(frame: CGRect) {
    super.init(frame: frame)
    backgroundConfiguration = .clear()
    preservesSuperviewLayoutMargins = false
    insetsLayoutMarginsFromSafeArea = false
    directionalLayoutMargins = .zero
    song.addSubview(cover)
    song.addSubview(titleLabel)
    song.addSubview(detailLabel)
    cover.isUserInteractionEnabled = false
    titleLabel.isUserInteractionEnabled = false
    detailLabel.isUserInteractionEnabled = false
    row.addSubview(song)
    row.addSubview(heartButton)
    contentView.addSubview(row)
    song.onTap = { [weak self] in
      guard let self else { return }
      if self.swipeOffset != 0 { return self.close(animated: true) }
      self.delegate?.cellDidPlay(self.itemId)
    }
    heartButton.onTap = { [weak self] in
      guard let self else { return }
      self.delegate?.cellDidHeart(self.itemId)
    }
    removeButton.backgroundColor = .systemRed
    removeButton.isHidden = true
    removeButton.clipsToBounds = true
    removeButton.accessibilityElementsHidden = true
    removeButton.setImage(UIImage(systemName: "minus.circle.fill", withConfiguration: UIImage.SymbolConfiguration(pointSize: 20, weight: .semibold))?
      .withTintColor(.white, renderingMode: .alwaysOriginal), for: .normal)
    removeButton.addAction(UIAction { [weak self] _ in self?.commitRemove() }, for: .primaryActionTriggered)
    addSubview(removeButton)
    swipe.addTarget(self, action: #selector(swiped(_:)))
    swipe.delegate = self
    addGestureRecognizer(swipe)
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

  func configure(id: String, content: ItemContent?, colors: ListColors, reorders: Bool, category: UIContentSizeCategory) {
    if id != itemId { close(animated: false) }
    itemId = id
    self.content = content
    self.category = category
    self.colors = colors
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
    if let heart = content?.heart {
      heartButton.isHidden = false
      heartButton.accessibilityLabel = heart.label
      heartButton.accessibilityTraits = heart.selected ? [.button, .selected] : .button
    } else {
      heartButton.isHidden = true
    }
    swipe.isEnabled = content?.removable == true
    // Up next and the suggestions show the system's reorder handle, as Apple Music's queue does,
    // where SwiftUI's List put it: 16 pt further in than a UIKit list cell does, 8 of them the
    // room the layout leaves after the row (`PinnedListLayout.handleMargin`), 8 a margin here.
    if accessories.isEmpty == reorders {
      accessories = reorders ? [.reorder(displayed: .always)] : []
      directionalLayoutMargins.trailing = reorders ? PinnedListLayout.handleMargin : 0
    }
    setNeedsLayout()
  }

  /** What the heart shows: a cell laid out again as the list scrolls past it draws no new one. */
  private var drawnHeart: (icon: String, color: UIColor, scale: CGFloat)?

  /** The heart's bitmap, drawn at the display's scale once the cell knows it. */
  private func drawHeart() {
    guard let heart = content?.heart else { return }
    let scale = traitCollection.displayScale > 0 ? traitCollection.displayScale : UIScreen.main.scale
    let color = colors.heart(heart.tone, off: colors.muted)
    // A list's colours are made once for its theme, so the same colour is the same object.
    if let drawn = drawnHeart, drawn.icon == heart.icon, drawn.color === color, drawn.scale == scale { return }
    drawnHeart = (heart.icon, color, scale)
    heartButton.set(symbol: heart.icon, points: 18, color: color, scale: scale, size: CGSize(width: ListMetrics.rowHeartWidth, height: 44))
  }

  private var reordering = false

  override func updateConfiguration(using state: UICellConfigurationState) {
    super.updateConfiguration(using: state)
    if state.isReordering != reordering {
      reordering = state.isReordering
      if reordering { close(animated: false) }
      delegate?.cell(itemId, reordering: reordering)
    }
    // A row picked up to move is drawn on the system's lifted background, as SwiftUI's List draws it.
    guard state.isReordering || state.cellDragState != .none else {
      backgroundConfiguration = .clear()
      return
    }
    var background = UIBackgroundConfiguration.listPlainCell().updated(for: state)
    // Across the room the layout leaves after the handle (`PinnedListLayout.handleMargin`), as SwiftUI's row is.
    background.backgroundInsets.trailing = -PinnedListLayout.handleMargin
    backgroundConfiguration = background
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    let bounds = contentView.bounds
    let transform = row.transform
    row.transform = .identity
    row.frame = bounds
    row.transform = transform
    let heart = ListMetrics.rowHeartWidth
    heartButton.frame = CGRect(x: bounds.width - heart, y: ((bounds.height - 44) / 2).rounded(), width: heart, height: 44)
    drawHeart()
    let songWidth = bounds.width - (heartButton.isHidden ? 0 : heart)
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
    placeSwipe()
    applyCut()
  }

  override func apply(_ layoutAttributes: UICollectionViewLayoutAttributes) {
    super.apply(layoutAttributes)
    clipTop = (layoutAttributes as? ListLayoutAttributes)?.clipTop ?? 0
    applyCut()
  }

  /**
   * Going under a pinned heading, the row is cut at the heading's edge, and its lines of text go
   * whole once the edge reaches them: only the square cover is ever seen cut, never half a word.
   */
  private func applyCut() {
    applyClip(clipTop, to: self)
    let offset = contentView.frame.minY + row.frame.minY
    titleLabel.isHidden = clipTop > 0 && clipTop > offset + titleLabel.frame.minY + 1
    let detailCut = clipTop > 0 && clipTop > offset + detailLabel.frame.minY + 1
    detailLabel.alpha = detailCut ? 0 : 1
    heartButton.alpha = clipTop > 0 && clipTop > offset + heartButton.frame.midY ? 0 : 1
  }

  override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
    point.y >= clipTop && super.point(inside: point, with: event)
  }

  /** Whether `point` (in the cell) is on the song, where a press and hold opens the row's menu (not on the heart or the handle). */
  func songContains(_ point: CGPoint) -> Bool {
    swipeOffset == 0 && song.frame.contains(row.convert(point, from: self))
  }

  override func preferredLayoutAttributesFitting(_ layoutAttributes: UICollectionViewLayoutAttributes) -> UICollectionViewLayoutAttributes {
    // The layout knows every row's height already.
    layoutAttributes
  }

  override func prepareForReuse() {
    super.prepareForReuse()
    close(animated: false)
    clipTop = 0
    layer.mask = nil
    titleLabel.isHidden = false
    detailLabel.alpha = 1
    heartButton.alpha = 1
    if reordering {
      reordering = false
      delegate?.cell(itemId, reordering: false)
    }
  }

  // MARK: Swipe to remove

  /** How wide Remove opens; past `fullSwipe` of the row's width, letting go removes the song. */
  private static let revealWidth: CGFloat = 74
  private static let fullSwipe: CGFloat = 0.55

  /** Only a sideways drag swipes; up and down are the list's to scroll. */
  override func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
    guard recognizer === swipe else { return super.gestureRecognizerShouldBegin(recognizer) }
    let velocity = swipe.velocity(in: self)
    guard abs(velocity.x) > abs(velocity.y) * 1.2 else { return false }
    return velocity.x < 0 || swipeOffset < 0
  }

  @objc private func swiped(_ recognizer: UIPanGestureRecognizer) {
    let width = bounds.width
    switch recognizer.state {
    case .began:
      if Self.open !== self { Self.open?.close(animated: true) }
      Self.open = self
      swipeStart = swipeOffset
      pastFull = false
    case .changed:
      var next = swipeStart + recognizer.translation(in: self).x
      // Past closed, the row resists, as the system's do.
      if next > 0 { next = min(12, next / 4) }
      swipeOffset = next
      let full = -swipeOffset > width * Self.fullSwipe
      if full != pastFull {
        pastFull = full
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
      }
      placeSwipe()
    case .ended:
      let velocity = recognizer.velocity(in: self).x
      if pastFull || (swipeOffset < -Self.revealWidth && velocity < -1600) {
        commitRemove()
      } else if swipeOffset < -Self.revealWidth / 2 && velocity < 400 || velocity < -500 {
        settle(to: -Self.revealWidth, velocity: velocity)
      } else {
        close(animated: true, velocity: velocity)
      }
    default:
      close(animated: true)
    }
  }

  /** The content rides the swipe; Remove grows from the row's end under it, over the handle. */
  private func placeSwipe() {
    let reveal = max(0, -swipeOffset)
    row.transform = swipeOffset == 0 ? .identity : CGAffineTransform(translationX: swipeOffset, y: 0)
    removeButton.isHidden = reveal == 0
    let width = max(reveal, 0)
    removeButton.frame = CGRect(x: bounds.width + PinnedListLayout.handleMargin - width, y: 0, width: width + 0.5, height: bounds.height)
    // A full swipe carries the symbol along to the row's start, as the system's do.
    removeButton.contentHorizontalAlignment = pastFull ? .left : .center
    removeButton.contentEdgeInsets = UIEdgeInsets(top: 0, left: pastFull ? 24 : 0, bottom: 0, right: 0)
    bringSubviewToFront(removeButton)
  }

  private func settle(to offset: CGFloat, velocity: CGFloat = 0) {
    let distance = offset - swipeOffset
    swipeOffset = offset
    let animate = { self.placeSwipe() }
    guard !UIAccessibility.isReduceMotionEnabled else { return animate() }
    let speed = distance == 0 ? 0 : velocity / distance
    UIView.animate(withDuration: 0.36, delay: 0, usingSpringWithDamping: 1, initialSpringVelocity: min(abs(speed), 8),
                   options: [.allowUserInteraction, .beginFromCurrentState], animations: animate) { [weak self] _ in
      guard let self, self.swipeOffset == 0 else { return }
      self.removeButton.isHidden = true
    }
  }

  /** Closes the row swiped open, as scrolling the list does. */
  static func closeOpen() {
    open?.close(animated: true)
  }

  func close(animated: Bool, velocity: CGFloat = 0) {
    if Self.open === self { Self.open = nil }
    pastFull = false
    if !animated {
      // A spring can still be presenting its last frames even after the model offset reached zero.
      row.layer.removeAllAnimations()
      removeButton.layer.removeAllAnimations()
    }
    guard swipeOffset != 0 || !removeButton.isHidden else { return }
    if animated {
      settle(to: 0, velocity: velocity)
    } else {
      swipeOffset = 0
      UIView.performWithoutAnimation { placeSwipe() }
    }
  }

  private func commitRemove() {
    let id = itemId
    pastFull = true
    settle(to: -bounds.width - 40)
    if Self.open === self { Self.open = nil }
    delegate?.cell(id, didSwipe: Self.removeAction)
  }
}

/**
 * The song playing, at the top of the queue: its artwork, title and artist, heart and ⋯ menu.
 * The heart and ⋯ sit in small glass circles, as Now Playing's do above the lyrics and the queue
 * (`glassCircles`), so they keep their look as the player hands its header over to this row.
 */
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
  private let heartButton = SymbolButton(size: 17)
  private let menuButton = SymbolButton(size: 17)
  private(set) var content: ItemContent?
  private var category = UIContentSizeCategory.large
  /**
   * The glass behind the heart and the ⋯: SwiftUI's, which draws in the list where UIKit's
   * `UIGlassEffect` draws nothing (as for the queue's toggles). Hosted once the row is settled on
   * screen, as making a host while the queue opens costs frames; the glass then fades in. Each is
   * a hosting configuration's view, which a cell can hold as any view: no view controller to keep
   * alive beside it or to add to the screen's.
   */
  private var glassCircles: [UIView] = []
  private lazy var glassWaiter = SettledWaiter(view: self) { [weak self] in
    if #available(iOS 26.0, *) { self?.makeGlass() }
  }
  /**
   * The list is on screen (`ListView.onScreen`): its page is the one shown and Now Playing is open.
   * Until then the row doesn't wait for the glass, which it could only do by checking a few times a
   * second for as long as the page stays hidden.
   */
  var listOnScreen = true {
    didSet {
      guard listOnScreen != oldValue else { return }
      if listOnScreen { waitForGlass() } else { glassWaiter.stop() }
    }
  }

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

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil { glassWaiter.stop() } else { waitForGlass() }
  }

  override func prepareForReuse() {
    super.prepareForReuse()
    glassWaiter.stop()
  }

  /** Waits for the row to settle on screen to host its glass, if it has none yet and the list is shown. */
  func waitForGlass() {
    if #available(iOS 26.0, *), glassCircles.isEmpty, listOnScreen, window != nil { glassWaiter.check() }
  }

  /** The row is off the list's screen (scrolled away, or put back for reuse): it waits again when shown. */
  func stopWaitingForGlass() {
    glassWaiter.stop()
  }

  @available(iOS 26.0, *)
  private func makeGlass() {
    guard glassCircles.isEmpty else { return }
    glassCircles = [heartButton, menuButton].map { button in
      let view = UIHostingConfiguration { GlassCircle() }.margins(.all, 0).makeContentView()
      view.backgroundColor = .clear
      view.isUserInteractionEnabled = false
      view.accessibilityElementsHidden = true
      view.alpha = 0
      contentView.insertSubview(view, belowSubview: button)
      return view
    }
    setNeedsLayout()
    layoutIfNeeded()
    UIView.animate(withDuration: 0.2) { self.glassCircles.forEach { $0.alpha = 1 } }
  }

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
      heartButton.set(symbol: heart.icon, color: colors.heart(heart.tone, off: colors.text))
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
    for (circle, button) in zip(glassCircles, [heartButton, menuButton]) {
      circle.frame = button.frame
      circle.isHidden = button.isHidden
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

/** A 38 pt circle of Liquid Glass in a 44 pt square, as Now Playing's heart and ⋯ sit in. */
@available(iOS 26.0, *)
struct GlassCircle: View {
  var body: some View {
    Color.clear
      .frame(width: 38, height: 38)
      .glassEffect(.regular, in: .circle)
      .frame(width: 44, height: 44)
  }
}

/**
 * Runs `make` once `view` is settled on screen: in a window, laid out, shown, and in no view being
 * faded in or out. Checks each frame through an opening's fade, then a few times a second.
 */
final class SettledWaiter: NSObject {
  private weak var view: UIView?
  private let make: () -> Void
  private var link: CADisplayLink?
  private var since: CFTimeInterval = 0

  init(view: UIView, make: @escaping () -> Void) {
    self.view = view
    self.make = make
  }

  deinit { link?.invalidate() }

  func check() {
    guard let view, view.window != nil else { return stop() }
    if Self.settled(view) {
      stop()
      make()
      return
    }
    if let link {
      if CACurrentMediaTime() - since > 1, link.preferredFrameRateRange.maximum != 6 {
        link.preferredFrameRateRange = CAFrameRateRange(minimum: 4, maximum: 6, preferred: 5)
      }
      return
    }
    let link = CADisplayLink(target: SettledTick(self), selector: #selector(SettledTick.tick))
    link.add(to: .main, forMode: .common)
    self.link = link
    since = CACurrentMediaTime()
  }

  func stop() {
    link?.invalidate()
    link = nil
  }

  static func settled(_ view: UIView) -> Bool {
    guard view.window != nil, view.bounds.width > 0 else { return false }
    var current: UIView? = view
    while let each = current {
      if each.isHidden || each.alpha < 0.99 { return false }
      current = each.superview
    }
    return true
  }
}

/** Holds the waiter weakly for its display link, which would otherwise keep it alive. */
private final class SettledTick: NSObject {
  weak var waiter: SettledWaiter?
  init(_ waiter: SettledWaiter) { self.waiter = waiter }
  @objc func tick() { waiter?.check() }
}

/**
 * A section's heading: its title (with a symbol), a quieter line under it, and a text button at
 * the end. Pinned over rows, a hairline along its bottom edge is where they go under it, as a
 * plain list's pinned header has one: rows are cut there, so the cut reads as an edge, not an overlap.
 */
final class HeadingView: UICollectionReusableView {
  weak var delegate: ListHeaderDelegate?
  private(set) var itemId = ""
  private let symbolView = UIImageView()
  private let titleLabel = UILabel()
  private let detailLabel = UILabel()
  private let actionButton = UIButton(type: .system)
  private let edge = UIView()
  private(set) var content: ItemContent?
  /** The text size the heading is set in: the list's, which may be stepped above the reader's (`ListView.textStep`). */
  private var category = UIContentSizeCategory.large

  override init(frame: CGRect) {
    super.init(frame: frame)
    edge.isHidden = true
    edge.isUserInteractionEnabled = false
    addSubview(edge)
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
    self.category = category
    titleLabel.font = ListMetrics.font(.headline, category, limit: ListMetrics.headingLimit)
    titleLabel.textColor = colors.text
    edge.backgroundColor = colors.stroke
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
    let hairline = 1 / max(1, traitCollection.displayScale)
    edge.frame = CGRect(x: 0, y: bounds.height - hairline, width: bounds.width, height: hairline)
  }

  override func apply(_ layoutAttributes: UICollectionViewLayoutAttributes) {
    super.apply(layoutAttributes)
    edge.isHidden = (layoutAttributes as? ListLayoutAttributes)?.pinned != true
  }

  override func prepareForReuse() {
    super.prepareForReuse()
    edge.isHidden = true
  }
}

/**
 * The row of toggles (Shuffle, Repeat, Autoplay), a third of the width each. On iOS 26 and later
 * they are Liquid Glass capsules in one glass container, as the system's glass buttons are, tinted
 * while on; earlier, plain capsules filled while on.
 */
final class TogglesView: UICollectionReusableView {
  weak var delegate: ListHeaderDelegate?
  private(set) var itemId = ""
  private var buttons: [CapsuleToggle] = []
  private var toggles: [ToggleSpec] = []
  private(set) var content: ItemContent?
  /**
   * On iOS 26 the toggles are SwiftUI's Liquid Glass in one `GlassEffectContainer`, hosted once
   * for the row (`GlassToggles`); earlier, filled capsules (`CapsuleToggle`). Making the host is
   * the costliest part of opening the queue, so it waits until the queue has finished fading in
   * (`hostWhenSettled`); until then UIKit draws the symbols where the host will (`symbols`), and
   * the glass fades in under them. (UIKit's own glass, `UIGlassEffect`, draws nothing in the
   * queue's list, wherever and whenever it is set.)
   */
  private var host: UIViewController?
  private var symbols: [UIImageView] = []
  private var visibilityObservation: NSKeyValueObservation?
  /**
   * What takes the glass toggles' taps: SwiftUI's buttons get none inside the app's list, so the
   * glass only draws and a clear control over each capsule takes the touch and shows the press.
   */
  private var hits: [UIControl] = []
  private var row: ToggleRow?
  private var pressed: String?

  override var isHidden: Bool {
    didSet {
      guard isHidden != oldValue else { return }
      if isHidden {
        visibilityObservation = nil
        if #available(iOS 26.0, *) { press(nil) }
      } else {
        setNeedsLayout()
      }
    }
  }

  func configure(id: String, content: ItemContent?, colors: ListColors) {
    itemId = id
    self.content = content
    let toggles = content?.toggles ?? []
    if #available(iOS 26.0, *) {
      let row = ToggleRow(toggles: toggles, accent: Color(uiColor: colors.accent), onAccent: Color(uiColor: colors.onAccent),
                          text: Color(uiColor: colors.text), inverse: Color(uiColor: ToggleRow.inverse(of: colors.text)))
      self.row = row
      if toggles.map(\.id) != self.toggles.map(\.id) {
        hits.forEach { $0.removeFromSuperview() }
        hits = toggles.map { toggle in
          let hit = UIControl()
          hit.isAccessibilityElement = true
          hit.addAction(UIAction { [weak self] _ in self?.press(toggle.id) }, for: [.touchDown, .touchDragEnter])
          hit.addAction(UIAction { [weak self] _ in self?.press(nil) }, for: [.touchDragExit, .touchCancel, .touchUpOutside])
          hit.addAction(UIAction { [weak self] _ in
            guard let self else { return }
            self.press(nil)
            self.delegate?.header(self.itemId, didToggle: toggle.id)
          }, for: .touchUpInside)
          addSubview(hit)
          return hit
        }
      }
      for (hit, toggle) in zip(hits, toggles) {
        hit.accessibilityLabel = toggle.label
        hit.accessibilityTraits = toggle.active ? [.button, .selected] : .button
      }
      if let controller = host as? UIHostingController<GlassToggles> {
        controller.rootView = GlassToggles(row: row, pressed: pressed)
      } else {
        if symbols.count != toggles.count {
          symbols.forEach { $0.removeFromSuperview() }
          symbols = toggles.map { _ in
            let symbol = UIImageView()
            symbol.contentMode = .center
            symbol.isAccessibilityElement = false
            insertSubview(symbol, at: 0)
            return symbol
          }
        }
        // As `GlassToggles` draws them: 16 pt semibold, an on toggle filled in the text colour with its
        // symbol cut out of it, an off one the symbol alone, so the glass fading in under them changes nothing.
        for (symbol, toggle) in zip(symbols, toggles) {
          symbol.image = UIImage(systemName: toggle.symbol, withConfiguration: UIImage.SymbolConfiguration(pointSize: 16, weight: .semibold))?
            .withTintColor(toggle.active ? ToggleRow.inverse(of: colors.text) : colors.text.withAlphaComponent(ToggleRow.offOpacity),
                           renderingMode: .alwaysOriginal)
          symbol.backgroundColor = toggle.active ? colors.text.withAlphaComponent(ToggleRow.onFill) : .clear
          symbol.layer.cornerRadius = 18
          symbol.layer.cornerCurve = .continuous
        }
      }
      self.toggles = toggles
      setNeedsLayout()
      return
    }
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
      button.set(symbol: toggle.symbol, on: toggle.active, colors: colors)
      button.accessibilityLabel = toggle.label
      button.accessibilityTraits = toggle.active ? [.button, .selected] : .button
    }
    setNeedsLayout()
  }

  /** Wait for the ancestor hiding the row to become visible. A closed queue can stay mounted indefinitely. */
  @available(iOS 26.0, *)
  private func hostWhenSettled(frame: CGRect) {
    if let host {
      updateHostParent(host)
      return
    }
    guard let row, window != nil, bounds.width > 0 else { return }
    visibilityObservation = nil
    var ancestor: UIView? = self
    while let view = ancestor {
      if view.layer.isHidden {
        visibilityObservation = view.layer.observe(\.isHidden) { [weak self] layer, _ in
          if !layer.isHidden { self?.setNeedsLayout() }
        }
        return
      }
      if view.layer.opacity < 0.99 {
        visibilityObservation = view.layer.observe(\.opacity) { [weak self] layer, _ in
          if layer.opacity >= 0.99 { self?.setNeedsLayout() }
        }
        return
      }
      ancestor = view.superview
    }
    guard let parent = hostingParent else { return }
    let controller = UIHostingController(rootView: GlassToggles(row: row, pressed: pressed))
    controller.view.backgroundColor = .clear
    controller.view.isUserInteractionEnabled = false
    controller.view.accessibilityElementsHidden = true
    controller.safeAreaRegions = []
    controller.view.alpha = 0
    controller.view.frame = frame
    host = controller
    attachHost(controller, to: parent)
    // The glass fades in under the symbols, which then hand over to the host's own.
    let symbols = self.symbols
    self.symbols = []
    UIView.animate(withDuration: 0.2, animations: { controller.view.alpha = 1 }, completion: { _ in
      symbols.forEach { $0.removeFromSuperview() }
    })
  }

  override func prepareForReuse() {
    super.prepareForReuse()
    visibilityObservation = nil
    if #available(iOS 26.0, *) { press(nil) }
    row = nil
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    visibilityObservation = nil
    if window == nil, #available(iOS 26.0, *) { press(nil) }
    if let host { updateHostParent(host) }
    setNeedsLayout()
  }

  isolated deinit {
    if let host { Self.detachHost(host) }
  }

  private var hostingParent: UIViewController? {
    guard window != nil else { return nil }
    var responder = next
    while let current = responder {
      if let controller = current as? UIViewController { return controller }
      responder = current.next
    }
    return nil
  }

  private func updateHostParent(_ controller: UIViewController) {
    if let parent = hostingParent {
      attachHost(controller, to: parent)
    } else {
      Self.detachHost(controller)
    }
  }

  private func attachHost(_ controller: UIViewController, to parent: UIViewController) {
    guard controller.parent !== parent else { return }
    Self.detachHost(controller)
    parent.addChild(controller)
    insertSubview(controller.view, at: 0)
    controller.didMove(toParent: parent)
  }

  private static func detachHost(_ controller: UIViewController) {
    guard controller.parent != nil else { return }
    controller.willMove(toParent: nil)
    controller.viewIfLoaded?.removeFromSuperview()
    controller.removeFromParent()
  }

  @available(iOS 26.0, *)
  private func press(_ id: String?) {
    guard pressed != id, let row else { return }
    pressed = id
    (host as? UIHostingController<GlassToggles>)?.rootView = GlassToggles(row: row, pressed: id)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    // 44 pt to touch, 36 pt drawn, 6 pt below the row; centred in the band.
    let top = ((bounds.height - 50) / 2).rounded()
    let frame = CGRect(x: 0, y: top, width: bounds.width, height: 44)
    host?.view.frame = frame
    let spacing: CGFloat = 10
    if !symbols.isEmpty {
      let width = (bounds.width - spacing * CGFloat(symbols.count - 1)) / CGFloat(symbols.count)
      for (index, symbol) in symbols.enumerated() {
        symbol.frame = CGRect(x: CGFloat(index) * (width + spacing), y: top + 4, width: width, height: 36)
      }
    }
    for controls in [buttons as [UIControl], hits] where !controls.isEmpty {
      let width = (bounds.width - spacing * CGFloat(controls.count - 1)) / CGFloat(controls.count)
      for (index, control) in controls.enumerated() {
        control.frame = CGRect(x: CGFloat(index) * (width + spacing), y: top, width: width, height: 44)
      }
    }
    if #available(iOS 26.0, *) { hostWhenSettled(frame: frame) }
  }
}

/** What the glass toggles draw: the toggles and the palette. */
struct ToggleRow {
  let toggles: [ToggleSpec]
  let accent: Color
  let onAccent: Color
  let text: Color
  /** An on toggle's symbol, cut out of its fill: black under white text, white under black. */
  let inverse: Color
  /** An off toggle's symbol, as a secondary label is: quieter than an on one's. */
  static let offOpacity: CGFloat = 0.62
  /** How much of the text colour fills an on toggle: nearly all, so on and off differ in shape (filled or not), not in shade. */
  static let onFill: CGFloat = 0.92

  /** Black for light text, white for dark. */
  static func inverse(of text: UIColor) -> UIColor {
    var white: CGFloat = 0
    var alpha: CGFloat = 0
    text.getWhite(&white, alpha: &alpha)
    return white > 0.5 ? UIColor.black.withAlphaComponent(0.88) : .white
  }
}

/**
 * Shuffle, Repeat and Autoplay as Apple Music's queue draws them on iOS 26: three capsules of
 * Liquid Glass sharing one container. An on toggle is filled with the text colour (prominent glass)
 * and its symbol cut out of it; an off one is clear glass with a quieter symbol. On and off differ
 * in fill, not only in shade, and VoiceOver reads an on toggle as selected. Each swells a little
 * under the finger.
 */
@available(iOS 26.0, *)
struct GlassToggles: View {
  let row: ToggleRow
  /** The toggle under the finger, which swells a little as interactive glass does. */
  let pressed: String?

  var body: some View {
    GlassEffectContainer(spacing: 8) {
      HStack(spacing: 10) {
        ForEach(row.toggles, id: \.id) { toggle in
          Image(systemName: toggle.symbol)
            .font(.system(size: 16, weight: .semibold))
            .foregroundStyle(toggle.active ? row.inverse : row.text.opacity(ToggleRow.offOpacity))
            .frame(maxWidth: .infinity, minHeight: 36)
            .glassEffect(toggle.active ? .regular.tint(row.text.opacity(ToggleRow.onFill)) : .regular, in: .capsule)
            .scaleEffect(pressed == toggle.id ? 1.06 : 1)
            .animation(.spring(duration: 0.25, bounce: 0.3), value: pressed == toggle.id)
            .animation(.smooth(duration: 0.2), value: toggle.active)
            .frame(minHeight: 44)
        }
      }
    }
  }
}

/**
 * One of the row of toggles before iOS 26: 44 pt to touch, a capsule 36 pt tall drawn inside
 * it, filled with the text colour while on (its symbol cut out of it), dimming under the finger.
 */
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

  func set(symbol: String, on: Bool, colors: ListColors) {
    let color = on ? ToggleRow.inverse(of: colors.text) : colors.text.withAlphaComponent(ToggleRow.offOpacity)
    symbolView.image = UIImage(systemName: symbol, withConfiguration: UIImage.SymbolConfiguration(pointSize: 16, weight: .semibold))?
      .withTintColor(color, renderingMode: .alwaysOriginal)
    capsule.backgroundColor = on ? colors.text.withAlphaComponent(ToggleRow.onFill) : colors.chip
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
