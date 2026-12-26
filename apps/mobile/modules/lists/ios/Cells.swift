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

  /**
   * The symbol centred on whole pixels, a half rounded right and down, as SwiftUI's frame places
   * it. UIButton rounded it the other way: the heart a pixel left of the one Now Playing's compact
   * header draws, and the ⋯ a pixel higher, so both moved when the header handed the song over.
   */
  override func layoutSubviews() {
    super.layoutSubviews()
    guard let imageView, let size = imageView.image?.size else { return }
    let scale = traitCollection.displayScale > 0 ? traitCollection.displayScale : UIScreen.main.scale
    imageView.frame = CGRect(x: ListMetrics.roundToPixel((bounds.width - size.width) / 2, scale: scale),
                             y: ListMetrics.roundToPixel((bounds.height - size.height) / 2, scale: scale),
                             width: size.width, height: size.height)
  }
}

/**
 * A swipe action of a queue row, as iOS 26's list rows draw theirs: a capsule of the action's
 * tint (the system's red for a destructive one) with its symbol in white, set inside the room the
 * swipe opens. A tap runs it. VoiceOver reaches the action through the row's actions instead.
 */
final class SwipePill: UIControl {
  private let symbol = UIImageView()
  private(set) var spec: SwipeSpec?
  /** Where the symbol sits: centred, or held at the row's edge as a full swipe stretches the pill. */
  private(set) var symbolAlignment: NSTextAlignment = .center

  private static let slideDuration: TimeInterval = 0.26
  private static let slideDamping: CGFloat = 0.82

  override init(frame: CGRect) {
    super.init(frame: frame)
    layer.cornerCurve = .continuous
    clipsToBounds = true
    isAccessibilityElement = false
    accessibilityElementsHidden = true
    symbol.contentMode = .center
    symbol.isUserInteractionEnabled = false
    addSubview(symbol)
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

  func set(_ spec: SwipeSpec) {
    guard spec != self.spec else { return }
    self.spec = spec
    backgroundColor = spec.tint.map { UIColor(hex: $0) } ?? (spec.destructive == true ? .systemRed : .systemGray)
    symbol.image = UIImage(systemName: spec.icon, withConfiguration: SwipePill.symbolConfiguration)?
      .withTintColor(.white, renderingMode: .alwaysOriginal)
    setNeedsLayout()
  }

  /** Horizontal centre of the symbol inside a pill of `width` for `alignment`. */
  static func symbolCenterX(for alignment: NSTextAlignment, width: CGFloat, minimumRoom: CGFloat = QueueRowCell.pillMinimum) -> CGFloat {
    switch alignment {
    case .left: return minimumRoom / 2
    case .right: return width - minimumRoom / 2
    default: return width / 2
    }
  }

  /**
   * Moves the symbol to `alignment`, smoothly springing its horizontal translation when crossing
   * into or out of a full swipe so ongoing drag resizes keep updating the anchor without
   * interrupting the slide.
   */
  func setSymbolAlignment(_ alignment: NSTextAlignment, animated: Bool) {
    guard alignment != symbolAlignment else { return }
    let previous = symbolAlignment
    symbolAlignment = alignment
    guard animated, !UIAccessibility.isReduceMotionEnabled, !isHidden, bounds.width > 0, window != nil else {
      symbol.layer.removeAllAnimations()
      symbol.transform = .identity
      setNeedsLayout()
      return
    }
    let currentOffset = symbol.layer.presentation()?.affineTransform().tx ?? symbol.transform.tx
    let oldCenterX = Self.symbolCenterX(for: previous, width: bounds.width) + currentOffset
    let newCenterX = Self.symbolCenterX(for: alignment, width: bounds.width)
    let deltaX = oldCenterX - newCenterX
    symbol.layer.removeAllAnimations()
    UIView.performWithoutAnimation {
      self.layoutSymbol()
      self.symbol.transform = CGAffineTransform(translationX: deltaX, y: 0)
    }
    guard abs(deltaX) >= 0.5 else {
      symbol.transform = .identity
      return
    }
    UIView.animate(
      withDuration: Self.slideDuration,
      delay: 0,
      usingSpringWithDamping: Self.slideDamping,
      initialSpringVelocity: 0,
      options: [.allowUserInteraction, .beginFromCurrentState]
    ) {
      self.symbol.transform = .identity
    }
  }

  /** Clears any in-flight symbol slide and returns the symbol to its centred rest position. */
  func resetSymbol() {
    symbolAlignment = .center
    symbol.layer.removeAllAnimations()
    symbol.transform = .identity
    setNeedsLayout()
  }

  /** The symbol as a contextual action's: the body size, semibold. */
  static let symbolConfiguration = UIImage.SymbolConfiguration(pointSize: 17, weight: .semibold)

  override var isHighlighted: Bool {
    didSet { alpha = isHighlighted ? 0.75 : 1 }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    // A capsule, however narrow: one only just opened is a dot growing into it.
    layer.cornerRadius = min(bounds.width, bounds.height) / 2
    layoutSymbol()
  }

  private func layoutSymbol() {
    let size = symbol.image?.size ?? .zero
    let originX = (Self.symbolCenterX(for: symbolAlignment, width: bounds.width) - size.width / 2).rounded()
    let originY = ((bounds.height - size.height) / 2).rounded()
    // Set bounds and center rather than frame so an in-flight slide transform is preserved across drag ticks.
    symbol.bounds = CGRect(origin: .zero, size: size)
    symbol.center = CGPoint(x: originX + size.width / 2, y: originY + size.height / 2)
    // Too narrow for its symbol yet: it shows once there is room around it.
    symbol.alpha = bounds.width >= size.width + 12 ? 1 : 0
  }
}

/**
 * A song of the queue, as Apple Music's queue draws one: cover, title and detail as a button that
 * plays it, the same heart as a song row (outlined, or filled in the liked colour), and the
 * system's reorder handle. A swipe from either edge reveals that edge's action as a pill, as the
 * system's list rows show theirs (`ItemContent.leading`, `trailing`): a full swipe runs it at
 * once. A press and hold opens the row's menu (`ListView`'s context menu), as the ⋯ did.
 */
final class QueueRowCell: UICollectionViewListCell, UIGestureRecognizerDelegate {
  static let reuseId = "queue"

