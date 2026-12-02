import ExpoModulesCore
import ExpoUI
import SwiftUI

#if os(iOS)
/**
 The rows of a long `List`, of which JavaScript draws only those near the screen and hands them
 other items as the list scrolls: Expo UI's recycling `List.ForEach`, built so that `List` never
 has to look at the rows it doesn't show.

 `List` keeps the identity and traits of every row (5,000 of them in a long playlist) and
 gathers them again whenever its rows change (`SectionAccumulator`). Expo UI's rows were a
 conditional over dynamic content, so `List` had to make each row's view to learn what it was;
 and a row whose slot JavaScript handed another item changed, so it did that many times a
 second while the list scrolled. Here every row is one view whatever it shows (`RecycledRow`),
 so its identity comes from `itemKeys` alone, and its root reads nothing that changes as its
 slot is handed another item: the traits `List` reads there (insets, separator, swipe actions'
 options) are the list's, and the item and its swipe actions are views inside the row that
 follow the slot.
 */
final class RecycledRowsProps: UIBaseViewProps {
  @Field var itemKeys: [String] = []
  /** Increases whenever `itemKeys` change, so events from before are dropped. */
  @Field var revision: Int = 0
  /** The height of a row not yet drawn. */
  @Field var estimatedItemSize: Double = 64
  @Field var moveEnabled: Bool = false
  /** The rows' `listRowInsets` from the list's edges. */
  @Field var insetLeading: Double = 0
  @Field var insetTrailing: Double = 0
  @Field var separatorTint: Color?
  /** The keys of the rows without a separator under them. */
  @Field var hiddenSeparators: [String] = []
  @Field var leadingFullSwipe: Bool = true
  @Field var trailingFullSwipe: Bool = true
  var onMove = EventDispatcher()
  /** The first and last index of the rows on screen, when they change. */
  var onWindowChange = EventDispatcher()
}

struct RecycledRowsView: ExpoSwiftUI.View {
  @ObservedObject var props: RecycledRowsProps
  @StateObject private var window = RecycledRowsWindow()

  init(props: RecycledRowsProps) {
    self.props = props
  }

  var body: some View {
    let revision = props.revision
    let pool = (props.children ?? []).lazy.compactMap { ($0.childView as? RecycledPoolView)?.props }.first
    if let pool {
      ForEach(Array(props.itemKeys.enumerated()), id: \.element) { index, key in
        RecycledRow(itemKey: key, index: index, listProps: props, pool: pool, window: window)
      }
      .onMove(perform: props.moveEnabled ? { sources, destination in
        props.onMove(["sourceIndices": Array(sources), "destination": destination, "revision": revision])
      } : nil)
    }
  }
}

final class RecycledPoolProps: ExpoSwiftUI.ViewProps {}

/** Holds the slots, so mounting one never republishes the list's own props. */
struct RecycledPoolView: ExpoSwiftUI.View {
  @ObservedObject var props: RecycledPoolProps

  init(props: RecycledPoolProps) {
    self.props = props
  }

  var body: some View {
    EmptyView()
  }
}

/** A slot: the item JavaScript drew in it (its one child) and the item's swipe actions. */
final class RecycledSlotProps: ExpoSwiftUI.ViewProps {
  @Field var itemKey: String = ""
  @Field var index: Int = 0
  @Field var revision: Int = 0
  /** Swipe actions as JSON (`SwipeEntry[]`); without them that edge does not swipe. */
  @Field var leading: String?
  @Field var trailing: String?
  /** Sends the `id` of the swipe action chosen. */
  var onSwipe = EventDispatcher()

  /** Whether the slot holds the item of the row at `index`. */
  func holds(_ itemKey: String, index: Int, revision: Int) -> Bool {
    self.itemKey == itemKey && self.index == index && self.revision == revision
  }

  /** The slot of a row before the pool has any. */
  static let empty = RecycledSlotProps()
}

