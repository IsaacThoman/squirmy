#if os(iOS)
import UIKit

/** A row's attributes, with how much of its top is cut away under the heading pinned over it. */
final class ListLayoutAttributes: UICollectionViewLayoutAttributes {
  var clipTop: CGFloat = 0
  /** A heading pinned away from where it is laid out. */
  var pinned = false

  override func copy(with zone: NSZone? = nil) -> Any {
    let copy = super.copy(with: zone)
    (copy as? ListLayoutAttributes)?.clipTop = clipTop
    (copy as? ListLayoutAttributes)?.pinned = pinned
    return copy
  }

  override func isEqual(_ object: Any?) -> Bool {
    guard let other = object as? ListLayoutAttributes, other.clipTop == clipTop, other.pinned == pinned else { return false }
    return super.isEqual(object)
  }
}

/** One section as the layout lays it out. */
struct LayoutSection {
  let spec: SectionSpec
  let items: [String]
}

protocol PinnedListLayoutSource: AnyObject {
  /** The sections in the order the collection view has them now. */
  func layoutSections() -> [LayoutSection]
  func itemHeight(_ id: String, width: CGFloat) -> CGFloat
  func headerHeight(_ id: String, width: CGFloat) -> CGFloat
  /** The height of a section's React Native slot (`SectionSpec.slot`), as React Native laid it out at the list's width. */
  func slotHeight(_ name: String) -> CGFloat
  /** The row or heading the list rests on: the content is always tall enough to scroll it to the top. */
  var homeId: String? { get }
  var bottomPadding: CGFloat { get }
  /** Rows are cut off under a pinned heading (the hard edge), rather than scroll on under it. */
  var clipsRows: Bool { get }
  /** Pinned headings are drawn over the list rather than in it (the soft edge: see `ListView.overlay`). */
  var liftsPinnedHeaders: Bool { get }
  /** Frames were worked out again (`slotFrames` among them). */
  func layoutDidPrepare()
}

/** Invalidation for a scroll step: only the headings and the rows whose cut changes. */
private final class ScrollInvalidationContext: UICollectionViewLayoutInvalidationContext {}

/**
 * A one-column list whose section headings pin as Apple Music's queue's do. A heading pins to
 * the top of the view, or under another pinned heading, and stays until the end of its section
 * pushes it off (or for good); one pushed under the heading above it fades. Rows can be cut off
 * at the bottom of the heading pinned over their section, so with headings that have no
 * background a row goes under the heading rather than show through it.
 *
 * Every frame is worked out from heights the source gives, once per change of the data or the
 * width; scrolling moves only the pinned headings and the one or two rows being cut.
 */
final class PinnedListLayout: UICollectionViewLayout {
  static let headerKind = "header"
  /**
   * Room left after the rows of a section that reorders: UIKit's list cell puts its reorder handle
   * at the row's very end, SwiftUI's List (and the queue before this list) 8 pt in from it.
   */
  static let handleMargin: CGFloat = 8

  weak var source: PinnedListLayoutSource?

  private var sections: [LayoutSection] = []
  private var itemFrames: [[CGRect]] = []
  private var headerFrames: [CGRect?] = []
  /** Where each section's slot is laid out, by slot name (in the content, the list's whole width). */
  private(set) var slotFrames: [String: CGRect] = [:]
  /** Where each section ends: a heading pinned until its section ends is pushed off from here. */
  private var sectionEnds: [CGFloat] = []
  private var headerIndex: [String: Int] = [:]
  private var contentHeight: CGFloat = 0
  private var width: CGFloat = 0
  private var needsFullLayout = true
  /** Where `home` is laid out; nil before the first layout. */
  private(set) var homeY: CGFloat?

  override class var layoutAttributesClass: AnyClass { ListLayoutAttributes.self }
  override class var invalidationContextClass: AnyClass { UICollectionViewLayoutInvalidationContext.self }

  // MARK: Laying out