  weak var delegate: ListCellDelegate?
  private(set) var itemId = ""
  private let cover = ArtworkView(radius: 5, iconPoints: max(14, ListMetrics.rowCover * 0.34))
  private let titleLabel = UILabel()
  private let detailLabel = UILabel()
  private let song = PressArea()
  private let heartButton = IconControl()
  /** The song and its heart, which a swipe carries: a list cell lays out its own content view, transform and all. */
  private let row = UIView()
  /** What a swipe to the right reveals at the row's start, and one to the left at its end. */
  private let leadingPill = SwipePill()
  private let trailingPill = SwipePill()
  private let swipe = UIPanGestureRecognizer()
  private var clipTop: CGFloat = 0
  private(set) var content: ItemContent?
  private var category = UIContentSizeCategory.large
  private var colors = ListColors(ListTheme())
  private var leadingAction: SwipeSpec?
  private var trailingAction: SwipeSpec?
  /** Which edges run their action on a full swipe (`ListSnapshot.fullSwipe`). */
  private var fullSwipeEdges: Set<String> = []

  /** How far the row is swiped open: 0 closed, positive to the right (the leading action), negative to the left. */
  private(set) var swipeOffset: CGFloat = 0
  private var swipeStart: CGFloat = 0
  /** A full swipe would run the action once let go: a tick as it crosses, as the system's rows give. */
  private var pastFull = false
  /** The row was swiped all the way away and its action sent: it waits for the list to take it out. */
  private var committed = false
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
    for (pill, leading) in [(leadingPill, true), (trailingPill, false)] {
      pill.isHidden = true
      pill.addAction(UIAction { [weak self] _ in self?.commit(leading: leading) }, for: .touchUpInside)
      addSubview(pill)
    }
    swipe.addTarget(self, action: #selector(swiped(_:)))
    swipe.delegate = self
    addGestureRecognizer(swipe)
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

  /**
   * Sets the row. `leading` and `trailing` are its swipe actions (the first of each edge is
   * offered); `fullSwipe` the edges whose action a full swipe runs.
   */
  func configure(id: String, content: ItemContent?, colors: ListColors, reorders: Bool, category: UIContentSizeCategory,
                 leading: [SwipeSpec] = [], trailing: [SwipeSpec] = [], fullSwipe: Set<String> = []) {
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
    leadingAction = leading.first
    trailingAction = trailing.first
    fullSwipeEdges = fullSwipe
    if let action = leadingAction { leadingPill.set(action) }
    if let action = trailingAction { trailingPill.set(action) }
    // An action no longer offered closes the edge that showed it.
    if (swipeOffset > 0 && leadingAction == nil) || (swipeOffset < 0 && trailingAction == nil && !committed) { close(animated: false) }
    // VoiceOver's actions: the row's own (Move up, Move down, Remove from queue), then each swipe not among them.
    let own = (content?.actions ?? []).map { action in
      UIAccessibilityCustomAction(name: action.title) { [weak self] _ in
        self?.delegate?.cell(id, didSelect: action.id)
        return self != nil
      }
    }
    let titles = Set(own.map(\.name))
    let swipes = [leadingAction, trailingAction].compactMap { $0 }.filter { !titles.contains($0.title) }.map { action in
      UIAccessibilityCustomAction(name: action.title) { [weak self] _ in
        self?.delegate?.cell(id, didSwipe: action.id)
        return self != nil
      }
    }
    song.accessibilityCustomActions = own + swipes
    if let heart = content?.heart {
      heartButton.isHidden = false
      heart.apply(to: heartButton)
    } else {
      heartButton.isHidden = true
    }
    swipe.isEnabled = leadingAction != nil || trailingAction != nil
    // Up next and the suggestions show the system's reorder handle, as Apple Music's queue does,
    // where SwiftUI's List put it: 16 pt further in than a UIKit list cell does, 8 of them the
    // room the layout leaves after the row (`PinnedListLayout.handleMargin`), 8 a margin here.
    // Where the text wraps, the handle's column is the one the row's height was worked out with.
    let handle = reorders ? wraps ? Handle.fixed : .system : .none
    if handle != self.handle {
      self.handle = handle
      switch handle {
      case .none: accessories = []
      case .system: accessories = [.reorder(displayed: .always)]
      case .fixed: accessories = [.reorder(displayed: .always, options: .init(reservedLayoutWidth: .custom(ListMetrics.rowHandleWidth)))]
      }
      directionalLayoutMargins.trailing = reorders ? PinnedListLayout.handleMargin : 0
    }
    setNeedsLayout()
  }

  /** The reorder handle's column: none, as wide as the system makes it, or `ListMetrics.rowHandleWidth`. */
  private enum Handle { case none, system, fixed }
  private var handle = Handle.none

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
    let heartTrail = accessories.isEmpty ? 0 : ListMetrics.rowHeartTrail
    heartButton.frame = CGRect(x: bounds.width - heart - heartTrail, y: ((bounds.height - 44) / 2).rounded(), width: heart, height: 44)
    drawHeart()
    let songWidth = bounds.width - (heartButton.isHidden ? 0 : heart + heartTrail)
    song.frame = CGRect(x: 0, y: 0, width: songWidth, height: bounds.height)
    let size = ListMetrics.rowCover
    cover.frame = CGRect(x: 0, y: ((bounds.height - size) / 2).rounded(), width: size, height: size)
    let textX = ListMetrics.rowTextLead
    // As the layout measured them for the row's height (`ListMetrics.rowHeight`).
    let textWidth = ListMetrics.rowTextWidth(bounds.width, heart: !heartButton.isHidden, reorders: !accessories.isEmpty)
    let height = { ListMetrics.rowTextHeight($0, font: $1, width: textWidth, category: self.category) }
    let titleHeight = height(content?.title ?? "", titleLabel.font)
    let detailHeight = detailLabel.isHidden ? 0 : height(content?.detail ?? "", detailLabel.font)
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

  // MARK: Swiping

  /**
   * The pills' geometry, as iOS 26's list rows set their swipe actions: a capsule this much
   * shorter than the row at each end, `pillGap` clear of the content it follows and of the
   * screen-side edge, `pillMinimum` wide once open. Past `fullSwipe` of the row's width, letting
   * go runs the action.
   */
  static let pillInset: CGFloat = 4
  static let pillGap: CGFloat = 10
  static let pillMinimum: CGFloat = 60
  static var revealWidth: CGFloat { pillMinimum + pillGap * 2 }
  static let fullSwipe: CGFloat = 0.55

  /** Only a sideways drag swipes, and only towards an edge with an action (or back to closed); up and down are the list's to scroll. */
  override func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
    guard recognizer === swipe else { return super.gestureRecognizerShouldBegin(recognizer) }
    guard !committed else { return false }
    let velocity = swipe.velocity(in: self)
    guard abs(velocity.x) > abs(velocity.y) * 1.2 else { return false }
    return Self.swipeBegins(velocityX: velocity.x, offset: swipeOffset, leading: leadingAction != nil, trailing: trailingAction != nil)
  }

