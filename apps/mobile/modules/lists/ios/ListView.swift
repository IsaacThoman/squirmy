#if os(iOS)
import UIKit
#if SQUIRMY_GUEST_UI
typealias ListHostView = UIView
#else
import ExpoModulesCore
typealias ListHostView = ExpoView
#endif

/**
 * Holds the soft edge's pinned headings over the list. Only their buttons take touches; a drag
 * that starts anywhere else goes to the list beneath, so it scrolls as it does over a heading in it.
 */
final class EdgeOverlayView: UIView {
  /** The list whose top edge effect takes in the headings; nil for the hard edge. */
  weak var scrollView: UIScrollView? {
    didSet {
      guard #available(iOS 26.0, *) else { return }
      let existing = interactions.compactMap { $0 as? UIScrollEdgeElementContainerInteraction }.first
      if let scrollView {
        let interaction = existing ?? UIScrollEdgeElementContainerInteraction()
        interaction.scrollView = scrollView
        interaction.edge = .top
        if existing == nil { addInteraction(interaction) }
      } else if let existing {
        removeInteraction(existing)
      }
    }
  }

  override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
    let hit = super.hitTest(point, with: event)
    var view = hit
    while let current = view, current !== self {
      if current is UIControl { return hit }
      view = current.superview
    }
    return nil
  }
}

/** The collection view, which turns the system's top edge effect back on for the soft edge (the app hides it everywhere). */
final class ListCollectionView: UICollectionView {
  /**
   * The list lays nothing out by the safe area (its content insets are its own), and a cell's
   * views would otherwise each work out their safe area again whenever the cell moves.
   */
  override var safeAreaInsets: UIEdgeInsets { .zero }

  var softEdge = false {
    didSet { if softEdge != oldValue { updateEdgeEffect() } }
  }
  /** A row is carried by the collection view's interactive movement (a press and hold on the row). */
  private(set) var moving = false
  /** A row was picked up at this index path. */
  var onMovingBegan: ((IndexPath) -> Void)?
  /** The carried row is about to go back where it was. */
  var onMovingCanceled: (() -> Void)?
  var onMovingEnded: (() -> Void)?
  #if SQUIRMY_GUEST_UI
  var onLayout: (() -> Void)?
  #endif

  override func didMoveToWindow() {
    super.didMoveToWindow()
    #if SQUIRMY_GUEST_UI
    // The Clip doesn't install the phone's global scroll-edge hook.
    if #available(iOS 26, *), window != nil {
      for effect in [bottomEdgeEffect, leftEdgeEffect, rightEdgeEffect] where !effect.isHidden {
        effect.isHidden = true
      }
    }
    #endif
    updateEdgeEffect()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    // The scroll-view hook can hide the system effects again on the first layout in a window.
    if softEdge { updateEdgeEffect() }
    #if SQUIRMY_GUEST_UI
    onLayout?()
    #endif
  }

  private func updateEdgeEffect() {
    guard #available(iOS 26.0, *), window != nil else { return }
    let effect = topEdgeEffect
    #if SQUIRMY_GUEST_UI
    // The phone app's effect draws nothing here (`updateSoftMask`), but under SwiftUI it blurs
    // the rows, and stays on the song playing after the list snaps back to it.
    if !effect.isHidden { effect.isHidden = true }
    #else
    if softEdge, effect.style != .soft { effect.style = .soft }
    if effect.isHidden == softEdge { effect.isHidden = !softEdge }
    #endif
  }

  /**
   * A drag that starts on a browse tile, row or ⋯ scrolls the list, however long the finger rested
   * first: UIKit hands a control the touch after a short delay and then leaves it the touch,
   * where React Native's scroll view (and SwiftUI's) took it back once the finger moved.
   */
  override func touchesShouldCancel(in view: UIView) -> Bool {
    if view is BrowsePressControl || view is RowMenuButton { return true }
    return super.touchesShouldCancel(in: view)
  }

  override func beginInteractiveMovementForItem(at indexPath: IndexPath) -> Bool {
    let began = super.beginInteractiveMovementForItem(at: indexPath)
    if began {
      moving = true
      onMovingBegan?(indexPath)
    }
    return began
  }

  override func endInteractiveMovement() {
    super.endInteractiveMovement()
    endMoving()
  }

  override func cancelInteractiveMovement() {
    onMovingCanceled?()
    super.cancelInteractiveMovement()
    endMoving()
  }

  func endMoving() {
    guard moving else { return }
    moving = false
    onMovingEnded?()
  }
}

/**
 * A native list (iOS): a `UICollectionView` whose sections, rows and headings come from
 * `ListRegistry`, with headings that pin (`PinnedListLayout`),
 * rows that can be reordered within their section (or between the sections of a `moveGroup`),
 * menus built only when they open, and covers from the host's cache. Rows are UIKit cells,
 * recycled as they scroll.
 *
 * What it sends back are actions (`onAction`, `onMove`, `onMenuRequest`), which rows are near
 * the view (`onVisibleRange`, so JavaScript loads only what is about to be seen), and where it
 * came to rest (`onRest`).
 */