  override func prepare() {
    super.prepare()
    guard let collectionView, let source else { return }
    let bounds = collectionView.bounds
    guard bounds.width > 0, needsFullLayout || bounds.width != width else { return }
    needsFullLayout = false
    if capturesNextUpdate {
      capturesNextUpdate = false
      before = Before(sections: sections, frames: framesById())
    }
    width = bounds.width
    sections = source.layoutSections()
    itemFrames = []
    headerFrames = []
    sectionEnds = []
    headerIndex = [:]
    slotFrames = [:]
    homeY = nil
    var y: CGFloat = 0
    for (index, section) in sections.enumerated() {
      if let slot = section.spec.slot {
        let height = source.slotHeight(slot)
        slotFrames[slot] = CGRect(x: 0, y: y, width: width, height: height)
        y += height
      }
      let inset = CGFloat(section.spec.inset ?? 0)
      let trailingInset = CGFloat(section.spec.insetTrailing ?? section.spec.inset ?? 0)
      let rowWidth = max(0, width - inset - trailingInset)
      if let header = section.spec.header {
        let height = source.headerHeight(header, width: rowWidth)
        headerFrames.append(CGRect(x: inset, y: y, width: rowWidth, height: height))
        headerIndex[header] = index
        if header == source.homeId { homeY = y }
        y += height
      } else {
        headerFrames.append(nil)
      }
      var frames: [CGRect] = []
      frames.reserveCapacity(section.items.count)
      let itemWidth = section.spec.reorder == true ? max(0, rowWidth - Self.handleMargin) : rowWidth
      for item in section.items {
        let height = source.itemHeight(item, width: itemWidth)
        if item == source.homeId { homeY = y }
        frames.append(CGRect(x: inset, y: y, width: itemWidth, height: height))
        y += height
      }
      itemFrames.append(frames)
      sectionEnds.append(y)
    }
    contentHeight = y + source.bottomPadding
    // The list can always scroll `home` to the top, however little comes after it.
    if let homeY { contentHeight = max(contentHeight, homeY + bounds.height) }
    source.layoutDidPrepare()
  }

  override var collectionViewContentSize: CGSize {
    CGSize(width: width, height: contentHeight)
  }

  // MARK: Animated changes

  /** The rows and headings as they were laid out before an animated change, by id, and the sections then. */
  private struct Before {
    let sections: [LayoutSection]
    let frames: [String: CGRect]
  }

  private var before: Before?
  /**
   * The next full layout is an animated change (`ListView` sets it before applying one): the
   * frames from before are kept, so a row that leaves fades where it was and the others move
   * from where they were, while UIKit asks by index paths that no longer name the same rows.
   */
  var capturesNextUpdate = false
  /** Rows of the animated change that came back under another id: their id before, by their id now. */
  var renamed: [String: String] = [:]

  private func framesById() -> [String: CGRect] {
    var frames: [String: CGRect] = [:]
    for (index, section) in sections.enumerated() {
      if let header = section.spec.header, let frame = headerFrames[index] { frames[header] = frame }
      for (item, id) in section.items.enumerated() where item < itemFrames[index].count { frames[id] = itemFrames[index][item] }
    }
    return frames
  }

  private func id(in sections: [LayoutSection], at indexPath: IndexPath) -> String? {
    guard indexPath.section < sections.count, indexPath.item < sections[indexPath.section].items.count else { return nil }
    return sections[indexPath.section].items[indexPath.item]
  }

  override func initialLayoutAttributesForAppearingItem(at itemIndexPath: IndexPath) -> UICollectionViewLayoutAttributes? {
    guard let before, let attributes = itemAttributes(itemIndexPath) else { return super.initialLayoutAttributesForAppearingItem(at: itemIndexPath) }
    guard let id = id(in: sections, at: itemIndexPath), let was = before.frames[renamed[id] ?? id] else {
      // A row that arrives (an Undo) fades in where it goes, under the rows making room for it.
      attributes.alpha = 0
      attributes.zIndex = -1
      return attributes
    }
    attributes.frame = was
    return attributes
  }

  override func finalLayoutAttributesForDisappearingItem(at itemIndexPath: IndexPath) -> UICollectionViewLayoutAttributes? {
    guard let before, let id = id(in: before.sections, at: itemIndexPath), let was = before.frames[id] else {
      return super.finalLayoutAttributesForDisappearingItem(at: itemIndexPath)
    }
    // A row that leaves fades where it was, under the rows closing the gap.
    let attributes = ListLayoutAttributes(forCellWith: itemIndexPath)
    attributes.frame = was
    attributes.alpha = 0
    attributes.zIndex = -1
    return attributes
  }

  override func initialLayoutAttributesForAppearingSupplementaryElement(ofKind elementKind: String, at elementIndexPath: IndexPath)
    -> UICollectionViewLayoutAttributes? {
    guard let before, elementKind == Self.headerKind, let attributes = headerAttributes(elementIndexPath.section),
          let header = sections[elementIndexPath.section].spec.header else {
      return super.initialLayoutAttributesForAppearingSupplementaryElement(ofKind: elementKind, at: elementIndexPath)
    }
    if let was = before.frames[header], let now = headerFrames[elementIndexPath.section] {
      // A heading laid out where it was moves from there; one pinned stays pinned.
      if !attributes.pinned { attributes.frame = attributes.frame.offsetBy(dx: 0, dy: was.minY - now.minY) }
    } else {
      attributes.alpha = 0
    }
    return attributes
  }