  /** Whether a sideways drag at `velocityX` swipes a row open at `offset`, with actions on these edges. */
  static func swipeBegins(velocityX: CGFloat, offset: CGFloat, leading: Bool, trailing: Bool) -> Bool {
    velocityX < 0 ? trailing || offset > 0 : leading || offset < 0
  }

  /**
   * Where the row goes with the finger `translation` from where it started: freely towards an
   * edge with an action, with resistance past closed towards one without, as the system's do.
   */
  static func swipeTravel(start: CGFloat, translation: CGFloat, leading: Bool, trailing: Bool) -> CGFloat {
    let next = start + translation
    if next > 0, !leading { return min(12, next / 4) }
    if next < 0, !trailing { return max(-12, next / 4) }
    return next
  }

  /** What letting go of the row does, from where it is, how fast it moves, and whether a full swipe was reached. */
  enum SwipeEnd: Equatable { case commit, open, close }

  static func swipeEnd(offset: CGFloat, velocity: CGFloat, pastFull: Bool) -> SwipeEnd {
    guard offset != 0 else { return .close }
    // Along the swipe: positive opens further, negative goes back.
    let direction: CGFloat = offset > 0 ? 1 : -1
    let along = velocity * direction
    let open = abs(offset)
    if pastFull || (open > revealWidth && along > 1600) { return .commit }
    if (open > revealWidth / 2 && along > -400) || along > 500 { return .open }
    return .close
  }