final class ListView: ListHostView, UICollectionViewDelegate, UICollectionViewDataSourcePrefetching, PinnedListLayoutSource,
  ListCellDelegate, ListHeaderDelegate, ListSlotOwner {
  #if SQUIRMY_GUEST_UI
  // On iPad the system can retarget a tap on the floating Back button
  // to the artist image beneath it. Keep that spot out of the scroll view.
  var backButtonFrame: CGRect = .null
  override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
    !backButtonFrame.contains(point) && super.point(inside: point, with: event)
  }
  var nativeScrollView: UIScrollView { collectionView }
  var onAction: ([String: Any]) -> Void = { _ in }
  var onMove: ([String: Any]) -> Void = { _ in }
  var onMenuRequest: ([String: Any]) -> Void = { _ in }
  var onVisibleRange: ([String: Any]) -> Void = { _ in }
  var onRest: ([String: Any]) -> Void = { _ in }
  #else
  // Expo looks for these properties on the registered view itself, via Mirror.
  let onAction = EventDispatcher()
  let onMove = EventDispatcher()
  let onMenuRequest = EventDispatcher()
  let onVisibleRange = EventDispatcher()
  let onRest = EventDispatcher()
  #endif

  private let layout = PinnedListLayout()
  /** The layout in list mode (`layoutMode`), made when it is first chosen. */
  private var listLayout: ListModeLayout?
  private let collectionView: ListCollectionView
  private var dataSource: UICollectionViewDiffableDataSource<String, String>!
  private var store: ListRegistry.Store?
  private var snapshot: ListSnapshot?
  private var specs: [String: SectionSpec] = [:]
  /** Each row's section, for its kind and whether it reorders. */
  private var sectionOfItem: [String: String] = [:]
  private var pendingSnapshot: ListSnapshot?
  private var colors = ListColors(ListTheme())
  private var category: UIContentSizeCategory = .large
  /** Heights worked out so far, with the width each was worked out for. */
  private var heights: [String: (width: CGFloat, height: CGFloat)] = [:]
  /** List mode: rows UIKit has configured and may hold a cached self-sized height for. */
  private var measuredItems = Set<String>()
  /** List mode: cached `.absolute` row heights for `tiles` sections, invalidated when tile metrics change. */
  private var browseAbsoluteHeights: [String: CGFloat] = [:]
  /** The list has been put on `home` once; from then on it keeps its place as the data changes. */
  private var placed = false
  private var lastRanges: [String: [Int]] = [:]
  /** Where the list was when the rows near the view were last looked up (list mode). */
  private var rangesOffset: CGFloat = -.greatestFiniteMagnitude
  /** Covers loading ahead of the scroll, by row id. */
  private var prefetches: [String: ListArtworkOperation] = [:]
  /** The soft edge's pinned headings, drawn over the list (see `EdgeOverlayView`), by header id. */
  private let overlay = EdgeOverlayView()
  private var overlayHeaders: [String: UICollectionReusableView] = [:]
  /** Where each rail was scrolled to, by its row id, while its cell shows another (`RailCell`). */
  var railOffsets: [String: CGFloat] = [:]
  /** React Native slots in the list (`ListSlotView`), by name, each in its container among the collection view's subviews. */
  private var slotContainers: [String: ListSlotContainer] = [:]
  /** Slots drawn over the list rather than in it, in containers that cover the list. */
  private var overlaySlots: [ListSlotContainer] = []
  static let slotKind = "slot"

  var listId: String? {
    didSet {
      guard listId != oldValue else { return }
      if let oldValue { ListRegistry.shared.store(oldValue).view = nil }
      measuredItems.removeAll()
      browseAbsoluteHeights.removeAll()
      crossMoved = nil
      pendingSnapshot = nil
      guard let listId else { return }
      let store = ListRegistry.shared.store(listId)
      store.view = self
      self.store = store
      if let snapshot = store.snapshot { apply(snapshot: snapshot) }
    }
  }

  var theme = ListTheme() {
    didSet {
      guard theme != oldValue else { return }
      colors = ListColors(theme)
      reconfigureVisible()
      // The list's separators take the theme's colour.
      if isListMode { collectionView.collectionViewLayout.invalidateLayout() }
    }
  }

  /** `clip`: rows are cut off under a pinned heading. `soft`: they scroll on under it, under the system's soft edge. */
  var headerMode = "clip" {
    didSet {
      guard headerMode != oldValue else { return }
      collectionView.softEdge = headerMode == "soft"
      overlay.scrollView = collectionView.softEdge ? collectionView : nil
      layout.invalidateLayout()
      reconfigureVisible()
      collectionView.layoutIfNeeded()
      updateOverlay()
    }
  }

  /** Each new value puts the list back on `home`, as Apple Music's queue opens on the song playing. */
  var homeRequest = 0 {
    didSet {
      if homeRequest != oldValue { goHome() }
    }
  }

  /**
   * `pinned` (the default): headings that pin and rows cut under them (`PinnedListLayout`), the
   * queue's. `list`: the system's list (a compositional list layout, as SwiftUI's `List` is),
   * with its separators, swipe actions and reorder handles, for pages of songs.
   */
  var layoutMode = "pinned" {
    didSet {
      guard layoutMode != oldValue else { return }
      measuredItems.removeAll()
      browseAbsoluteHeights.removeAll()
      if layoutMode == "list" {
        let listLayout = self.listLayout ?? makeListLayout()
        self.listLayout = listLayout
        collectionView.setCollectionViewLayout(listLayout, animated: false)
        // UIKit prepares cells ahead of the scroll in what it takes for idle time, and in the list
        // layout each one is measured too: on a phone a batch of them ran past the frame (most of
        // the long frames of a flung list). Cells come as they scroll in, and covers are loaded
        // ahead from the rows near the view (`preloadCovers`).
        collectionView.isPrefetchingEnabled = false
      } else {
        collectionView.setCollectionViewLayout(layout, animated: false)
        collectionView.isPrefetchingEnabled = true
      }
      if let snapshot { apply(snapshot: snapshot) }
    }
  }

  private var isListMode: Bool { layoutMode == "list" }

  /** Rows of sections that reorder show their handles, and can be dragged by them (list mode). */
  var editing = false {
    didSet {
      guard editing != oldValue else { return }
      collectionView.isEditing = editing
    }
  }

  /** Now Playing covers the list: the playing bars hold still. */
  var covered = false {
    didSet {
      guard covered != oldValue else { return }
      for case let cell as SongRowCell in collectionView.visibleCells { cell.setCovered(covered) }
    }
  }

  /** The list scrolls (false: a short list inside a page that scrolls, as tall as its rows). */
  var scrollEnabled = true {
    didSet { collectionView.isScrollEnabled = scrollEnabled }
  }

  /**
   * The list is as tall as its rows and slots (a short list inside a page that scrolls): it tells
   * React Native its height, worked out from its rows' content as the list itself lays them out.
   */
  var fitsContent = false {
    didSet { if fitsContent != oldValue { fitHeight() } }
  }
  private(set) var fittedHeight: CGFloat = -1

  private func fitHeight() {
    guard fitsContent, let snapshot, bounds.width > 0 else { return }
    let scale = displayScale
    var height = CGFloat(snapshot.bottomPadding ?? 0)
    for section in snapshot.sections {
      if let slot = section.slot { height += slotHeight(slot) }
      let width = bounds.width - CGFloat(section.inset ?? 0) - CGFloat(section.insetTrailing ?? section.inset ?? 0)
      for item in section.items where sectionOfItem[item] == section.id {
        let content = store?.items[item]
        height += SongRowLayout(content?.song, width: width, category: category, scale: scale, showMenu: content?.menu != false).height
      }
    }
    height = ceil(height * scale) / scale
    guard abs(height - fittedHeight) > 0.1 else { return }
    fittedHeight = height
    #if SQUIRMY_GUEST_UI
    invalidateIntrinsicContentSize()
    #else
    setShadowNodeSize(-1, height: Float(height))
    #endif
  }

  /**
   * The song playing's row shows, or is left to the player's own artwork and compact header while
   * they are on their way in or out (`NowPlayingCell.handedOver`).
   */
  var nowPlayingRowShown = true {
    didSet {
      guard nowPlayingRowShown != oldValue else { return }
      for case let cell as NowPlayingCell in collectionView.visibleCells { cell.handedOver = nowPlayingRowShown }
    }
  }

  #if SQUIRMY_GUEST_UI
  override var intrinsicContentSize: CGSize {
    CGSize(width: UIView.noIntrinsicMetric, height: fitsContent ? fittedHeight : UIView.noIntrinsicMetric)
  }

  override init(frame: CGRect) {
    collectionView = ListCollectionView(frame: .zero, collectionViewLayout: layout)
    super.init(frame: frame)
    setUpList()
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }
  #else
  required init(appContext: AppContext? = nil) {
    collectionView = ListCollectionView(frame: .zero, collectionViewLayout: layout)
    super.init(appContext: appContext)
    setUpList()
  }
  #endif

  private func setUpList() {
    layout.source = self
    collectionView.backgroundColor = .clear
    collectionView.contentInsetAdjustmentBehavior = .never
    collectionView.showsVerticalScrollIndicator = false
    collectionView.alwaysBounceVertical = true
    collectionView.delegate = self
    #if SQUIRMY_GUEST_UI
    // SwiftUI can send the snapshot before the first layout. A resized pane or
    // header can also reveal more rows without changing the scroll offset.
    var lastSize: (CGSize, CGSize) = (.zero, .zero)
    collectionView.onLayout = { [weak self] in
      guard let self else { return }
      let size = (self.collectionView.bounds.size, self.collectionView.contentSize)
      if size != lastSize {
        lastSize = size
        self.rangesOffset = -.greatestFiniteMagnitude
      }
      self.reportVisibleRange(force: false)
    }
    #endif
    collectionView.prefetchDataSource = self
    collectionView.allowsSelection = false
    // A drag puts the keyboard away, as the browse screens' lists did (Find in your library, Search).
    collectionView.keyboardDismissMode = .onDrag
    collectionView.onMovingBegan = { [weak self] indexPath in
      guard let self, let id = self.dataSource.itemIdentifier(for: indexPath) else { return }
      self.carried = (id, indexPath, indexPath)
    }
    collectionView.onMovingCanceled = { [weak self] in
      // UIKit puts the row back and lays the list out from the data source's order again.
      self?.carried = nil
    }
    collectionView.onMovingEnded = { [weak self] in
      self?.carried = nil
      self?.reorderingItems.removeAll()
      self?.movingEnded()
    }
    addSubview(collectionView)
    addSubview(overlay)
    overlay.clipsToBounds = true
    category = steppedCategory
    configureDataSource()
  }

  deinit {
    prefetches.values.forEach { $0.cancel() }
    if let listId {
      let registry = ListRegistry.shared
      DispatchQueue.main.async { if registry.existing(listId)?.view == nil { registry.setShift(listId, nil) } }
    }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    // A page frozen behind another (`BrowseStack`) is hidden with React's `display: none`, which
    // lays the list out at no size. Taking that size let the collection view drop every cell, and
    // the page came back to the front without its rows for a few frames while they were made again
    // (an album's songs, on a tab's return). The list keeps its last real size until it has one again.
    if collectionView.frame != bounds && !bounds.isEmpty {
      keepingPlace {
        collectionView.frame = bounds
        overlay.frame = bounds
      }
      placeIfNeeded()
    }
    for container in overlaySlots {
      container.frame = bounds
      bringSubviewToFront(container)
    }
    revealOverlays()
    fitHeight()
  }

  /**
   * Steps above the reader's text size the rows are drawn at: the queue in an iPad's side pane is
   * read from further away, as the player's own type is set larger there (`textStep`, from JS).
   */
  var textStep = 0 {
    didSet { if textStep != oldValue { applyCategory() } }
  }

  private var steppedCategory: UIContentSizeCategory {
    ListMetrics.stepped(traitCollection.preferredContentSizeCategory, by: textStep)
  }

  override func traitCollectionDidChange(_ previous: UITraitCollection?) {
    super.traitCollectionDidChange(previous)
    applyCategory()
  }

  private func applyCategory() {
    let next = steppedCategory
    guard next != category else { return }
    keepingPlace {
      category = next
      heights.removeAll()
      browseAbsoluteHeights.removeAll()
      reconfigureVisible()
      if isListMode {
        // Every row is measured again at the new text size; under a carried row, once it is down.
        if isMoving { remeasureWhenDropped = true } else { remeasureRows() }
      } else {
        layout.invalidateLayout()
      }
    }
    fitHeight()
  }

  // MARK: Data

  private func configureDataSource() {
    let queueRow = UICollectionView.CellRegistration<QueueRowCell, String> { [weak self] cell, _, id in
      guard let self else { return }
      cell.delegate = self
      self.configure(cell, id: id)
    }
    let nowPlaying = UICollectionView.CellRegistration<NowPlayingCell, String> { [weak self] cell, _, id in
      guard let self else { return }
      if self.isListMode { self.measuredItems.insert(id) }
      cell.delegate = self
      cell.configure(id: id, content: self.store?.items[id], colors: self.colors, category: self.category)
      cell.handedOver = self.nowPlayingRowShown
    }
    let songRow = UICollectionView.CellRegistration<SongRowCell, String> { [weak self] cell, _, id in
      guard let self else { return }
      cell.delegate = self
      self.configure(cell, id: id)
    }
    let slotSpacer = UICollectionView.SupplementaryRegistration<ListSlotSpacer>(elementKind: Self.slotKind) { _, _, _ in }
    let heading = UICollectionView.SupplementaryRegistration<HeadingView>(elementKind: PinnedListLayout.headerKind) { _, _, _ in }
    let toggles = UICollectionView.SupplementaryRegistration<TogglesView>(elementKind: PinnedListLayout.headerKind) { _, _, _ in }

    let browse = BrowseRegistrations(list: self)
    dataSource = UICollectionViewDiffableDataSource<String, String>(collectionView: collectionView) { [weak self] collectionView, indexPath, id in
      let kind = self?.sectionOfItem[id].flatMap { self?.specs[$0]?.kind }
      if let cell = browse.cell(collectionView, indexPath: indexPath, id: id, kind: kind) { return cell }
      if kind == "nowPlaying" {
        return collectionView.dequeueConfiguredReusableCell(using: nowPlaying, for: indexPath, item: id)
      }
      if kind == "song" {
        return collectionView.dequeueConfiguredReusableCell(using: songRow, for: indexPath, item: id)
      }
      return collectionView.dequeueConfiguredReusableCell(using: queueRow, for: indexPath, item: id)
    }
    dataSource.supplementaryViewProvider = { [weak self] collectionView, kind, indexPath in
      if kind == Self.slotKind { return collectionView.dequeueConfiguredReusableSupplementary(using: slotSpacer, for: indexPath) }
      guard let self, let sectionId = self.dataSource.sectionIdentifier(for: indexPath.section),
            let spec = self.specs[sectionId], let header = spec.header else { return nil }
      let content = self.store?.items[header]
      if spec.headerKind == "toggles" {
        let view = collectionView.dequeueConfiguredReusableSupplementary(using: toggles, for: indexPath)
        view.delegate = self
        view.configure(id: header, content: content, colors: self.colors)
        return view
      }
      let view = collectionView.dequeueConfiguredReusableSupplementary(using: heading, for: indexPath)
      view.delegate = self
      view.configure(id: header, content: content, colors: self.colors, category: self.category)
      return view
    }
    dataSource.reorderingHandlers.canReorderItem = { [weak self] id in
      guard let self, let section = self.sectionOfItem[id] else { return false }
      return self.specs[section]?.reorder == true
    }
    dataSource.reorderingHandlers.didReorder = { [weak self] transaction in
      self?.didReorder(transaction)
    }
  }

  /**
   * Rows the cells say are being carried (their `isReordering` state). The reorder handle and the
   * press and hold both go through the collection view's interactive movement (checked with a log,
   * which `ListCollectionView.moving` follows); this also holds the data back should UIKit ever
   * carry a row another way. Cleared when the movement ends, so a cell that went away mid-drag
   * can't hold the list's data back for good.
   */
  private var reorderingItems = Set<String>()

  /** A row is being dragged to another place: the list's data waits until it is dropped. */
  private var isMoving: Bool { collectionView.moving || !reorderingItems.isEmpty }
  var isMovingRows: Bool { isMoving }

  func cell(_ id: String, reordering: Bool) {
    if reordering { reorderingItems.insert(id) } else { reorderingItems.remove(id) }
    if !reordering { movingEnded() }
  }

  /** Once the row is down and UIKit has put it in its place, the data that came meanwhile goes in. */
  private func movingEnded() {
    DispatchQueue.main.async { [weak self] in
      guard let self, !self.isMoving else { return }
      self.applyPendingSnapshot()
      if self.isListMode, !self.pendingReconfigure.isEmpty {
        var diffable = self.dataSource.snapshot()
        let valid = self.pendingReconfigure.filter { diffable.indexOfItem($0) != nil }
        self.pendingReconfigure.removeAll()
        if !valid.isEmpty {
          diffable.reconfigureItems(Array(valid))
          let visibleIds = Set(self.collectionView.visibleCells.compactMap { ($0 as? SongRowCell)?.itemId })
          for id in valid where !visibleIds.contains(id) { self.measuredItems.remove(id) }
          self.dataSource.apply(diffable, animatingDifferences: false)
        }
      }
      if self.remeasureWhenDropped {
        self.remeasureWhenDropped = false
        self.remeasureRows()
        self.fitHeight()
      }
    }
  }

  /** The text size changed while a row was carried: the rows are measured again once it is down. */
  private var remeasureWhenDropped = false

  /** List mode: every row measured again (another text size). */
  private func remeasureRows() {
    guard let listLayout else { return }
    measuredItems.removeAll()
    var diffable = dataSource.snapshot()
    diffable.reconfigureItems(diffable.itemIdentifiers)
    dataSource.apply(diffable, animatingDifferences: false)
    listLayout.invalidateLayout()
  }

  func apply(snapshot next: ListSnapshot) {
    // A snapshot applied under a carried row would pull the row out from under the finger, or
    // trip UIKit's bookkeeping for the move: it waits, and only the latest one goes in.
    if isMoving {
      pendingSnapshot = next
      return
    }
    if applyIncrementalAppendIfPossible(next) { return }
    snapshot = next
    installBrowseTouches(next)
    specs = Dictionary(next.sections.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    var items: [String: String] = [:]
    var diffable = NSDiffableDataSourceSnapshot<String, String>()
    var sections = Set<String>()
    for section in next.sections where sections.insert(section.id).inserted {
      diffable.appendSections([section.id])
      // Row ids must be unique across the list, or the data source throws: a repeated one keeps
      // its first place. (Section ids are another namespace: the song playing's row and its
      // section are both `now`.)
      var seen = Set<String>()
      let unique = section.items.filter { items[$0] == nil && seen.insert($0).inserted }
      assert(unique.count == section.items.count, "a list's row ids repeat")
      diffable.appendItems(unique, toSection: section.id)
      for item in unique { items[item] = section.id }
    }
    // A row dropped into another section comes back under the id the snapshot gives it there: it
    // stays where it was dropped, rather than fade out and in again.
    var renamed: [String: String] = [:]
    // (Until a snapshot without its old id comes: one sent meanwhile still has it.)
    if let moved = crossMoved {
      if items[moved.id] == nil {
        crossMoved = nil
        let current = Set(dataSource.snapshot().itemIdentifiers)
        if let id = ListMoves.renamed(moved.id, into: moved.section, current: current, next: next.sections.map { ($0.id, $0.items) }) {
          renamed[id] = moved.id
          if let height = heights[moved.id] { heights[id] = height }
          if measuredItems.contains(moved.id) { measuredItems.insert(id) }
        }
      } else if items[moved.id] == moved.section {
        crossMoved = nil
      }
    }
    sectionOfItem = items
    browseAbsoluteHeights = browseAbsoluteHeights.filter { specs[$0.key]?.kind == "tiles" }
    // Heights of rows that left are forgotten; headings keep theirs.
    let headers = Set(next.sections.compactMap(\.header))
    heights = heights.filter { items[$0.key] != nil || headers.contains($0.key) }
    if isListMode {
      if !measuredItems.isEmpty { measuredItems = measuredItems.filter { items[$0] != nil } }
    } else {
      measuredItems.removeAll()
    }
    for (header, view) in overlayHeaders where !headers.contains(header) {
      view.removeFromSuperview()
      overlayHeaders.removeValue(forKey: header)
    }
    // Rows added or taken away above the view (a song finishes and joins the history) leave
    // the view where it was relative to `home`, as the page kept its place on the song playing.
    let homeBefore = isListMode ? nil : layout.homeY
    let offsetFromHome = placed ? homeBefore.map { collectionView.contentOffset.y - $0 } : nil
    // With `home` scrolled up out of the view, the first row in view that stays keeps its place
    // instead: a song added to Next in queue, between `home` and the view, pushes nothing down.
    let anchor = offsetFromHome.flatMap { $0 > 0 ? anchorInView(staying: items) : nil }
    if isListMode {
      collectionView.contentInset.bottom = CGFloat(next.bottomPadding ?? 0)
      // Rows whose content changed while their section was another shape are drawn again.
      let reconfigured = pendingReconfigure.filter { items[$0] != nil }
      diffable.reconfigureItems(Array(reconfigured))
      pendingReconfigure.removeAll()
      measuredItems.subtract(reconfigured)
    }
    // Rows only taken away (a swipe, Remove, Clear) or only put back (Undo, Add to queue) move:
    // the others close the gap or make room, as the system's lists do. Anything else is set at once.
    let animates = !isListMode && placed && collectionView.window != nil && !UIAccessibility.isReduceMotionEnabled
      && Self.animatesChange(from: dataSource.snapshot().itemIdentifiers, to: diffable.itemIdentifiers, renamed: renamed)
    let update: () -> Void = {
      if animates {
        self.layout.capturesNextUpdate = true
        self.layout.renamed = renamed
      }
      self.dataSource.apply(diffable, animatingDifferences: animates)
      // A set of every row id of a long list is made only when rows wait to be forgotten (they did while a row was carried).
      if let store = self.store, !store.retired.isEmpty { store.purgeRetired(keeping: Set(items.keys).union(headers)) }
      // The data source has the list's own layout lay out what changed; the pinned layout lays out everything again.
      if !self.isListMode { self.layout.invalidateLayout() }
      self.collectionView.layoutIfNeeded()
      if animates { self.layout.endAnimatedUpdate() }
      // A section that gains or loses its second row gains or loses its reorder handles; headings
      // are supplementary views, which the data source does not reconfigure.
      self.reconfigureVisible()
      // Rows above the view went or came: the view keeps its place relative to `home` (or the
      // row it anchors on), moving with the rows (when animated) so those below stay where they are.
      if let anchor, let path = self.dataSource.indexPath(for: anchor.id),
         let frame = self.layout.layoutAttributesForItem(at: path)?.frame {
        if frame.minY - anchor.top != self.collectionView.contentOffset.y { self.setOffset(frame.minY - anchor.top) }
      } else if let offsetFromHome, let homeAfter = self.layout.homeY, homeAfter != homeBefore {
        self.setOffset(homeAfter + offsetFromHome)
      }
    }
    if animates {
      UIView.animate(withDuration: Self.changeDuration, delay: 0, usingSpringWithDamping: 1, initialSpringVelocity: 0,
                     options: [.allowUserInteraction, .beginFromCurrentState], animations: update)
    } else {
      update()
    }
    placeIfNeeded()
    reportVisibleRange(force: true)
    updateOverlay()
    positionSlots()
    fitHeight()
  }

  /**
   * Incremental append-only fast path for list-mode pagination: when section order, list settings,
   * and section metadata are unchanged and sections only supplied `append`, append just the new
   * tail ids directly instead of rebuilding `sectionOfItem`, `seen`, `heights`, and the full
   * diffable snapshot across thousands of existing items.
   */
  private func applyIncrementalAppendIfPossible(_ next: ListSnapshot) -> Bool {
    guard isListMode,
          pendingReconfigure.isEmpty,
          crossMoved == nil,
          let previous = snapshot,
          let appends = next.incrementalAppends,
          previous.home == next.home,
          previous.snapsToHome == next.snapsToHome,
          previous.bottomPadding == next.bottomPadding,
          previous.swipes == next.swipes,
          previous.fullSwipe == next.fullSwipe,
          previous.sections.count == next.sections.count else { return false }
    for (oldSection, newSection) in zip(previous.sections, next.sections) {
      guard oldSection.sameMetadata(as: newSection),
            appends[newSection.id] != nil,
            newSection.items.count >= oldSection.items.count else { return false }
    }
    snapshot = next
    installBrowseTouches(next)
    var diffable = dataSource.snapshot()
    var appendedAny = false
    for section in next.sections {
      specs[section.id] = section
      guard let addedCount = appends[section.id], addedCount > 0 else { continue }
      let tail = section.items.suffix(addedCount)
      var seen = Set<String>()
      seen.reserveCapacity(addedCount)
      let unique = tail.filter { sectionOfItem[$0] == nil && seen.insert($0).inserted }
      guard !unique.isEmpty else { continue }
      diffable.appendItems(unique, toSection: section.id)
      for item in unique { sectionOfItem[item] = section.id }
      appendedAny = true
    }
    if appendedAny {
      dataSource.apply(diffable, animatingDifferences: false)
      collectionView.layoutIfNeeded()
    }
    if let store, !store.retired.isEmpty {
      let headers = Set(next.sections.compactMap(\.header))
      store.purgeRetired(keeping: Set(sectionOfItem.keys).union(headers))
    }
    placeIfNeeded()
    reportVisibleRange(force: true)
    positionSlots()
    fitHeight()
    return true
  }

  /**
   * The topmost row wholly in view, below any pinned heading, that `items` keeps, and how far
   * below the view's top it is. `partly`: a row whose top is above the view will do.
   */
  private func anchorInView(staying items: [String: String], partly: Bool = false) -> (id: String, top: CGFloat)? {
    let top = collectionView.contentOffset.y
    var best: (id: String, top: CGFloat)?
    for path in collectionView.indexPathsForVisibleItems {
      guard let id = dataSource.itemIdentifier(for: path), items[id] != nil,
            let attributes = layout.layoutAttributesForItem(at: path) as? ListLayoutAttributes,
            !attributes.isHidden, attributes.clipTop == 0, partly || attributes.frame.minY >= top,
            best.map({ attributes.frame.minY - top < $0.top }) ?? true else { continue }
      best = (id, attributes.frame.minY - top)
    }
    return best
  }

  /** How long rows take to close a gap or open one. */
  static let changeDuration: TimeInterval = 0.4
  /** The most rows a change can take away or put back and still be animated. */
  static let animatedChangeLimit = 100

  /**
   * Whether going from rows `old` to `new` is animated: only rows taken away, or only rows put
   * in, the others keeping their order, and not too many of them.
   */
  static func animatesChange(from old: [String], to new: [String], renamed: [String: String] = [:]) -> Bool {
    // A row that only came back under another id (dropped into another section) moves as itself.
    let new = renamed.isEmpty ? new : new.map { renamed[$0] ?? $0 }
    if !renamed.isEmpty, old == new { return true }
    guard old != new, abs(old.count - new.count) <= animatedChangeLimit else { return false }
    let (short, long) = old.count < new.count ? (old, new) : (new, old)
    var index = long.startIndex
    for id in short {
      guard let found = long[index...].firstIndex(of: id) else { return false }
      index = long.index(after: found)
    }
    return true
  }

  /** Rows to draw again with the next snapshot (list mode). */
  private var pendingReconfigure = Set<String>()

  private func applyPendingSnapshot() {
    guard let pending = pendingSnapshot else { return }
    pendingSnapshot = nil
    apply(snapshot: pending)
  }

  /** Content for these rows and headings arrived or changed: redraw the ones on screen, and lay out again if one's height changed. */
  func itemsChanged(_ ids: [String]) {
    if isListMode {
      listItemsChanged(ids)
      return
    }
    var relayout = false
    let wraps = ListMetrics.rowWraps(category)
    for id in ids where sectionOfItem[id] != nil || isHeader(id) {
      if let old = heights.removeValue(forKey: id) {
        let new = isHeader(id) ? headerHeight(id, width: old.width) : itemHeight(id, width: old.width)
        if abs(new - old.height) > 0.5 { relayout = true }
      } else if wraps, !isHeader(id), let frame = layout.frame(of: id) {
        // Windowed Accessibility rows may arrive for the first time while still carrying an estimated height.
        let new = itemHeight(id, width: frame.width)
        if abs(new - frame.height) > 0.5 { relayout = true }
      }
    }
    let changed = Set(ids)
    for cell in collectionView.visibleCells {
      if let id = browseItemId(cell), changed.contains(id) {
        configureBrowse(cell, id: id)
      } else if let row = cell as? QueueRowCell, changed.contains(row.itemId) {
        configure(row, id: row.itemId)
      } else if let song = cell as? SongRowCell, changed.contains(song.itemId) {
        configure(song, id: song.itemId)
      } else if let now = cell as? NowPlayingCell, changed.contains(now.itemId) {
        now.configure(id: now.itemId, content: store?.items[now.itemId], colors: colors, category: category)
      }
    }
    if ids.contains(where: isHeader) { reconfigureVisibleHeaders() }
    if relayout {
      let homeBefore = layout.homeY
      let offsetFromHome = placed ? homeBefore.map { collectionView.contentOffset.y - $0 } : nil
      let shouldAnchor = placed && !isMoving && (offsetFromHome.map { abs($0) >= 1 } ?? (collectionView.contentOffset.y > 0))
      let anchor = shouldAnchor ? (anchorInView(staying: sectionOfItem) ?? anchorInView(staying: sectionOfItem, partly: true)) : nil
      layout.invalidateLayout()
      collectionView.layoutIfNeeded()
      if let anchor, let path = dataSource.indexPath(for: anchor.id),
         let frame = layout.layoutAttributesForItem(at: path)?.frame {
        if abs(frame.minY - anchor.top - collectionView.contentOffset.y) > 0.01 {
          setOffset(frame.minY - anchor.top)
        }
        if layout.hasEstimatedItems {
          let bounds = collectionView.bounds
          let window = CGRect(x: 0, y: collectionView.contentOffset.y - bounds.height, width: bounds.width, height: bounds.height * 3)
          layout.refineVisible(in: window, anchorY: collectionView.contentOffset.y)
          collectionView.layoutIfNeeded()
          if let updated = layout.layoutAttributesForItem(at: path)?.frame,
             abs(updated.minY - anchor.top - collectionView.contentOffset.y) > 0.01 {
            setOffset(updated.minY - anchor.top)
          }
        }
      } else if !isMoving, let offsetFromHome, let homeAfter = layout.homeY, homeAfter != homeBefore {
        setOffset(homeAfter + offsetFromHome)
      }
      updateOverlay()
    }
    placeIfNeeded()
  }

  /** Content width of a song row in `spec` after subtracting section horizontal insets. */
  private func songRowWidth(for spec: SectionSpec?) -> CGFloat {
    max(0, collectionView.bounds.width - CGFloat(spec?.inset ?? 0) - CGFloat(spec?.insetTrailing ?? spec?.inset ?? 0))
  }

  /**
   * List mode: rows on screen whose content changed are drawn again in place; any row whose
   * measured height or separator changed (or an off-screen song row UIKit has already measured
   * whose cached self-sized height may now be stale) is reconfigured through the data source so
   * the list measures it again. Unmeasured off-screen rows are skipped until UIKit dequeues them.
   */
  private func listItemsChanged(_ ids: [String]) {
    defer { fitHeight() }
    browseItemsChanged(ids)
    var visible: [String: SongRowCell] = [:]
    for case let cell as SongRowCell in collectionView.visibleCells { visible[cell.itemId] = cell }
    var relayout: [String] = []
    var seen = Set<String>()
    let trailing = editing ? SongRowCell.editingRoom : 0
    for id in ids where seen.insert(id).inserted {
      guard let sectionId = sectionOfItem[id], let spec = specs[sectionId],
            !BrowseRegistrations.kinds.contains(spec.kind ?? "") else { continue }
      if let cell = visible[id] {
        let beforeItem = cell.content
        let before = beforeItem?.song
        configure(cell, id: id)
        let afterItem = store?.items[id]
        let after = afterItem?.song
        let width = cell.contentView.bounds.width > 0 ? cell.contentView.bounds.width : songRowWidth(for: spec)
        let beforeHeight = SongRowLayout(before, width: width, category: category, scale: displayScale, trailing: trailing, editing: editing, showMenu: beforeItem?.menu != false).height
        let afterHeight = SongRowLayout(after, width: width, category: category, scale: displayScale, trailing: trailing, editing: editing, showMenu: afterItem?.menu != false).height
        if before?.separator != after?.separator
          || abs(beforeHeight - afterHeight) > 0.5
          || (cell.bounds.height > 0 && abs(afterHeight - cell.bounds.height) > 0.5) {
          relayout.append(id)
        }
      } else if measuredItems.contains(id) {
        // An off-screen song row UIKit has already measured may hold a cached self-sized height;
        // reconfiguring clears that cache without instantiating a cell until it appears.
        relayout.append(id)
      }
    }
    if ids.contains(where: isHeader) { reconfigureVisibleHeaders() }
    guard !relayout.isEmpty else { return }
    if isMoving {
      pendingReconfigure.formUnion(relayout)
      return
    }
    var diffable = dataSource.snapshot()
    let valid = relayout.filter { diffable.indexOfItem($0) != nil }
    guard !valid.isEmpty else { return }
    diffable.reconfigureItems(valid)
    for id in valid where visible[id] == nil { measuredItems.remove(id) }
    dataSource.apply(diffable, animatingDifferences: false)
  }

  private func configure(_ cell: SongRowCell, id: String) {
    if isListMode { measuredItems.insert(id) }
    let section = sectionOfItem[id].flatMap { specs[$0] }
    let content = store?.items[id]
    // The row's actions for VoiceOver: each swipe once, should an action be on both edges.
    var named = Set<String>()
    let swipes = ((content?.song?.leading ?? []) + (content?.song?.trailing ?? [])).filter { named.insert($0).inserted }
    cell.configure(id: id, content: content, colors: colors, reorders: section?.reorder == true, category: category, covered: covered,
                   separatorTrailing: CGFloat(section?.separatorTrailing ?? 0), swipes: swipes.compactMap { snapshot?.swipes?[$0] })
  }

  private func isHeader(_ id: String) -> Bool {
    snapshot?.sections.contains { $0.header == id } ?? false
  }

  private func configure(_ cell: QueueRowCell, id: String) {
    if isListMode { measuredItems.insert(id) }
    let section = sectionOfItem[id].flatMap { specs[$0] }
    let content = store?.items[id]
    let swipes = { (ids: [String]?) -> [SwipeSpec] in (ids ?? []).compactMap { self.snapshot?.swipes?[$0] } }
    cell.configure(id: id, content: content, colors: colors, reorders: section?.reorder == true, category: category,
                   leading: swipes(content?.leading), trailing: swipes(content?.trailing), fullSwipe: Set(snapshot?.fullSwipe ?? []))
  }

  private func reconfigureVisible() {
    for cell in collectionView.visibleCells {
      if let id = browseItemId(cell) {
        configureBrowse(cell, id: id)
      } else if let row = cell as? QueueRowCell {
        configure(row, id: row.itemId)
      } else if let song = cell as? SongRowCell {
        configure(song, id: song.itemId)
      } else if let now = cell as? NowPlayingCell {
        now.configure(id: now.itemId, content: store?.items[now.itemId], colors: colors, category: category)
      }
    }
    reconfigureVisibleHeaders()
  }

  private func reconfigureVisibleHeaders() {
    reconfigureOverlay()
    for view in collectionView.visibleSupplementaryViews(ofKind: PinnedListLayout.headerKind) {
      if let heading = view as? HeadingView {
        heading.configure(id: heading.itemId, content: store?.items[heading.itemId], colors: colors, category: category)
      } else if let toggles = view as? TogglesView {
        toggles.configure(id: toggles.itemId, content: store?.items[toggles.itemId], colors: colors)
      }
    }
    // A heading made before its section's header id was known is set up again from its index path.
    for indexPath in collectionView.indexPathsForVisibleSupplementaryElements(ofKind: PinnedListLayout.headerKind) {
      guard let sectionId = dataSource.sectionIdentifier(for: indexPath.section), let header = specs[sectionId]?.header else { continue }
      let view = collectionView.supplementaryView(forElementKind: PinnedListLayout.headerKind, at: indexPath)
      if let heading = view as? HeadingView, heading.itemId != header {
        heading.configure(id: header, content: store?.items[header], colors: colors, category: category)
      } else if let toggles = view as? TogglesView, toggles.itemId != header {
        toggles.configure(id: header, content: store?.items[header], colors: colors)
      }
    }
  }

  // MARK: PinnedListLayoutSource

  func layoutSections() -> [LayoutSection] {
    let current = dataSource.snapshot()
    var sections = current.sectionIdentifiers.map { id in
      LayoutSection(spec: specs[id] ?? SectionSpec(id: id, header: nil, items: [], inset: nil, insetTrailing: nil, separatorTrailing: nil, reorder: nil, clip: nil,
                                                    pin: nil, kind: nil, headerKind: nil, slot: nil),
                    items: current.itemIdentifiers(inSection: id))
    }
    // A row carried into another section is laid out there, as UIKit has it, until it is dropped.
    if let carried, carried.target.section != carried.original.section {
      let order = ListMoves.carrying(carried.id, to: carried.target, in: moveSections(sections))
      sections = zip(sections, order).map { LayoutSection(spec: $0.spec, items: $1.items) }
    }
    return sections
  }

  private func moveSections(_ sections: [LayoutSection]) -> [ListMoves.Section] {
    sections.map { ListMoves.Section(id: $0.spec.id, items: $0.items, group: $0.spec.moveGroup, reorders: $0.spec.reorder == true) }
  }

  var usesEstimatedHeights: Bool {
    ListMetrics.rowWraps(category)
  }

  var hasPlaced: Bool {
    placed
  }

  func cachedItemHeight(_ id: String, width: CGFloat) -> CGFloat? {
    if let known = heights[id], known.width == width { return known.height }
    return nil
  }

  func estimatedItemHeight(_ id: String, width: CGFloat) -> CGFloat {
    let content = store?.items[id]
    let kind = sectionOfItem[id].flatMap { specs[$0]?.kind }
    if kind == "nowPlaying" || kind == "song" || BrowseRegistrations.kinds.contains(kind ?? "") {
      return itemHeight(id, width: width)
    }
    let reorders = sectionOfItem[id].flatMap { specs[$0]?.reorder } == true
    return estimatedQueueRowHeight(content ?? ItemContent(kind: "queue"), width: width, reorders: reorders)
  }

  /** Fast O(1) Accessibility queue row height estimate using character count & font pointSize (zero CoreText). */
  private func estimatedQueueRowHeight(_ content: ItemContent, width: CGFloat, reorders: Bool) -> CGFloat {
    let contentWidth = reorders ? width - PinnedListLayout.handleMargin - ListMetrics.rowHandleWidth : width
    let textWidth = max(1, ListMetrics.rowTextWidth(contentWidth, heart: content.heart != nil, reorders: reorders))
    let bodyFont = ListMetrics.font(.body, category)
    var text = ListMetrics.lineHeight(bodyFont) * CGFloat(estimatedWrapLines(content.title ?? "", font: bodyFont, width: textWidth))
    if let line = content.detail, !line.isEmpty {
      let subFont = ListMetrics.font(.subheadline, category)
      text += 2 + ListMetrics.lineHeight(subFont) * CGFloat(estimatedWrapLines(line, font: subFont, width: textWidth))
    }
    return max(ListMetrics.rowFloor(category), max(44, ListMetrics.rowCover, text) + 8)
  }

  private func estimatedWrapLines(_ text: String, font: UIFont, width: CGFloat) -> Int {
    guard !text.isEmpty, width > 0 else { return 1 }
    let charsPerLine = max(1, Int(floor(width / max(1, font.pointSize * 0.55))))
    return max(1, (text.utf16.count + charsPerLine - 1) / charsPerLine)
  }

  func itemHeight(_ id: String, width: CGFloat) -> CGFloat {
    if let known = heights[id], known.width == width { return known.height }
    let content = store?.items[id]
    let kind = sectionOfItem[id].flatMap { specs[$0]?.kind }
    let height: CGFloat
    if let browse = browseHeight(kind, content: content, width: width) {
      height = browse
    } else if kind == "nowPlaying" {
      height = ListMetrics.nowHeight(content ?? ItemContent(kind: "nowPlaying"), category: category, scale: displayScale)
    } else if kind == "song" {
      height = SongRowLayout(content?.song, width: width, category: category, scale: window?.screen.scale ?? UIScreen.main.scale, showMenu: content?.menu != false).height
    } else {
      let reorders = sectionOfItem[id].flatMap { specs[$0]?.reorder } == true
      height = ListMetrics.rowHeight(content ?? ItemContent(kind: "queue"), width: width, reorders: reorders, category: category)
    }
    heights[id] = (width, height)
    return height
  }

  func headerHeight(_ id: String, width: CGFloat) -> CGFloat {
    if let known = heights[id], known.width == width { return known.height }
    let height = ListMetrics.headingHeight(store?.items[id] ?? ItemContent(kind: "heading"), width: width, category: category)
    heights[id] = (width, height)
    return height
  }

  func slotHeight(_ name: String) -> CGFloat {
    slotContainers[name]?.slot.bounds.height ?? 0
  }

  func layoutDidPrepare() {
    positionSlots()
  }

  var homeId: String? { snapshot?.home }
  var bottomPadding: CGFloat { CGFloat(snapshot?.bottomPadding ?? 0) }
  var clipsRows: Bool { headerMode != "soft" }
  var liftsPinnedHeaders: Bool { headerMode == "soft" }

  // MARK: Scrolling

  private func setOffset(_ y: CGFloat) {
    let maximum = max(0, collectionView.contentSize.height - collectionView.bounds.height)
    collectionView.setContentOffset(CGPoint(x: 0, y: min(max(0, y), maximum)), animated: false)
    recordShift()
  }

  /** The first time the list has its rows and a size, it is put on `home`. */
  private func placeIfNeeded() {
    guard !placed, collectionView.bounds.height > 0, snapshot != nil else { return }
    collectionView.layoutIfNeeded()
    guard let home = layout.homeY else {
      if snapshot?.home == nil { placed = true }
      return
    }
    placed = true
    if let place = store?.place {
      store?.place = nil
      restore(place)
    } else {
      setOffset(home)
    }
  }

  /** Where the list is, by what it shows: resting on `home`, or with a row this far below the view's top. */
  enum Place {
    case home
    case row(id: String, top: CGFloat)
  }

  private var place: Place? {
    guard !isListMode, placed, !isMoving, let home = layout.homeY else { return nil }
    if abs(collectionView.contentOffset.y - home) < 1 { return .home }
    // Text can be so large that no row fits the view whole.
    let anchor = anchorInView(staying: sectionOfItem) ?? anchorInView(staying: sectionOfItem, partly: true)
    return anchor.map { .row(id: $0.id, top: $0.top) }
  }

  private func restore(_ place: Place) {
    if case let .row(id, top) = place, let frame = layout.frame(of: id) {
      setOffset(frame.minY - top)
      if layout.hasEstimatedItems {
        let bounds = collectionView.bounds
        let window = CGRect(x: 0, y: collectionView.contentOffset.y - bounds.height, width: bounds.width, height: bounds.height * 3)
        layout.refineVisible(in: window, anchorY: collectionView.contentOffset.y)
        collectionView.layoutIfNeeded()
        if let updated = layout.frame(of: id) { setOffset(updated.minY - top) }
      }
    } else {
      goHome()
    }
  }

  /**
   * Lays the list out at another size (its window's, or its text's) where it was: the rows above
   * `home` change height, and the collection view keeps an offset that then shows something else.
   */
  private func keepingPlace(_ change: () -> Void) {
    let place = self.place
    change()
    guard let place else { return }
    collectionView.layoutIfNeeded()
    restore(place)
    updateOverlay()
    reportVisibleRange(force: false)
  }

  /**
   * A view made again under the same id (the queue moves between Now Playing's side pane and its
   * page as an unfolded iPhone closes or an iPad's window narrows) takes up where this one was.
   */
  override func willMove(toWindow window: UIWindow?) {
    super.willMove(toWindow: window)
    if window == nil { store?.place = place }
  }

  private func goHome() {
    guard var home = layout.homeY else { return }
    if layout.hasEstimatedItems, collectionView.bounds.height > 0 {
      let bounds = collectionView.bounds
      let window = CGRect(x: 0, y: home - bounds.height, width: bounds.width, height: bounds.height * 3)
      layout.refineVisible(in: window, anchorY: home)
      collectionView.layoutIfNeeded()
      home = layout.homeY ?? home
    }
    setOffset(home)
  }

  private func recordShift() {
    guard let listId else { return }
    ListRegistry.shared.setShift(listId, layout.homeY.map { Double($0 - collectionView.contentOffset.y) })
  }

  func scrollViewWillBeginDragging(_ scrollView: UIScrollView) {
    QueueRowCell.closeOpen()
  }

  func scrollViewDidScroll(_ scrollView: UIScrollView) {
    if !isListMode {
      if layout.hasEstimatedItems, collectionView.bounds.height > 0 {
        let bounds = collectionView.bounds
        let window = CGRect(x: 0, y: bounds.minY - bounds.height, width: bounds.width, height: bounds.height * 3)
        layout.refineVisible(in: window, anchorY: bounds.minY)
      }
      recordShift()
    }
    #if SQUIRMY_GUEST_UI
    // In list mode didScroll can still see the old cells after a large jump.
    if !isListMode { reportVisibleRange(force: false) }
    #else
    reportVisibleRange(force: false)
    #endif
    if collectionView.softEdge { updateOverlay() }
    revealOverlays()
  }

  /**
   * With the soft edge, the pinned headings are drawn over the list, outside it, where the
   * system's edge effect takes them in (`UIScrollEdgeElementContainerInteraction` only shapes
   * the edge around views that overlay a scroll view, not views inside it). In the list, their
   * own copies are hidden while pinned (`liftsPinnedHeaders`).
   */
  private func updateOverlay() {
    guard collectionView.softEdge else {
      overlayHeaders.values.forEach { $0.removeFromSuperview() }
      overlayHeaders.removeAll()
      collectionView.layer.mask = nil
      return
    }
    var shown = Set<String>()
    let offset = collectionView.contentOffset.y
    var edge: CGFloat = 0
    for pinned in layout.pinnedHeaders() {
      // A heading pushed up out of the view is gone, not drawn above it.
      guard pinned.frame.maxY > offset, let id = dataSource.sectionIdentifier(for: pinned.section), let spec = specs[id],
            let header = spec.header else { continue }
      if pinned.alpha > 0.5 { edge = max(edge, pinned.frame.maxY - offset) }
      shown.insert(header)
      let view: UICollectionReusableView
      let wantsToggles = spec.headerKind == "toggles"
      if let existing = overlayHeaders[header], (existing is TogglesView) == wantsToggles {
        view = existing
      } else {
        overlayHeaders[header]?.removeFromSuperview()
        if wantsToggles {
          let toggles = TogglesView()
          toggles.delegate = self
          toggles.configure(id: header, content: store?.items[header], colors: colors)
          view = toggles
        } else {
          let heading = HeadingView()
          heading.delegate = self
          heading.configure(id: header, content: store?.items[header], colors: colors, category: category)
          view = heading
        }
        overlayHeaders[header] = view
        overlay.addSubview(view)
      }
      view.frame = pinned.frame.offsetBy(dx: 0, dy: -offset)
      view.alpha = pinned.alpha
      view.layer.zPosition = CGFloat(pinned.zIndex)
      if view.isHidden { view.isHidden = false }
    }
    for (header, view) in overlayHeaders where !shown.contains(header) && !view.isHidden {
      // Keep the glass host ready when the toggles cross the pin boundary again.
      view.isHidden = true
    }
    updateSoftMask(edge: edge)
  }

  /**
   * The soft edge itself: rows fade out as they go under the pinned headings, over the last
   * `softFade` points above the headings' bottom, rather than being cut there. (The system's
   * edge effect, which the overlay registers for, draws nothing for these headings.)
   */
  private func updateSoftMask(edge: CGFloat) {
    let height = collectionView.bounds.height
    guard edge > 0, height > 0 else {
      collectionView.layer.mask = nil
      return
    }
    let mask = softMask
    if collectionView.layer.mask !== mask { collectionView.layer.mask = mask }
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    // The mask is in the list's own coordinates, which scroll with its bounds.
    mask.frame = collectionView.bounds
    let start = max(0, edge - Self.softFade) / height
    let end = min(height, edge + 6) / height
    mask.locations = [0, NSNumber(value: start), NSNumber(value: end), 1]
    CATransaction.commit()
  }

  private static let softFade: CGFloat = 30

  private lazy var softMask: CAGradientLayer = {
    let mask = CAGradientLayer()
    mask.colors = [UIColor.clear.cgColor, UIColor.clear.cgColor, UIColor.black.cgColor, UIColor.black.cgColor]
    return mask
  }()

  private func reconfigureOverlay() {
    for (header, view) in overlayHeaders {
      if let heading = view as? HeadingView {
        heading.configure(id: header, content: store?.items[header], colors: colors, category: category)
      } else if let toggles = view as? TogglesView {
        toggles.configure(id: header, content: store?.items[header], colors: colors)
      }
    }
  }

  /** Where the list rests: `home`, or a screen above it, while there is anything above it. */
  private var stops: [CGFloat] {
    guard snapshot?.snapsToHome == true, let home = layout.homeY, home > 0 else { return [] }
    let viewport = collectionView.bounds.height
    guard viewport > 0 else { return [] }
    return [max(0, home - viewport), home]
  }

  func scrollViewWillEndDragging(_ scrollView: UIScrollView, withVelocity velocity: CGPoint, targetContentOffset: UnsafeMutablePointer<CGPoint>) {
    let stops = self.stops
    guard !stops.isEmpty, !UIAccessibility.isReduceMotionEnabled else { return }
    // React Native's `snapToOffsets` without `snapToStart` or `snapToEnd`, which the page used.
    let target = targetContentOffset.pointee.y
    let offset = scrollView.contentOffset.y
    let maximum = max(0, scrollView.contentSize.height - scrollView.bounds.height)
    var smaller: CGFloat = 0
    var larger = maximum
    for stop in stops {
      if stop <= target, target - stop < target - smaller { smaller = stop }
      if stop >= target, stop - target < larger - target { larger = stop }
    }
    let nearest = target - smaller < larger - target ? smaller : larger
    let first = stops[0]
    let last = stops[stops.count - 1]
    var next: CGFloat
    if target >= last {
      next = offset >= last ? target : last
    } else if target <= first {
      next = offset <= first ? target : first
    } else if velocity.y > 0 {
      next = larger
    } else if velocity.y < 0 {
      next = smaller
    } else {
      next = nearest
    }
    targetContentOffset.pointee.y = min(max(0, next), maximum)
  }

  func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate decelerate: Bool) {
    if !decelerate { didRest() }
  }

  func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) {
    didRest()
  }

  func scrollViewDidEndScrollingAnimation(_ scrollView: UIScrollView) {
    didRest()
  }

  private func didRest() {
    // With Reduce Motion the list does not glide to where it rests: once it stops, it is put there.
    let stops = self.stops
    if UIAccessibility.isReduceMotionEnabled, stops.count >= 2 {
      let offset = collectionView.contentOffset.y
      let first = stops[0]
      let last = stops[stops.count - 1]
      if offset > first, offset < last { setOffset(offset - first < last - offset ? first : last) }
    }
    recordShift()
    if let home = layout.homeY { onRest(["shift": Double(home - collectionView.contentOffset.y)]) }
  }

  /**
   * Tells JavaScript which rows are near the view: the rows on screen and a screen either side,
   * widened to whole chunks so the event goes out every so often rather than every frame.
   */
  private func reportVisibleRange(force: Bool) {
    let viewport = collectionView.bounds.height
    guard viewport > 0 else { return }
    let top = collectionView.contentOffset.y - viewport
    let chunk = 25
    var ranges: [String: [Int]] = [:]
    if isListMode {
      // The rows near the view change once the list has moved by a row: looked up then, not every frame.
      let offset = collectionView.contentOffset.y
      guard force || abs(offset - rangesOffset) >= SongRowLayout.minHeight / 2 else { return }
      rangesOffset = offset
    }
    let near = isListMode ? listItemRanges() : layout.itemRanges(from: top, to: top + viewport * 3)
    for (section, first, last) in near {
      guard let id = dataSource.sectionIdentifier(for: section) else { continue }
      ranges[id] = [first / chunk * chunk, (last / chunk + 1) * chunk - 1]
    }
    guard force || ranges != lastRanges else { return }
    lastRanges = ranges
    // Guest lists already have the item models. Let the visible cells
    // request their covers, so offscreen tiles can't delay them on a fling.
    #if !SQUIRMY_GUEST_UI
    if isListMode { preloadCovers(near) }
    #endif
    onVisibleRange(["ranges": ranges])
  }

  /**
   * List mode: the rows on screen and as many again on either side, spilling across section
   * boundaries so adjacent short sections (such as 1-item Search runs or subsequent discs) are
   * included in the lookahead window.
   */
  private func listItemRanges() -> [(Int, Int, Int)] {
    var visible: [Int: (Int, Int)] = [:]
    for indexPath in collectionView.indexPathsForVisibleItems {
      let known = visible[indexPath.section]
      visible[indexPath.section] = (min(known?.0 ?? indexPath.item, indexPath.item), max(known?.1 ?? indexPath.item, indexPath.item))
    }
    let screen = max(8, Int(collectionView.bounds.height / SongRowLayout.minHeight) + 1)
    let counts = (0..<collectionView.numberOfSections).map { collectionView.numberOfItems(inSection: $0) }
    return Self.listItemRanges(visible: visible, sectionCounts: counts, screen: screen)
  }

  static func listItemRanges(visible: [Int: (Int, Int)], sectionCounts: [Int], screen: Int) -> [(Int, Int, Int)] {
    let validVisible = visible.compactMapValues { range -> (Int, Int)? in range }
      .filter { section, _ in section >= 0 && section < sectionCounts.count && sectionCounts[section] > 0 }
    guard let firstVisible = validVisible.keys.min(), let lastVisible = validVisible.keys.max() else { return [] }
    var ranges: [Int: (Int, Int)] = [:]
    for section in firstVisible...lastVisible {
      let count = sectionCounts[section]
      guard count > 0 else { continue }
      if let range = validVisible[section] {
        let lowItem = min(count - 1, max(0, range.0))
        let highItem = min(count - 1, max(0, range.1))
        let low = section > firstVisible ? 0 : max(0, lowItem - screen)
        let high = section < lastVisible ? count - 1 : min(count - 1, highItem + screen)
        ranges[section] = (low, high)
      } else {
        ranges[section] = (0, count - 1)
      }
    }
    let firstLow = min(sectionCounts[firstVisible] - 1, max(0, validVisible[firstVisible]!.0))
    var before = screen - firstLow
    var section = firstVisible - 1
    while before > 0, section >= 0 {
      let count = sectionCounts[section]
      if count > 0 {
        ranges[section] = (max(0, count - before), count - 1)
        before -= count
      }
      section -= 1
    }
    let lastHigh = min(sectionCounts[lastVisible] - 1, max(0, validVisible[lastVisible]!.1))
    var after = screen - max(0, sectionCounts[lastVisible] - 1 - lastHigh)
    section = lastVisible + 1
    while after > 0, section < sectionCounts.count {
      let count = sectionCounts[section]
      if count > 0 {
        ranges[section] = (0, min(count - 1, after - 1))
        after -= count
      }
      section += 1
    }
    return ranges.map { ($0.key, $0.value.0, $0.value.1) }.sorted { $0.0 < $1.0 }
  }

  // MARK: Slots

  #if !SQUIRMY_GUEST_UI
  override func mountChildComponentView(_ childComponentView: UIView, index: Int) {
    guard let slot = childComponentView as? ListSlotView else {
      super.mountChildComponentView(childComponentView, index: index)
      return
    }
    mount(slot: slot)
  }

  override func unmountChildComponentView(_ childComponentView: UIView, index: Int) {
    guard let slot = childComponentView as? ListSlotView else {
      super.unmountChildComponentView(childComponentView, index: index)
      return
    }
    unmount(slot: slot)
  }
  #endif

  func mount(slot: ListSlotView) {
    slot.owner = self
    if slot.overlay {
      let container = ListSlotContainer(slot: slot)
      container.frame = bounds
      overlaySlots.append(container)
      addSubview(container)
      revealOverlays()
      return
    }
    let container = ListSlotContainer(slot: slot)
    slotContainers[slot.name] = container
    collectionView.insertSubview(container, at: 0)
    slotDidResize(slot)
  }

  func unmount(slot: ListSlotView) {
    slot.owner = nil
    if let index = overlaySlots.firstIndex(where: { $0.slot === slot }) {
      overlaySlots.remove(at: index).removeFromSuperview()
    }
    if let (name, container) = slotContainers.first(where: { $0.value.slot === slot }) {
      slotContainers.removeValue(forKey: name)
      container.removeFromSuperview()
    }
    slot.removeFromSuperview()
  }

  /** A slot was laid out at another size (or renamed): the list leaves it the room it now takes. */
  func slotDidResize(_ slot: ListSlotView) {
    guard !slot.overlay else { return }
    // Renamed: filed under its new name.
    if let (name, container) = slotContainers.first(where: { $0.value.slot === slot }), name != slot.name {
      slotContainers.removeValue(forKey: name)
      slotContainers[slot.name] = container
    }
    guard snapshot?.sections.contains(where: { $0.slot == slot.name }) == true else { return }
    // The content offset stays as it is: content under a header that grows moves down with it.
    collectionView.collectionViewLayout.invalidateLayout()
    setNeedsLayout()
    fitHeight()
  }

  /** Puts each slot's container where the layout leaves room for it. */
  private func positionSlots() {
    guard !slotContainers.isEmpty, let snapshot else { return }
    var frames: [String: CGRect] = [:]
    if isListMode {
      for (index, section) in snapshot.sections.enumerated() {
        guard let slot = section.slot, index < collectionView.numberOfSections,
              let attributes = collectionView.collectionViewLayout.layoutAttributesForSupplementaryView(
                ofKind: Self.slotKind, at: IndexPath(item: 0, section: index)) else { continue }
        frames[slot] = attributes.frame
      }
    } else {
      frames = layout.slotFrames
    }
    for (name, container) in slotContainers {
      if let frame = frames[name] {
        container.isHidden = false
        if container.frame != frame { container.frame = frame }
      } else {
        container.isHidden = true
      }
    }
  }

  private func revealOverlays() {
    let offset = collectionView.contentOffset.y
    for container in overlaySlots {
      let alpha = container.slot.revealAlpha(offset)
      if container.alpha != alpha { container.alpha = alpha }
    }
  }

  func slotDidChangeReveal(_ slot: ListSlotView) {
    revealOverlays()
  }

  // MARK: List mode

  private func makeListLayout() -> ListModeLayout {
    let layout = ListModeLayout { [weak self] index, environment in
      self?.listSection(index, environment) ?? Self.emptySection()
    }
    layout.onPrepare = { [weak self] in self?.positionSlots() }
    return layout
  }

  private static func emptySection() -> NSCollectionLayoutSection {
    let size = NSCollectionLayoutSize(widthDimension: .fractionalWidth(1), heightDimension: .absolute(1))
    return NSCollectionLayoutSection(group: .vertical(layoutSize: size, subitems: [NSCollectionLayoutItem(layoutSize: size)]))
  }

  /**
   * A section of the list in list mode: the system's plain list (separators under the title,
   * swipe actions, the reorder handle while editing), inset from the edges, with the section's
   * slot above its rows at the list's whole width. A section without rows is its slot alone.
   */
  private func listSection(_ index: Int, _ environment: NSCollectionLayoutEnvironment) -> NSCollectionLayoutSection {
    guard let id = dataSource.sectionIdentifier(for: index), let spec = specs[id] else { return Self.emptySection() }
    let section: NSCollectionLayoutSection
    if let browse = browseListSection(index, spec, environment) {
      section = browse
    } else if collectionView.numberOfItems(inSection: index) == 0 {
      section = Self.emptySection()
    } else {
      var config = UICollectionLayoutListConfiguration(appearance: .plain)
      config.backgroundColor = .clear
      config.headerMode = .none
      config.footerMode = .none
      config.headerTopPadding = 0
      // Song rows draw their own separators, as the list's would be (a hairline under the title):
      // the list makes a decoration view of each separator as its row scrolls in, a cost every
      // frame of a fling.
      config.showsSeparators = false
      let leadingInset = CGFloat(spec.inset ?? 0)
      let trailingInset = CGFloat(spec.insetTrailing ?? spec.inset ?? 0)
      config.leadingSwipeActionsConfigurationProvider = { [weak self] indexPath in self?.swipeConfiguration(indexPath, edge: "leading") }
      config.trailingSwipeActionsConfigurationProvider = { [weak self] indexPath in self?.swipeConfiguration(indexPath, edge: "trailing") }
      section = NSCollectionLayoutSection.list(using: config, layoutEnvironment: environment)
      section.contentInsets = NSDirectionalEdgeInsets(top: 0, leading: leadingInset, bottom: 0, trailing: trailingInset)
    }
    if let slot = spec.slot {
      let height = max(1, slotHeight(slot))
      let item = NSCollectionLayoutBoundarySupplementaryItem(
        layoutSize: NSCollectionLayoutSize(widthDimension: .fractionalWidth(1), heightDimension: .absolute(height)),
        elementKind: Self.slotKind, alignment: .top)
      item.pinToVisibleBounds = false
      section.supplementaryContentInsetsReference = .none
      section.boundarySupplementaryItems = [item]
    }
    return section
  }

  private var displayScale: CGFloat {
    traitCollection.displayScale > 0 ? traitCollection.displayScale : UIScreen.main.scale
  }

  /** A row's swipe actions on one edge, from the snapshot's catalogue (`swipes`), nearest the edge first. */
  private func swipeConfiguration(_ indexPath: IndexPath, edge: String) -> UISwipeActionsConfiguration? {
    guard !collectionView.isEditing, let id = dataSource.itemIdentifier(for: indexPath), let song = store?.items[id]?.song else { return nil }
    let ids = (edge == "leading" ? song.leading : song.trailing) ?? []
    let actions = ids.compactMap { snapshot?.swipes?[$0] }.map { spec -> UIContextualAction in
      // Icon only, as SwiftUI's `.labelStyle(.iconOnly)` drew them; VoiceOver has the titles as the row's actions.
      let action = UIContextualAction(style: spec.destructive == true ? .destructive : .normal, title: nil) { [weak self] _, _, done in
        self?.onAction(["type": "swipe", "item": id, "id": spec.id])
        done(true)
      }
      action.image = UIImage(systemName: spec.icon)
      if let tint = spec.tint { action.backgroundColor = UIColor(hex: tint) }
      return action
    }
    guard !actions.isEmpty else { return nil }
    let configuration = UISwipeActionsConfiguration(actions: actions)
    configuration.performsFirstActionWithFullSwipe = snapshot?.fullSwipe?.contains(edge) == true
    return configuration
  }

  /**
   * A row's context menu, from a press and hold: on a song row's song (not its buttons), the
   * entries of its ⋯; on a queue row (which has no ⋯; its handle reorders it), its menu. Built as it opens.
   */
  func collectionView(_ collectionView: UICollectionView, contextMenuConfigurationForItemsAt indexPaths: [IndexPath], point: CGPoint) -> UIContextMenuConfiguration? {
    guard !collectionView.isEditing, indexPaths.count == 1, let indexPath = indexPaths.first, let id = dataSource.itemIdentifier(for: indexPath),
          let content = store?.items[id], let cell = collectionView.cellForItem(at: indexPath) else { return nil }
    if let row = cell as? QueueRowCell {
      guard content.menu == true, row.songContains(row.convert(point, from: collectionView)) else { return nil }
      QueueRowCell.closeOpen()
    } else {
      guard content.menu != false, content.song != nil, let row = cell as? SongRowCell,
            row.songContains(row.convert(point, from: collectionView)) else { return nil }
    }
    return ListMenus.fixed(UIContextMenuConfiguration(identifier: id as NSString, previewProvider: nil) { [weak self] _ in
      ListMenus.deferred(item: { id }, request: { id, number in
        self?.onMenuRequest(["request": number, "item": id, "menu": "row"])
      }, select: { id, entry in
        self?.onAction(["type": "select", "item": id, "id": entry])
      })
    })
  }

  // MARK: Reordering

  /**
   * The row being carried: where it was picked up and where it is now (the last place this
   * delegate gave UIKit). The pinned layout lays it out there (`layoutSections`), as the data
   * source has it only once it is dropped.
   */
  private var carried: (id: String, original: IndexPath, target: IndexPath)?
  /** The row the last drop carried into another section, and that section, until the next snapshot names it. */
  private(set) var crossMoved: (id: String, section: String)?

  func collectionView(_ collectionView: UICollectionView, targetIndexPathForMoveOfItemFromOriginalIndexPath originalIndexPath: IndexPath,
                      atCurrentIndexPath currentIndexPath: IndexPath, toProposedIndexPath proposedIndexPath: IndexPath) -> IndexPath {
    // Within its own section, or into another of its move group (the queue's Next in queue, Next
    // from and Autoplay); never among the history, the song playing or the toggles.
    let sections = moveSections(layoutSections())
    let target = ListMoves.target(original: originalIndexPath, current: currentIndexPath, proposed: proposedIndexPath, sections: sections)
    if let carried, carried.original == originalIndexPath { self.carried = (carried.id, originalIndexPath, target) }
    return target
  }

  private func didReorder(_ transaction: NSDiffableDataSourceTransaction<String, String>) {
    let sections = { (snapshot: NSDiffableDataSourceSnapshot<String, String>) in
      snapshot.sectionIdentifiers.map { (id: $0, items: snapshot.itemIdentifiers(inSection: $0)) }
    }
    applyReorder(before: sections(transaction.initialSnapshot), after: sections(transaction.finalSnapshot))
  }

  func applyReorder(before: [(id: String, items: [String])], after: [(id: String, items: [String])]) {
    carried = nil
    crossMoved = nil
    guard let move = ListMoves.moved(before: before, after: after) else {
      layout.invalidateLayout()
      if !isMoving { movingEnded() }
      return
    }
    // The row it now follows, by id: JavaScript places the entry against the queue as it is
    // then, which an index into a list that changed meanwhile would not. `section` is where it
    // went, `fromSection` where it came from.
    onMove(["item": move.item, "section": move.toSection, "fromSection": move.fromSection, "after": move.after ?? NSNull(),
            "from": move.from, "to": move.to])
    if move.toSection != move.fromSection {
      sectionOfItem[move.item] = move.toSection
      crossMoved = (move.item, move.toSection)
    }
    // The data source now has the new order; keep `snapshot` in step until JavaScript sends its own.
    if let current = snapshot {
      let order = dataSource.snapshot()
      snapshot = ListSnapshot(
        sections: current.sections.map { spec in spec.with(items: order.indexOfSection(spec.id) != nil ? order.itemIdentifiers(inSection: spec.id) : spec.items) },
        home: current.home, snapsToHome: current.snapsToHome, bottomPadding: current.bottomPadding, swipes: current.swipes, fullSwipe: current.fullSwipe)
    }
    // A snapshot that came during the drag has the order from before it; JavaScript sends a new
    // one for the move (`onMove`), with whatever else changed meanwhile.
    pendingSnapshot = nil
    layout.invalidateLayout()
  }

  // MARK: Prefetching covers

  /** The rows whose covers were last loaded ahead (list mode), so a scroll step asks only when they change. */
  private var preloaded: [[Int]] = []

  /** List mode: the covers of the rows near the view (a screen either side), loaded ahead of the scroll. */
  private func preloadCovers(_ near: [(Int, Int, Int)]) {
    let key = near.map { [$0.0, $0.1, $0.2] }
    guard key != preloaded else { return }
    preloaded = key
    var wanted = Set<String>()
    for (section, first, last) in near where section < collectionView.numberOfSections {
      let count = collectionView.numberOfItems(inSection: section)
      guard count > 0, first <= last else { continue }
      for item in max(0, first)...min(last, count - 1) {
        guard let id = dataSource.itemIdentifier(for: IndexPath(item: item, section: section)) else { continue }
        wanted.insert(id)
        if let content = store?.items[id], content.browse != nil { wanted.formUnion(prefetchBrowseCovers(content)); continue }
        guard prefetches[id] == nil, let cover = store?.items[id]?.song?.cover ?? store?.items[id]?.cover,
              ListArtwork.memoryImage(cover) == nil else { continue }
        prefetches[id] = ListArtwork.load(cover) { [weak self] _, _ in self?.prefetches.removeValue(forKey: id) }
      }
    }
    // Loads for rows the view has left behind stop.
    for (id, operation) in prefetches where !wanted.contains(id) {
      operation.cancel()
      prefetches.removeValue(forKey: id)
    }
  }

  func collectionView(_ collectionView: UICollectionView, prefetchItemsAt indexPaths: [IndexPath]) {
    for indexPath in indexPaths {
      guard let id = dataSource.itemIdentifier(for: indexPath), prefetches[id] == nil, let content = store?.items[id] else { continue }
      // A row of tiles loads its first cover here and the rest with it (`prefetchBrowseCovers`).
      prefetchBrowseCovers(content)
      guard let cover = content.cover, ListArtwork.memoryImage(cover) == nil else { continue }
      prefetches[id] = ListArtwork.load(cover) { [weak self] _, _ in self?.prefetches.removeValue(forKey: id) }
    }
  }

  func collectionView(_ collectionView: UICollectionView, cancelPrefetchingForItemsAt indexPaths: [IndexPath]) {
    for indexPath in indexPaths {
      guard let id = dataSource.itemIdentifier(for: indexPath) else { continue }
      prefetches.removeValue(forKey: id)?.cancel()
    }
  }

  // MARK: Showing rows

  /**
   * A cell UIKit prepared ahead of the scroll (cell prefetching) isn't among the visible cells
   * that `itemsChanged` redraws: one whose row changed meanwhile is drawn again as it comes on screen.
   */
  func collectionView(_ collectionView: UICollectionView, willDisplay cell: UICollectionViewCell, forItemAt indexPath: IndexPath) {
    guard let id = dataSource.itemIdentifier(for: indexPath) else { return }
    let content = store?.items[id]
    if browseItemId(cell) != nil {
      if browseItemId(cell) != id || browseContent(cell) != content { configureBrowse(cell, id: id) }
    } else if let row = cell as? QueueRowCell, row.itemId != id || row.content != content {
      configure(row, id: id)
    } else if let song = cell as? SongRowCell {
      if song.itemId != id || song.content != content { configure(song, id: id) }
      song.setCovered(covered)
    } else if let now = cell as? NowPlayingCell {
      if isListMode { measuredItems.insert(id) }
      if now.itemId != id || now.content != content { now.configure(id: id, content: content, colors: colors, category: category) }
      now.handedOver = nowPlayingRowShown
    }
  }

  func collectionView(_ collectionView: UICollectionView, didEndDisplaying cell: UICollectionViewCell, forItemAt indexPath: IndexPath) {
    // UIKit can keep the old song's cell in the window until it needs it again.
    (cell as? SongRowCell)?.setCovered(true)
  }

  func collectionView(_ collectionView: UICollectionView, willDisplaySupplementaryView view: UICollectionReusableView,
                      forElementKind elementKind: String, at indexPath: IndexPath) {
    guard let sectionId = dataSource.sectionIdentifier(for: indexPath.section), let header = specs[sectionId]?.header else { return }
    let content = store?.items[header]
    if let heading = view as? HeadingView, heading.itemId != header || heading.content != content {
      heading.configure(id: header, content: content, colors: colors, category: category)
    } else if let toggles = view as? TogglesView, toggles.itemId != header || toggles.content != content {
      toggles.configure(id: header, content: content, colors: colors)
    }
  }

  // MARK: Actions

  func cellDidPlay(_ id: String) {
    onAction(["type": "play", "item": id])
  }

  func cell(_ id: String, didSelect entry: String) {
    onAction(["type": "select", "item": id, "id": entry])
  }

  func cell(_ id: String, requestMenu menu: String, number: Int) {
    onMenuRequest(["request": number, "item": id, "menu": menu])
  }

  func cellDidHeart(_ id: String) {
    onAction(["type": "heart", "item": id])
  }

  func cellDidStatusAction(_ id: String) {
    onAction(["type": "status", "item": id])
  }

  func cellDidContinue(_ id: String) {
    onAction(["type": "continue", "item": id])
  }

  func cell(_ id: String, didSwipe action: String) {
    onAction(["type": "swipe", "item": id, "id": action])
  }

  func header(_ id: String, didAct action: String) {
    onAction(["type": "header", "item": id, "id": action])
  }

  func header(_ id: String, didToggle toggle: String) {
    onAction(["type": "toggle", "item": id, "id": toggle])
  }
}