  override func finalLayoutAttributesForDisappearingSupplementaryElement(ofKind elementKind: String, at elementIndexPath: IndexPath)
    -> UICollectionViewLayoutAttributes? {
    guard let before, elementKind == Self.headerKind, elementIndexPath.section < before.sections.count,
          let header = before.sections[elementIndexPath.section].spec.header, let was = before.frames[header] else {
      return super.finalLayoutAttributesForDisappearingSupplementaryElement(ofKind: elementKind, at: elementIndexPath)
    }
    let attributes = ListLayoutAttributes(forSupplementaryViewOfKind: elementKind, with: elementIndexPath)
    attributes.frame = was
    attributes.alpha = 0
    return attributes
  }

  override func finalizeCollectionViewUpdates() {
    super.finalizeCollectionViewUpdates()
    before = nil
    renamed = [:]
  }

  /** The animated change has been laid out: later changes are laid out from scratch again. */
  func endAnimatedUpdate() {
    capturesNextUpdate = false
    before = nil
    renamed = [:]
  }

  /** Where a row or heading is laid out, unpinned. */
  func frame(of id: String) -> CGRect? {
    if let section = headerIndex[id] { return headerFrames[section] }
    for (section, layout) in sections.enumerated() {
      if let index = layout.items.firstIndex(of: id) { return itemFrames[section][index] }
    }
    return nil
  }

  // MARK: Pinning

  private var scrollY: CGFloat { collectionView?.contentOffset.y ?? 0 }

  /** How far a heading moves down from where it is laid out to stay pinned, at `offset`. */
  private func pinShift(_ section: Int, at offset: CGFloat) -> CGFloat {
    guard let frame = headerFrames[section], let pin = sections[section].spec.pin else { return 0 }
    let pinAt = pinTop(pin)
    let limit = pin.limit == "none" ? CGFloat.infinity : sectionEnds[section]
    let pinned = offset + pinAt - frame.minY
    let most = limit - frame.height - frame.minY
    return max(0, min(pinned, most))
  }

  /** How far below the top a heading pins: under the heading `below` names, at its height. */
  private func pinTop(_ pin: PinSpec) -> CGFloat {
    guard let below = pin.below, let section = headerIndex[below] else { return 0 }
    return headerFrames[section]?.height ?? 0
  }

  /** Where a section's rows are cut: the bottom of its heading, wherever it is pinned. */
  private func clipLine(_ section: Int, at offset: CGFloat) -> CGFloat? {
    guard source?.clipsRows == true, sections[section].spec.clip == true, let frame = headerFrames[section] else { return nil }
    return frame.maxY + pinShift(section, at: offset)
  }

  private func headerAttributes(_ section: Int) -> ListLayoutAttributes? {
    guard section < headerFrames.count, let frame = headerFrames[section] else { return nil }
    let attributes = ListLayoutAttributes(forSupplementaryViewOfKind: Self.headerKind, with: IndexPath(item: 0, section: section))
    let offset = scrollY
    let shift = pinShift(section, at: offset)
    attributes.frame = frame.offsetBy(dx: 0, dy: shift)
    attributes.pinned = shift > 0
    // Headings over rows; one that others pin under over those.
    let isBase = sections.contains { $0.spec.pin?.below == sections[section].spec.header }
    attributes.zIndex = isBase ? 20 : 10
    if let pin = sections[section].spec.pin, pin.fades == true, frame.height > 0 {
      let pushed = pinTop(pin) - (frame.minY + shift - offset)
      attributes.alpha = pushed <= 0 ? 1 : max(0, 1 - pushed / (frame.height / 2))
    }
    if shift > 0, source?.liftsPinnedHeaders == true {
      overlayAlpha[section] = attributes.alpha
      attributes.alpha = 0
    }
    return attributes
  }

  private var overlayAlpha: [Int: CGFloat] = [:]

  /** The headings pinned at the current offset: their section, frame in the content, opacity and layer. */
  func pinnedHeaders() -> [(section: Int, frame: CGRect, alpha: CGFloat, zIndex: Int)] {
    headerFrames.indices.compactMap { section in
      guard headerFrames[section] != nil, pinShift(section, at: scrollY) > 0, let attributes = headerAttributes(section) else { return nil }
      return (section, attributes.frame, overlayAlpha[section] ?? attributes.alpha, attributes.zIndex)
    }
  }

  private func itemAttributes(_ indexPath: IndexPath) -> ListLayoutAttributes? {
    guard indexPath.section < itemFrames.count, indexPath.item < itemFrames[indexPath.section].count else { return nil }
    let frame = itemFrames[indexPath.section][indexPath.item]
    let attributes = ListLayoutAttributes(forCellWith: indexPath)
    attributes.frame = frame
    if let line = clipLine(indexPath.section, at: scrollY), line > frame.minY {
      let cut = line - frame.minY
      if cut >= frame.height {
        attributes.isHidden = true
      } else {
        attributes.clipTop = cut
      }
    }
    return attributes
  }