  @objc private func swiped(_ recognizer: UIPanGestureRecognizer) {
    switch recognizer.state {
    case .began:
      if Self.open !== self { Self.open?.close(animated: true) }
      Self.open = self
      swipeStart = swipeOffset
      pastFull = false
    case .changed:
      updateSwipe(offset: Self.swipeTravel(start: swipeStart, translation: recognizer.translation(in: self).x,
                                           leading: leadingAction != nil, trailing: trailingAction != nil))
    case .ended:
      let velocity = recognizer.velocity(in: self).x
      switch Self.swipeEnd(offset: swipeOffset, velocity: velocity, pastFull: pastFull) {
      case .commit: commit(leading: swipeOffset > 0, velocity: velocity)
      case .open: settle(to: swipeOffset > 0 ? Self.revealWidth : -Self.revealWidth, velocity: velocity)
      case .close: close(animated: true, velocity: velocity)
      }
    default:
      close(animated: true)
    }
  }

  /** Updates the interactive swipe offset, animating the pill symbol when crossing the full-swipe threshold. */
  func updateSwipe(offset: CGFloat) {
    swipeOffset = offset
    let edge = swipeOffset > 0 ? "leading" : "trailing"
    let full = fullSwipeEdges.contains(edge) && (swipeOffset > 0 ? leadingAction : trailingAction) != nil
      && abs(swipeOffset) > bounds.width * Self.fullSwipe
    let crossed = full != pastFull
    if crossed {
      pastFull = full
      UIImpactFeedbackGenerator(style: .medium).impactOccurred()
    }
    placeSwipe(animateSymbol: crossed)
  }