struct RecycledSlotView: ExpoSwiftUI.View {
  @ObservedObject var props: RecycledSlotProps

  init(props: RecycledSlotProps) {
    self.props = props
  }

  // Drawn by the row that shows it (`RecycledItem`), not where JavaScript mounts it.
  var body: some View {
    EmptyView()
  }
}

/**
 The row of `itemKeys[index]`. Its root reads only the list's props, which change with the items:
 the slot (`index % slots`) is looked up by the views inside it, so a pool that grows, which hands
 every row another slot, changes no row's root either.
 */
private struct RecycledRow: View {
  let itemKey: String
  let index: Int
  @ObservedObject var listProps: RecycledRowsProps
  let pool: RecycledPoolProps
  let window: RecycledRowsWindow

  var body: some View {
    let revision = listProps.revision
    RecycledItemLookup(pool: pool, itemKey: itemKey, index: index, revision: revision, listProps: listProps, window: window)
      .listRowInsets(EdgeInsets(top: 0, leading: listProps.insetLeading, bottom: 0, trailing: listProps.insetTrailing))
      .listRowBackground(Color.clear)
      .listRowSeparator(listProps.hiddenSeparators.contains(itemKey) ? .hidden : .visible, edges: .bottom)
      .listRowSeparatorTint(listProps.separatorTint, edges: .bottom)
      .swipeActions(edge: .leading, allowsFullSwipe: listProps.leadingFullSwipe) {
        RecycledSwipesLookup(pool: pool, leading: true, itemKey: itemKey, index: index, revision: revision)
      }
      .swipeActions(edge: .trailing, allowsFullSwipe: listProps.trailingFullSwipe) {
        RecycledSwipesLookup(pool: pool, leading: false, itemKey: itemKey, index: index, revision: revision)
      }
  }
}

/** The row's item, from the slot JavaScript assigns `index` to (`index % slots`), followed as the pool changes. */
private struct RecycledItemLookup: View {
  @ObservedObject var pool: RecycledPoolProps
  let itemKey: String
  let index: Int
  let revision: Int
  let listProps: RecycledRowsProps
  let window: RecycledRowsWindow

  var body: some View {
    RecycledItem(slot: pool.slot(for: index), itemKey: itemKey, index: index, revision: revision, listProps: listProps, window: window)
  }
}

private extension RecycledPoolProps {
  func slot(for index: Int) -> RecycledSlotProps {
    guard let slots = children, !slots.isEmpty, let slot = slots[index % slots.count].childView as? RecycledSlotView else {
      return RecycledSlotProps.empty
    }
    return slot.props
  }
}

/** A row's swipe actions on one edge, from its slot. */
private struct RecycledSwipesLookup: View {
  @ObservedObject var pool: RecycledPoolProps
  let leading: Bool
  let itemKey: String
  let index: Int
  let revision: Int

  var body: some View {
    RecycledSwipes(slot: pool.slot(for: index), leading: leading, itemKey: itemKey, index: index, revision: revision)
  }
}

/** A row's swipe actions on one edge: its item's, none while its slot holds another item. */
private struct RecycledSwipes: View {
  @ObservedObject var slot: RecycledSlotProps
  let leading: Bool
  let itemKey: String
  let index: Int
  let revision: Int

  var body: some View {
    if slot.holds(itemKey, index: index, revision: revision), let json = leading ? slot.leading : slot.trailing {
      SwipeButtons(json: json) { [slot] id in slot.onSwipe(["id": id]) }
    }
  }
}

/** The row's item once its slot holds it; until then a clear space of its last measured (or the estimated) height. */
private struct RecycledItem: View {
  @ObservedObject var slot: RecycledSlotProps
  let itemKey: String
  let index: Int
  let revision: Int
  let listProps: RecycledRowsProps
  let window: RecycledRowsWindow
  @State private var token = UUID()
  @State private var onScreen = false