extension SectionSpec {
  func with(items: [String]) -> SectionSpec {
    SectionSpec(id: id, header: header, items: items, inset: inset, insetTrailing: insetTrailing, separatorTrailing: separatorTrailing, reorder: reorder,
                clip: clip, pin: pin, kind: kind, headerKind: headerKind, slot: slot, moveGroup: moveGroup)
  }
}
#endif

#if os(iOS)
/** The list's layout in list mode: a compositional list that tells the list when it has laid out (to place its slots). */
final class ListModeLayout: UICollectionViewCompositionalLayout {
  var onPrepare: (() -> Void)?

  override func prepare() {
    super.prepare()
    onPrepare?()
  }
}

// MARK: Browse

/** The browse screens' cells (`BrowseCells.swift`), by section kind: `tiles`, `rail`, `collection` and `browseTitle`. */
final class BrowseRegistrations {
  static let kinds: Set<String> = ["tiles", "rail", "collection", "browseTitle", "browseNote"]
  private let tiles: UICollectionView.CellRegistration<TileRowCell, String>
  private let rail: UICollectionView.CellRegistration<RailCell, String>
  private let row: UICollectionView.CellRegistration<CollectionRowCell, String>
  private let title: UICollectionView.CellRegistration<BrowseTitleCell, String>
  private let note: UICollectionView.CellRegistration<BrowseNoteCell, String>