  /**
   * What the cell draws besides its content and pills: the reorder handle (the system's accessory,
   * in a container of UIKit's own), which fades as the row swipes rather than have the content
   * slide over it. Its background only shows while a row is carried, which closes the swipe.
   */
  private var handleViews: [UIView] {
    subviews.filter { $0 !== contentView && !($0 is SwipePill) }
  }

  /**
   * The content rides the swipe; the pill of the edge it leaves fills the room it opens, inset
   * from the row's top and bottom, and a full swipe stretches it to the content's edge, its
   * symbol carried along with it as the system's do.
   */
  private func placeSwipe(animateSymbol: Bool = false) {
    row.transform = swipeOffset == 0 ? .identity : CGAffineTransform(translationX: swipeOffset, y: 0)
    let handleAlpha = max(0, 1 - abs(swipeOffset) / 24)
    for view in handleViews { view.alpha = handleAlpha }
    let height = max(0, bounds.height - Self.pillInset * 2)
    // The trailing pill reaches over the room the layout leaves after a reordering row's handle.
    let end = bounds.width + (accessories.isEmpty ? 0 : PinnedListLayout.handleMargin)
    let geometry = Self.pillFrames(offset: swipeOffset, start: 0, end: end, height: height, top: Self.pillInset)
    leadingPill.isHidden = geometry.leading == nil || leadingAction == nil
    trailingPill.isHidden = geometry.trailing == nil || trailingAction == nil
    if let frame = geometry.leading { leadingPill.frame = frame }
    if let frame = geometry.trailing { trailingPill.frame = frame }
    let armed = pastFull || committed
    leadingPill.setSymbolAlignment(armed && swipeOffset > 0 ? .right : .center, animated: animateSymbol)
    trailingPill.setSymbolAlignment(armed && swipeOffset < 0 ? .left : .center, animated: animateSymbol)
    if !leadingPill.isHidden { bringSubviewToFront(leadingPill) }
    if !trailingPill.isHidden { bringSubviewToFront(trailingPill) }
  }

  /**
   * Where the pills go for a row swiped `offset` from closed, between `start` and `end`: the
   * opened room less a gap at each side. Each is nil while its edge is closed.
   */
  static func pillFrames(offset: CGFloat, start: CGFloat, end: CGFloat, height: CGFloat, top: CGFloat) -> (leading: CGRect?, trailing: CGRect?) {
    let room = abs(offset)
    guard room > 0 else { return (nil, nil) }
    // As the row opens the pill grows from nothing; once open it keeps the room's width less its gaps.
    let width = max(0, room - pillGap * 2)
    if offset > 0 {
      return (CGRect(x: start + pillGap, y: top, width: width, height: height), nil)
    }
    return (nil, CGRect(x: end - pillGap - width, y: top, width: width, height: height))
  }

  private func settle(to offset: CGFloat, velocity: CGFloat = 0, completion: (() -> Void)? = nil) {
    let distance = offset - swipeOffset
    swipeOffset = offset
    let animate = { self.placeSwipe() }
    guard !UIAccessibility.isReduceMotionEnabled else {
      animate()
      completion?()
      return
    }
    let speed = distance == 0 ? 0 : velocity / distance
    UIView.animate(withDuration: 0.4, delay: 0, usingSpringWithDamping: 1, initialSpringVelocity: min(abs(speed), 8),
                   options: [.allowUserInteraction, .beginFromCurrentState], animations: animate) { [weak self] _ in
      guard let self else { return }
      if self.swipeOffset == 0 {
        self.leadingPill.isHidden = true
        self.trailingPill.isHidden = true
        self.leadingPill.resetSymbol()
        self.trailingPill.resetSymbol()
      }
      completion?()
    }
  }

  /** Closes the row swiped open, as scrolling the list does. */
  static func closeOpen() {
    open?.close(animated: true)
  }