  var body: some View {
    // One stack whatever it holds: the row stays one view.
    ZStack(alignment: .topLeading) {
      if slot.holds(itemKey, index: index, revision: revision), let child = slot.children?.first {
        let view: any View = child.childView
        // Measured in the background, which leaves the item's own layout alone.
        AnyView(view)
          .id(itemKey)
          .background(Color.clear.onGeometryChange(for: CGSize.self, of: { $0.size }) { size in
            window.measure(size, for: itemKey, revision: revision)
          })
          // SwiftUI places the item: `measure()` must skip its React Native origin, as for Expo UI's views.
          .onAppear { slot.shadowNodeProxy.setContentOrigin?(.zero) }
      } else {
        // Hides the previous item while JavaScript fills the slot.
        Color.clear
          .frame(width: 0, height: window.size(for: itemKey, fallback: listProps.estimatedItemSize))
          .accessibilityHidden(true)
      }
    }
    .onAppear {
      onScreen = true
      window.appear(itemKey, index: index, token: token, props: listProps)
    }
    // `List` keeps the views of many rows it doesn't show: only those on screen say so again.
    .onChange(of: revision) { _ in
      if onScreen { window.appear(itemKey, index: index, token: token, props: listProps) }
    }
    .onDisappear {
      onScreen = false
      window.disappear(itemKey, token: token)
    }
  }
}

/**
 Which rows are on screen, sent to JavaScript batched (once per run loop pass) and only when the
 range changes; and the heights rows were drawn at, for their space while they wait for their
 item again. Changes nothing SwiftUI observes.
 */
final class RecycledRowsWindow: ObservableObject {
  private weak var props: RecycledRowsProps?
  private var appeared: [String: Int] = [:]
  private var tokens: [String: UUID] = [:]
  private var sizes: [String: CGFloat] = [:]
  private var width: CGFloat = 0
  private var revision = -1
  private var pending: DispatchWorkItem?
  private var lastSent: [Int] = []

  deinit {
    pending?.cancel()
  }

  private func reset(_ props: RecycledRowsProps) {
    self.props = props
    guard revision != props.revision else {
      return
    }
    revision = props.revision
    sizes.removeAll()
    let keys = Set(props.itemKeys)
    appeared = appeared.filter { keys.contains($0.key) }
    tokens = tokens.filter { keys.contains($0.key) }
    lastSent = []
    schedule()
  }

  func appear(_ key: String, index: Int, token: UUID, props: RecycledRowsProps) {
    reset(props)
    guard props.itemKeys.indices.contains(index), props.itemKeys[index] == key else {
      return
    }
    appeared[key] = index
    tokens[key] = token
    schedule()
  }

  func disappear(_ key: String, token: UUID) {
    // A row that was replaced may disappear after its replacement appeared.
    guard tokens[key] == token else {
      return
    }
    appeared.removeValue(forKey: key)
    tokens.removeValue(forKey: key)
    if appeared.isEmpty { lastSent = [] }
    schedule()
  }

  func size(for key: String, fallback: Double) -> CGFloat {
    sizes[key] ?? CGFloat(fallback)
  }

  func measure(_ size: CGSize, for key: String, revision: Int) {
    guard revision == self.revision, size.height.isFinite, size.height > 0 else {
      return
    }
    // Heights drawn at another width (the screen turned) no longer hold.
    if size.width != width {
      if width > 0 { sizes.removeAll() }
      width = size.width
    }
    sizes[key] = size.height
  }

  private func schedule() {
    guard pending == nil else {
      return
    }
    let work = DispatchWorkItem { [weak self] in
      guard let self else { return }
      self.pending = nil
      guard let props = self.props, let first = self.appeared.values.min(), let last = self.appeared.values.max() else {
        return
      }
      let event = [first, last, self.revision]
      guard event != self.lastSent else {
        return
      }
      self.lastSent = event
      props.onWindowChange(["first": first, "last": last, "revision": self.revision])
    }
    pending = work
    DispatchQueue.main.async(execute: work)
  }
}
#endif