  init(list: ListView) {
    tiles = .init { [weak list] cell, _, id in list?.configureBrowse(cell, id: id) }
    rail = .init { [weak list] cell, _, id in list?.configureBrowse(cell, id: id) }
    row = .init { [weak list] cell, _, id in list?.configureBrowse(cell, id: id) }
    title = .init { [weak list] cell, _, id in list?.configureBrowse(cell, id: id) }
    note = .init { [weak list] cell, _, id in list?.configureBrowse(cell, id: id) }
  }

  func cell(_ collectionView: UICollectionView, indexPath: IndexPath, id: String, kind: String?) -> UICollectionViewCell? {
    switch kind {
    case "tiles": return collectionView.dequeueConfiguredReusableCell(using: tiles, for: indexPath, item: id)
    case "rail": return collectionView.dequeueConfiguredReusableCell(using: rail, for: indexPath, item: id)
    case "collection": return collectionView.dequeueConfiguredReusableCell(using: row, for: indexPath, item: id)
    case "browseTitle": return collectionView.dequeueConfiguredReusableCell(using: title, for: indexPath, item: id)
    case "browseNote": return collectionView.dequeueConfiguredReusableCell(using: note, for: indexPath, item: id)
    default: return nil
    }
  }
}

extension ListView: BrowseCellDelegate {
  func browseItemId(_ cell: UICollectionViewCell) -> String? {
    switch cell {
    case let cell as TileRowCell: return cell.itemId
    case let cell as RailCell: return cell.itemId
    case let cell as CollectionRowCell: return cell.itemId
    case let cell as BrowseTitleCell: return cell.itemId
    case let cell as BrowseNoteCell: return cell.itemId
    default: return nil
    }
  }