  func close(animated: Bool, velocity: CGFloat = 0) {
    if Self.open === self { Self.open = nil }
    pastFull = false
    committed = false
    if !animated {
      // A spring can still be presenting its last frames even after the model offset reached zero.
      row.layer.removeAllAnimations()
      leadingPill.layer.removeAllAnimations()
      trailingPill.layer.removeAllAnimations()
      leadingPill.resetSymbol()
      trailingPill.resetSymbol()
    }
    guard swipeOffset != 0 || !leadingPill.isHidden || !trailingPill.isHidden else { return }
    if animated {
      settle(to: 0, velocity: velocity)
    } else {
      swipeOffset = 0
      UIView.performWithoutAnimation { placeSwipe() }
    }
  }

  /**
   * Runs an edge's action. A destructive one (Remove) carries the row away, its pill stretched
   * across it, and the list then closes the gap; any other (Add to queue) runs and the row slides
   * back, as the system's rows do after a full swipe.
   */
  private func commit(leading: Bool, velocity: CGFloat = 0) {
    guard let action = leading ? leadingAction : trailingAction else { return close(animated: true) }
    let id = itemId
    if Self.open === self { Self.open = nil }
    if action.destructive == true {
      committed = true
      pastFull = true
      let away = bounds.width + PinnedListLayout.handleMargin
      settle(to: leading ? away : -away, velocity: velocity)
      delegate?.cell(id, didSwipe: action.id)
      // Should the row stay (the server refused), it comes back rather than sit swiped away.
      DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { [weak self] in
        guard let self, self.committed, self.itemId == id, self.window != nil else { return }
        self.close(animated: true)
      }
      return
    }
    delegate?.cell(id, didSwipe: action.id)
    pastFull = false
    settle(to: 0, velocity: velocity)
  }
}

/**
 * The song playing, at the top of the queue: its artwork, title and artist, heart and ⋯ menu.
 * Set and placed as Now Playing's compact header over the lyrics and the queue (its fonts, the
 * plain heart and ⋯), so nothing changes as the player hands its header over to this row.
 */
final class NowPlayingCell: UICollectionViewCell {
  static let reuseId = "nowPlaying"

  weak var delegate: ListCellDelegate?
  private(set) var itemId = ""
  private let artwork = ArtworkView(radius: 9, iconPoints: 22)
  #if SQUIRMY_GUEST_UI
  private let artworkButton = UIButton(type: .custom)
  #endif
  private let titleLabel = UILabel()
  private let detailLabel = UILabel()
  /** The title and artist open a menu of where they lead (the album, each artist). */
  private let linksButton = UIButton(type: .custom)
  private let statusButton = UIButton(type: .system)
  private let heartButton = SymbolButton(size: 20)
  private let menuButton = SymbolButton(size: 19)
  private(set) var content: ItemContent?
  private var category = UIContentSizeCategory.large

  /**
   * The player draws the song playing in this row's place while it is on its way to or from the
   * queue (its artwork flying, its compact header fading), so the row shows nothing until the
   * player hands it over: both drawn at once, the page showed two titles, hearts and ⋯ for a few frames.
   */
  var handedOver = true {
    didSet {
      guard handedOver != oldValue else { return }
      contentView.isHidden = !handedOver
      artwork.imageHidden = !handedOver
    }
  }