  override func layoutAttributesForElements(in rect: CGRect) -> [UICollectionViewLayoutAttributes]? {
    var result: [UICollectionViewLayoutAttributes] = []
    for (section, frames) in itemFrames.enumerated() {
      guard let first = frames.first, let last = frames.last, last.maxY > rect.minY, first.minY < rect.maxY else { continue }
      var index = firstIndex(in: frames, reaching: rect.minY)
      while index < frames.count, frames[index].minY < rect.maxY {
        if let attributes = itemAttributes(IndexPath(item: index, section: section)) { result.append(attributes) }
        index += 1
      }
    }
    for section in headerFrames.indices {
      if let attributes = headerAttributes(section), attributes.frame.intersects(rect) { result.append(attributes) }
    }
    return result
  }

  /** The rows of each section that lie between `top` and `bottom`, as (section, first, last). */
  func itemRanges(from top: CGFloat, to bottom: CGFloat) -> [(Int, Int, Int)] {
    var ranges: [(Int, Int, Int)] = []
    for (section, frames) in itemFrames.enumerated() {
      let first = firstIndex(in: frames, reaching: top)
      guard first < frames.count, frames[first].minY < bottom else { continue }
      var last = first
      while last + 1 < frames.count, frames[last + 1].minY < bottom { last += 1 }
      ranges.append((section, first, last))
    }
    return ranges
  }

  /** The first frame whose bottom is below `y` (a binary search: rows are in order). */
  private func firstIndex(in frames: [CGRect], reaching y: CGFloat) -> Int {
    var low = 0
    var high = frames.count
    while low < high {
      let middle = (low + high) / 2
      if frames[middle].maxY <= y { low = middle + 1 } else { high = middle }
    }
    return low
  }

  override func layoutAttributesForItem(at indexPath: IndexPath) -> UICollectionViewLayoutAttributes? {
    itemAttributes(indexPath)
  }

  override func layoutAttributesForSupplementaryView(ofKind elementKind: String, at indexPath: IndexPath) -> UICollectionViewLayoutAttributes? {
    elementKind == Self.headerKind ? headerAttributes(indexPath.section) : nil
  }

  override func layoutAttributesForInteractivelyMovingItem(at indexPath: IndexPath, withTargetPosition position: CGPoint) -> UICollectionViewLayoutAttributes {
    let attributes = super.layoutAttributesForInteractivelyMovingItem(at: indexPath, withTargetPosition: position)
    // A row picked up is drawn whole wherever it is carried.
    (attributes as? ListLayoutAttributes)?.clipTop = 0
    attributes.isHidden = false
    return attributes
  }

  // MARK: Invalidation

  private var hasPins: Bool {
    sections.contains { $0.spec.pin != nil && $0.spec.header != nil }
  }

  override func shouldInvalidateLayout(forBoundsChange newBounds: CGRect) -> Bool {
    guard let collectionView else { return false }
    if newBounds.size != collectionView.bounds.size { return true }
    return hasPins && newBounds.minY != collectionView.bounds.minY
  }

  override func invalidationContext(forBoundsChange newBounds: CGRect) -> UICollectionViewLayoutInvalidationContext {
    guard let collectionView, newBounds.size == collectionView.bounds.size else {
      needsFullLayout = true
      return super.invalidationContext(forBoundsChange: newBounds)
    }
    let context = ScrollInvalidationContext()
    let headers = headerFrames.indices.filter { headerFrames[$0] != nil }.map { IndexPath(item: 0, section: $0) }
    if !headers.isEmpty { context.invalidateSupplementaryElements(ofKind: Self.headerKind, at: headers) }
    // The rows a cut line passes over between the old offset and the new one change their cut.
    var items: [IndexPath] = []
    for section in itemFrames.indices {
      guard let before = clipLine(section, at: collectionView.bounds.minY), let after = clipLine(section, at: newBounds.minY) else { continue }
      let low = min(before, after) - 1
      let high = max(before, after) + 1
      let frames = itemFrames[section]
      var index = firstIndex(in: frames, reaching: low)
      while index < frames.count, frames[index].minY <= high {
        items.append(IndexPath(item: index, section: section))
        index += 1
      }
    }
    if !items.isEmpty { context.invalidateItems(at: items) }
    return context
  }

  override func invalidateLayout(with context: UICollectionViewLayoutInvalidationContext) {
    if !(context is ScrollInvalidationContext) || context.invalidateEverything || context.invalidateDataSourceCounts {
      needsFullLayout = true
    }
    super.invalidateLayout(with: context)
  }
}
#endif