  func browseContent(_ cell: UICollectionViewCell) -> ItemContent? {
    switch cell {
    case let cell as TileRowCell: return cell.content
    case let cell as RailCell: return cell.content
    case let cell as CollectionRowCell: return cell.content
    case let cell as BrowseTitleCell: return cell.content
    case let cell as BrowseNoteCell: return cell.content
    default: return nil
    }
  }

  func configureBrowse(_ cell: UICollectionViewCell, id: String) {
    if isListMode { measuredItems.insert(id) }
    let content = store?.items[id]
    switch cell {
    case let cell as TileRowCell:
      cell.delegate = self
      cell.configure(id: id, content: content, colors: colors, category: category)
    case let cell as RailCell:
      cell.delegate = self
      cell.configure(id: id, content: content, colors: colors, category: category)
    case let cell as CollectionRowCell:
      cell.delegate = self
      cell.configure(id: id, content: content, colors: colors, category: category)
    case let cell as BrowseTitleCell:
      cell.delegate = self
      cell.configure(id: id, content: content, colors: colors, category: category)
    case let cell as BrowseNoteCell:
      cell.configure(id: id, content: content, colors: colors, category: category)
    default: break
    }
  }

  /** A browse row's height, worked out from what it shows; nil for the other kinds. */
  func browseHeight(_ kind: String?, content: ItemContent?, width: CGFloat) -> CGFloat? {
    let browse = content?.browse ?? BrowseContent()
    switch kind {
    case "tiles": return BrowseMetrics.gridRowHeight(browse, category: category)
    case "rail": return BrowseMetrics.railHeight(browse, width: width, category: category)
    case "collection":
      guard let row = browse.row else { return 0 }
      return BrowseMetrics.rowHeight(row, size: CGFloat(browse.size ?? 50), width: width, category: category)
    case "browseTitle": return BrowseMetrics.sectionHeight(browse, width: width, category: category)
    case "browseNote": return BrowseMetrics.noteHeight(browse, width: width, category: category)
    default: return nil
    }
  }