  override init(frame: CGRect) {
    super.init(frame: frame)
    contentView.addSubview(artwork)
    #if SQUIRMY_GUEST_UI
    // The guest's compact header returns to the artwork page when the cover is tapped.
    artworkButton.accessibilityLabel = "Show artwork"
    artworkButton.addAction(UIAction { [weak self] _ in
      guard let self, self.handedOver, self.content != nil else { return }
      self.delegate?.cellDidPlay(self.itemId)
    }, for: .primaryActionTriggered)
    contentView.addSubview(artworkButton)
    #endif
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
    #if SQUIRMY_GUEST_UI
    artworkButton.isHidden = content == nil
    #endif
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
      heart.apply(to: heartButton)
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
    #if SQUIRMY_GUEST_UI
    artworkButton.frame = artwork.frame
    #endif
    // Trailing buttons, 5 pt apart, each 44 pt square, centred on the lines on whole pixels, as Yoga centres them.
    let scale = traitCollection.displayScale > 0 ? traitCollection.displayScale : UIScreen.main.scale
    var trailing = bounds.width - inset
    let buttonY = top + ListMetrics.roundToPixel((rowHeight - 44) / 2, scale: scale)
    for button in [menuButton, heartButton] where !button.isHidden {
      trailing -= 44
      button.frame = CGRect(x: trailing, y: buttonY, width: 44, height: 44)
      trailing -= 5
    }
    if !statusButton.isHidden {
      let width = max(44, ceil(statusButton.intrinsicContentSize.width) + 16)
      trailing -= width
      statusButton.frame = CGRect(x: trailing, y: buttonY, width: width, height: 44)
      trailing -= 5
    }
    let textX = inset + size + 12
    let textWidth = max(0, trailing - textX)
    // As Now Playing's compact header sets them, so nothing moves when it hands the song over.
    let text = ListMetrics.nowText(category: category, status: content?.status != nil, scale: scale)
    titleLabel.frame = CGRect(x: textX, y: text.titleY, width: textWidth, height: text.titleHeight)
    detailLabel.frame = CGRect(x: textX, y: text.detailY, width: textWidth, height: text.detailHeight)
    linksButton.frame = CGRect(x: textX, y: top, width: textWidth, height: rowHeight)
  }

  override func preferredLayoutAttributesFitting(_ layoutAttributes: UICollectionViewLayoutAttributes) -> UICollectionViewLayoutAttributes {
    layoutAttributes
  }

  override var accessibilityElements: [Any]? {
    get {
      guard handedOver else { return [] }
      let elements: [UIView] = [linksButton.isHidden ? titleLabel : linksButton, statusButton, heartButton, menuButton]
      #if SQUIRMY_GUEST_UI
      return ([artworkButton] + elements).filter { !$0.isHidden }
      #else
      return elements.filter { !$0.isHidden }
      #endif
    }
    set {}
  }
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
 * The row of toggles (Shuffle, Repeat, Autoplay), a third of the width each, as Apple Music's
 * queue draws them: flat capsules on the stage, a quiet translucent fill while off and a solid fill
 * in the text colour while on, its symbol cut out of it. Not Liquid Glass: they are part of the
 * page, not controls floating over it.
 */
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
      button.set(symbol: toggle.symbol, on: toggle.active, colors: colors)
      button.accessibilityLabel = toggle.label
      button.accessibilityTraits = toggle.active ? [.button, .selected] : .button
    }
    setNeedsLayout()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    // 44 pt to touch, 36 pt drawn, 6 pt below the row; centred in the band.
    let top = ((bounds.height - 50) / 2).rounded()
    let spacing: CGFloat = 10
    guard !buttons.isEmpty else { return }
    let width = (bounds.width - spacing * CGFloat(buttons.count - 1)) / CGFloat(buttons.count)
    for (index, button) in buttons.enumerated() {
      button.frame = CGRect(x: CGFloat(index) * (width + spacing), y: top, width: width, height: 44)
    }
  }
}

/** The toggles' look: an on toggle's fill and the symbol cut out of it. */
enum ToggleLook {
  /** An on toggle is filled with the text colour, solid, as Apple Music's are. */
  static let onFill: CGFloat = 1
  /** An on toggle's symbol, cut out of its fill: black under white text, white under black. */
  static func inverse(of text: UIColor) -> UIColor {
    var white: CGFloat = 0
    var alpha: CGFloat = 0
    text.getWhite(&white, alpha: &alpha)
    return white > 0.5 ? UIColor.black.withAlphaComponent(0.88) : .white
  }
}

/**
 * One of the row of toggles: 44 pt to touch, a capsule 36 pt tall drawn inside it, the palette's
 * `chip` while off (the symbol in the text colour) and filled with the text colour while on (its
 * symbol cut out of it), dimming under the finger.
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
    let color = on ? ToggleLook.inverse(of: colors.text) : colors.text
    symbolView.image = UIImage(systemName: symbol, withConfiguration: UIImage.SymbolConfiguration(pointSize: 16, weight: .semibold))?
      .withTintColor(color, renderingMode: .alwaysOriginal)
    capsule.backgroundColor = on ? colors.text.withAlphaComponent(ToggleLook.onFill) : colors.chip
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
