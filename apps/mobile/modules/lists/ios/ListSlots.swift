#if os(iOS)
import ExpoModulesCore
import UIKit

/** What a slot tells the list it belongs to. */
protocol ListSlotOwner: AnyObject {
  func slotDidResize(_ slot: ListSlotView)
  func slotDidChangeReveal(_ slot: ListSlotView)
}

/**
 * React Native content inside a native list (`ListSlot` in `modules/lists`): a page's header, a
 * heading of its own, a footer. React Native lays it out at the list's width (it is positioned
 * absolutely at the list's top) and its height says how much room the list leaves for it at the
 * start of the section whose `slot` names it. The list keeps it in a container of its own among
 * the collection view's subviews, never in a reused cell: it is mounted once and stays in the
 * window however far the list scrolls, so a zoom transition still finds what it lines up with.
 *
 * An `overlay` slot is drawn over the list instead and does not scroll; with `reveal`, it fades
 * in as the list scrolls from the first offset to the second (a status bar's edge).
 */
final class ListSlotView: ExpoView {
  weak var owner: ListSlotOwner?
  var name = "" {
    didSet { if name != oldValue { owner?.slotDidResize(self) } }
  }
  var overlay = false
  /** For an overlay: the scroll offsets over which it fades in. */
  var reveal: [Double]? {
    didSet { if reveal != oldValue { owner?.slotDidChangeReveal(self) } }
  }
  /**
   * For a slot in the list: the scroll offsets over which its view tagged `concealedTag` (a page's
   * large title) fades out, as the bar that names the page comes in over it.
   */
  var conceal: [Double]? {
    didSet { if conceal != oldValue { concealed = nil; owner?.slotDidChangeReveal(self) } }
  }
  static let concealedTag = "squirmy-conceals"
  private weak var concealed: UIView?
  private var size: CGSize = .zero

  override func layoutSubviews() {
    super.layoutSubviews()
    guard bounds.size != size else { return }
    size = bounds.size
    owner?.slotDidResize(self)
  }

  /** Fades the tagged view out with the list scrolled to `offset` (`conceal`). */
  func concealAt(_ offset: CGFloat) {
    guard let conceal, conceal.count == 2, conceal[1] > conceal[0] else { return }
    if concealed == nil || concealed?.isDescendant(of: self) != true { concealed = Self.find(Self.concealedTag, in: self) }
    guard let concealed else { return }
    let alpha = 1 - min(1, max(0, (offset - CGFloat(conceal[0])) / CGFloat(conceal[1] - conceal[0])))
    if concealed.alpha != alpha { concealed.alpha = alpha }
  }

  private static func find(_ tag: String, in view: UIView) -> UIView? {
    if view.accessibilityIdentifier == tag { return view }
    for child in view.subviews {
      if let found = find(tag, in: child) { return found }
    }
    return nil
  }

  /** The overlay's opacity with the list scrolled to `offset`. */
  func revealAlpha(_ offset: CGFloat) -> CGFloat {
    guard let reveal, reveal.count == 2, reveal[1] > reveal[0] else { return 1 }
    return min(1, max(0, (offset - CGFloat(reveal[0])) / CGFloat(reveal[1] - reveal[0])))
  }
}

/**
 * Where a slot sits in the collection view: positioned by the list at the frame its layout
 * leaves for it, with the slot at its own origin inside (React Native sets the slot's frame,
 * relative to the list, to its top left). It draws outside its bounds, so a header can fill
 * what an overscroll shows above it. An overlay's container covers the list, and its opacity is
 * the reveal's (React Native owns the slot's own opacity).
 */
final class ListSlotContainer: UIView {
  let slot: ListSlotView

  init(slot: ListSlotView) {
    self.slot = slot
    super.init(frame: .zero)
    clipsToBounds = false
    addSubview(slot)
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

  /** Only the slot's own content takes touches: around it (an overlay covers the whole list) they go to the list. */
  override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
    let hit = super.hitTest(point, with: event)
    return hit === self ? nil : hit
  }
}

/**
 * The empty supplementary view a list-mode layout lays out for a slot; the slot itself is drawn by
 * its container, at the same frame. Touches go through it to the slot: the collection view puts
 * its reusable views among its subviews where it likes, so a spacer can end up over the slot's
 * container (a song page's footer did), and as an ordinary view it took every touch meant for
 * the slot's content.
 */
final class ListSlotSpacer: UICollectionReusableView {
  override func preferredLayoutAttributesFitting(_ layoutAttributes: UICollectionViewLayoutAttributes) -> UICollectionViewLayoutAttributes {
    layoutAttributes
  }

  override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
    nil
  }
}
#endif