  /**
   * The covers of a row of tiles or a collection's row, loaded ahead of the scroll; the keys of
   * those loads (`prefetches`), so they go on while the row stays near the view.
   */
  @discardableResult
  func prefetchBrowseCovers(_ content: ItemContent) -> Set<String> {
    guard let browse = content.browse else { return [] }
    // A rail's first few: the rest load as the rail itself scrolls (`RailCell`'s own prefetching).
    let covers = (browse.tiles ?? []).prefix(8).flatMap { $0.cover.covers ?? [] } + (browse.row?.cover.covers ?? [])
    var keys = Set<String>()
    for cover in covers {
      let key = "cover:" + ListArtwork.key(cover)
      keys.insert(key)
      guard prefetches[key] == nil, ListArtwork.memoryImage(cover) == nil else { continue }
      prefetches[key] = ListArtwork.load(cover) { [weak self] _, _ in self?.prefetches.removeValue(forKey: key) }
    }
    return keys
  }

  func browseOpen(_ tile: String, in item: String) {
    onAction(["type": "open", "item": item, "id": tile])
  }

  func browsePressIn(_ tile: String, in item: String) {
    onAction(["type": "pressIn", "item": item, "id": tile])
  }

  func browseRequestMenu(_ tile: String, number: Int) {
    onMenuRequest(["request": number, "item": tile, "menu": "row"])
  }

  func browse(_ tile: String, didSelect entry: String) {
    onAction(["type": "select", "item": tile, "id": entry])
  }

  func browseAction(_ item: String) {
    onAction(["type": "action", "item": item])
  }

  /**
   * The cover a page opened from `tile` zooms out of and back into: the one in row `item` while it
   * is on screen, or the tile shown in another row. Nil once it has scrolled away.
   */
  func zoomView(_ tile: String, in item: String) -> UIView? {
    var found: UIView?
    for cell in collectionView.visibleCells {
      let view: UIView?
      switch cell {
      case let cell as TileRowCell: view = cell.cover(of: tile)
      case let cell as RailCell: view = cell.cover(of: tile)
      case let cell as CollectionRowCell: view = cell.content?.browse?.row?.id == tile ? cell.cover : nil
      default: view = nil
      }
      guard let view else { continue }
      if browseItemId(cell) == item { return view }
      found = found ?? view
    }
    return found
  }

  /** Where `tile`'s cover is in the window, while it is on screen (for the bench's scenarios). */
  func windowFrame(_ tile: String) -> CGRect? {
    guard let view = zoomView(tile, in: ""), let window = view.window else { return nil }
    return view.convert(view.bounds, to: window)
  }

  /** The tiles and rows on screen, top to bottom: each one's key, list row and cover's frame in the window. */
  func visibleTiles() -> [(tile: String, item: String, frame: CGRect)] {
    guard let window else { return [] }
    var found: [(String, String, CGRect)] = []
    for cell in collectionView.visibleCells {
      var views: [(String, UIView)] = []
      switch cell {
      case let cell as TileRowCell: views = (cell.content?.browse?.tiles ?? []).compactMap { tile in cell.cover(of: tile.id).map { (tile.id, $0) } }
      case let cell as RailCell: views = cell.visibleTiles.compactMap { tile in tile.tile.map { ($0.id, tile.cover) } }
      case let cell as CollectionRowCell: views = cell.content?.browse?.row.map { [($0.id, cell.cover)] } ?? []
      default: break
      }
      guard let item = browseItemId(cell) else { continue }
      for (tile, view) in views { found.append((tile, item, view.convert(view.bounds, to: window))) }
    }
    return found.sorted { $0.2.minY == $1.2.minY ? $0.2.minX < $1.2.minX : $0.2.minY < $1.2.minY }
  }

  /**
   * A browse list hears a finger land on a tile's cover at once (its page starts loading then), as
   * React Native's scroll view let the React tile hear it. Its cells still get their touches as a
   * scroll view delays them, so a fling over song rows touches none of them.
   */
  fileprivate func installBrowseTouches(_ snapshot: ListSnapshot) {
    guard snapshot.sections.contains(where: { BrowseRegistrations.kinds.contains($0.kind ?? "") }),
          !(collectionView.gestureRecognizers ?? []).contains(where: { $0 is TouchDownObserver }) else { return }
    let observer = TouchDownObserver()
    observer.onTouchDown = { [weak self] point in self?.browseTouchDown(at: point) }
    collectionView.addGestureRecognizer(observer)
  }

  private func browseTouchDown(at point: CGPoint) {
    // A finger that lands to stop a fling opens nothing.
    guard !collectionView.isDecelerating, let indexPath = collectionView.indexPathForItem(at: point), let cell = collectionView.cellForItem(at: indexPath) else { return }
    let local = cell.convert(point, from: collectionView)
    let target: (tile: String, item: String)?
    switch cell {
    case let cell as TileRowCell: target = cell.pressTarget(at: local)
    case let cell as RailCell: target = cell.pressTarget(at: local)
    case let cell as CollectionRowCell: target = cell.pressTarget(at: local)
    default: target = nil
    }
    if let target { browsePressIn(target.tile, in: target.item) }
  }

  /** Back to the top, as a tab tapped again does. */
  func scrollToTop(animated: Bool) {
    collectionView.setContentOffset(CGPoint(x: 0, y: -collectionView.adjustedContentInset.top), animated: animated)
  }

  /**
   * A section of browse rows in list mode: standard per-item compositional layout so UIKit lays
   * out and self-sizes only visible cells (or uses a uniform fixed height for non-accessibility
   * grids with no top inset on row 0), avoiding eager layout across thousands of off-screen rows.
   */
  fileprivate func browseListSection(_ index: Int, _ spec: SectionSpec, _ environment: NSCollectionLayoutEnvironment) -> NSCollectionLayoutSection? {
    guard BrowseRegistrations.kinds.contains(spec.kind ?? "") else { return nil }
    let count = collectionView.numberOfItems(inSection: index)
    guard count > 0 else { return nil }
    let leading = CGFloat(spec.inset ?? 0)
    let trailing = CGFloat(spec.insetTrailing ?? spec.inset ?? 0)
    let width = max(0, environment.container.effectiveContentSize.width - leading - trailing)
    let sample = sampleBrowseContent(for: spec)
    let heightDimension = browseRowHeightDimension(sectionId: spec.id, kind: spec.kind ?? "", sample: sample, firstItemId: spec.items.first, width: width)
    let itemSize = NSCollectionLayoutSize(widthDimension: .fractionalWidth(1), heightDimension: heightDimension)
    let item = NSCollectionLayoutItem(layoutSize: itemSize)
    let group = NSCollectionLayoutGroup.vertical(layoutSize: itemSize, subitems: [item])
    let section = NSCollectionLayoutSection(group: group)
    section.contentInsets = NSDirectionalEdgeInsets(top: 0, leading: leading, bottom: 0, trailing: trailing)
    return section
  }

  /** Picks one populated `ItemContent` from the section in O(1) to derive accurate estimated/uniform row heights. */
  private func sampleBrowseContent(for spec: SectionSpec) -> ItemContent? {
    guard let items = store?.items else { return nil }
    for id in spec.items.prefix(32) {
      if let content = items[id] { return content }
    }
    for cell in collectionView.visibleCells {
      if let id = browseItemId(cell), sectionOfItem[id] == spec.id, let content = items[id] { return content }
    }
    return nil
  }

  private func browseRowHeightDimension(sectionId: String, kind: String, sample: ItemContent?, firstItemId: String?, width: CGFloat) -> NSCollectionLayoutDimension {
    switch kind {
    case "tiles":
      let browse = sample?.browse
      if !BrowseMetrics.large(category), let browse, browse.compact != true, (browse.size ?? 0) > 0, (browse.top ?? 0) == 0 {
        let firstTop = firstItemId.flatMap { store?.items[$0]?.browse?.top } ?? 0
        if firstTop == 0 {
          let height = max(1, BrowseMetrics.gridRowHeight(browse, category: category))
          browseAbsoluteHeights[sectionId] = height
          return .absolute(height)
        }
      }
      browseAbsoluteHeights.removeValue(forKey: sectionId)
      let estimated = (browse != nil && (browse?.size ?? 0) > 0) ? BrowseMetrics.gridRowHeight(browse!, category: category) : 220
      return .estimated(max(1, estimated))
    case "collection":
      let coverSize = CGFloat(sample?.browse?.size ?? 50)
      return .estimated(max(1, BrowseMetrics.defaultCollectionRowHeight(size: coverSize, category: category)))
    case "rail":
      let estimated = sample?.browse.map { BrowseMetrics.railHeight($0, width: width, category: category) } ?? 200
      return .estimated(max(1, estimated))
    case "browseTitle":
      let estimated = sample?.browse.map { BrowseMetrics.sectionHeight($0, width: width, category: category) } ?? 44
      return .estimated(max(1, estimated))
    case "browseNote":
      let estimated = sample?.browse.map { BrowseMetrics.noteHeight($0, width: width, category: category) } ?? 30
      return .estimated(max(1, estimated))
    default:
      return .estimated(64)
    }
  }

  /** List mode: browse rows on screen whose content changed are drawn again, and self-sized or fixed-height browse rows whose height changed are reconfigured and relaid out. */
  fileprivate func browseItemsChanged(_ ids: [String]) {
    var visible: [String: UICollectionViewCell] = [:]
    for cell in collectionView.visibleCells {
      if let id = browseItemId(cell) { visible[id] = cell }
    }
    var relayout: [String] = []
    var needsLayoutInvalidation = false
    var seen = Set<String>()
    for id in ids where seen.insert(id).inserted {
      guard let sectionId = sectionOfItem[id], let spec = specs[sectionId],
            let kind = spec.kind, BrowseRegistrations.kinds.contains(kind) else { continue }
      heights.removeValue(forKey: id)
      if kind == "tiles", let cached = browseAbsoluteHeights[sectionId], let browse = store?.items[id]?.browse {
        let expected = BrowseMetrics.gridRowHeight(browse, category: category)
        if browse.compact == true || (browse.top ?? 0) != 0 || abs(expected - cached) > 0.5 {
          needsLayoutInvalidation = true
        }
      }
      if let cell = visible[id] {
        configureBrowse(cell, id: id)
        let width = cell.bounds.width > 0 ? cell.bounds.width : songRowWidth(for: spec)
        if let expected = browseHeight(kind, content: store?.items[id], width: width),
           cell.bounds.height > 0, abs(expected - cell.bounds.height) > 0.5 {
          relayout.append(id)
        }
      } else if measuredItems.contains(id) {
        relayout.append(id)
      }
    }
    guard !relayout.isEmpty || needsLayoutInvalidation else { return }
    if isMoving {
      pendingReconfigure.formUnion(relayout)
      if needsLayoutInvalidation || !relayout.isEmpty { remeasureWhenDropped = true }
      return
    }
    var diffable = dataSource.snapshot()
    let valid = relayout.filter { diffable.indexOfItem($0) != nil }
    if !valid.isEmpty {
      diffable.reconfigureItems(valid)
      for id in valid where visible[id] == nil { measuredItems.remove(id) }
      dataSource.apply(diffable, animatingDifferences: false)
    }
    if needsLayoutInvalidation || !valid.isEmpty {
      listLayout?.invalidateLayout()
    }
  }
}
#endif
