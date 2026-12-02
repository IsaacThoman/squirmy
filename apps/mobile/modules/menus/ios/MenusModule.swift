import ExpoModulesCore
import ExpoUI
import SwiftUI

public final class MenusModule: Module {
  public func definition() -> ModuleDefinition {
    Name("SquirmyMenus")

    ExpoUIView(ActionMenuView.self)
    ExpoUIView(SwipeRowView.self)
    ExpoUIView(QueueRowView.self)
#if os(iOS)
    ExpoUIView(RecycledRowsView.self)
    View(RecycledPoolView.self)
    View(RecycledSlotView.self)
    ExpoUIView(SongRowView.self)
#endif
  }
}

/** One entry of a menu: a button, or a submenu when it has `children`. */
struct MenuEntry: Decodable {
  let id: String
  let title: String
  let icon: String?
  let destructive: Bool?
  let children: [MenuEntry]?
}

final class ActionMenuProps: UIBaseViewProps {
  /** The entries, as a JSON array of `MenuEntry`. Read only when the menu is drawn, which is when it opens. */
  @Field var entries: String = "[]"
  /** `tap`: a menu whose label is the first child. `longPress`: a context menu on the first child. */
  @Field var trigger: String = "tap"
  /**
   * The button that is the anchor runs its action on a tap only, which a finger that moves
   * does not make: a row's button otherwise ran when a sideways drag ended over it, as a swipe
   * that the list did not take as one does.
   */
  @Field var tapOnly: Bool = false
  /** Sends the `id` of the entry chosen. */
  var onSelect = EventDispatcher()
}

/**
 * A menu whose entries come as one prop rather than as a native view each. A row of a list can
 * then carry its menus for the cost of one view, where a `Button` per entry made every row
 * mount (and unmount) dozens of native views it would rarely show. The first child is what the
 * menu hangs on; further children are drawn after the entries, as more of the menu.
 */
struct ActionMenuView: ExpoSwiftUI.View {
  @ObservedObject var props: ActionMenuProps

  init(props: ActionMenuProps) {
    self.props = props
  }

  var body: some View {
    let children = props.children ?? []
    // The child itself, not a `ForEach` of one: a dynamic list in every row costs on each frame.
    if let first = children.first {
      let view: any View = first.childView
      let anchor = props.tapOnly ? AnyView(AnyView(view).buttonStyle(TapOnlyButtonStyle())) : AnyView(view)
      if props.trigger == "longPress" {
        anchor.contextMenu { content(children) }
      } else if #available(iOS 14.0, tvOS 17.0, *) {
        SwiftUI.Menu { content(children) } label: { anchor }
      } else {
        anchor
      }
    }
  }

  @ViewBuilder
  private func content(_ children: [any ExpoSwiftUI.AnyChild]) -> some View {
    MenuEntries(json: props.entries) { id in props.onSelect(["id": id]) }
    ForEach(children.dropFirst(), id: \.childIdentity) { child in
      let view: any View = child.childView
      AnyView(view)
    }
  }
}

/**
 * A plain button that runs on a tap, not on a press that moved before it was let go.
 * VoiceOver's activation runs it too, as it would the button's own action.
 */
struct TapOnlyButtonStyle: PrimitiveButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .onTapGesture { configuration.trigger() }
      .accessibilityAction { configuration.trigger() }
  }
}

/** The entries of a menu, decoded from their JSON only when SwiftUI draws the menu. */
struct MenuEntries: View {
  private var json: String?
  private var entries: [MenuEntry]?
  let select: (String) -> Void

  init(json: String, select: @escaping (String) -> Void) {
    self.json = json
    self.select = select
  }

  init(entries: [MenuEntry], select: @escaping (String) -> Void) {
    self.entries = entries
    self.select = select
  }

  var body: some View {
    let entries = self.entries ?? json.flatMap { try? JSONDecoder().decode([MenuEntry].self, from: Data($0.utf8)) } ?? []
    ForEach(entries, id: \.id) { entry in
      if let children = entry.children {
        submenu(entry, children)
      } else {
        button(entry)
      }
    }
  }

  // As Expo UI's `Menu` and `Button` draw a labelled entry.
  @ViewBuilder
  private func submenu(_ entry: MenuEntry, _ children: [MenuEntry]) -> some View {
    if #available(iOS 14.0, tvOS 17.0, *) {
      if let icon = entry.icon {
        SwiftUI.Menu(entry.title, systemImage: icon) { MenuEntries(entries: children, select: select) }
      } else {
        SwiftUI.Menu(entry.title) { MenuEntries(entries: children, select: select) }
      }
    }
  }

  @ViewBuilder
  private func button(_ entry: MenuEntry) -> some View {
    let role: SwiftUI.ButtonRole? = entry.destructive == true ? .destructive : nil
    if let icon = entry.icon {
      SwiftUI.Button(entry.title, systemImage: icon, role: role) { select(entry.id) }
    } else {
      SwiftUI.Button(entry.title, role: role) { select(entry.id) }
    }
  }
}

/** A swipe action: an icon-only button in `tint`, or red when `destructive`. */
struct SwipeEntry: Decodable {
  let id: String
  let title: String
  let icon: String
  let tint: String?
  let destructive: Bool?
}

final class SwipeRowProps: UIBaseViewProps {
  /** The leading edge's actions as JSON (`SwipeEntry[]`); without it the edge has none. */
  @Field var leading: String?
  @Field var trailing: String?
  @Field var leadingFullSwipe: Bool = true
  @Field var trailingFullSwipe: Bool = true
  /** Sends the `id` of the action chosen. */
  var onSelect = EventDispatcher()
}

/**
 * A list row with swipe actions given as data, as Expo UI's `SwipeActions` with icon-only
 * buttons, but one view where that made a view per button and per edge for every row.
 */
struct SwipeRowView: ExpoSwiftUI.View {
  @ObservedObject var props: SwipeRowProps

  init(props: SwipeRowProps) {
    self.props = props
  }

  var body: some View {
    // The child itself, as Expo UI's `SwipeActions` draws it.
    if let child = props.children?.first {
      let view: any View = child.childView
      rowContent(AnyView(view))
    }
  }

  @ViewBuilder
  private func rowContent(_ content: AnyView) -> some View {
#if os(tvOS)
    content
#else
    let select: (String) -> Void = { id in props.onSelect(["id": id]) }
    if let leading = props.leading, let trailing = props.trailing {
      content
        .swipeActions(edge: .leading, allowsFullSwipe: props.leadingFullSwipe) { SwipeButtons(json: leading, select: select) }
        .swipeActions(edge: .trailing, allowsFullSwipe: props.trailingFullSwipe) { SwipeButtons(json: trailing, select: select) }
    } else if let leading = props.leading {
      content.swipeActions(edge: .leading, allowsFullSwipe: props.leadingFullSwipe) { SwipeButtons(json: leading, select: select) }
    } else if let trailing = props.trailing {
      content.swipeActions(edge: .trailing, allowsFullSwipe: props.trailingFullSwipe) { SwipeButtons(json: trailing, select: select) }
    } else {
      content
    }
#endif
  }
}

#if !os(tvOS)
/** A row's swipe actions, from their JSON: `SwipeRowView`'s and a recycled row's (`RecycledRows.swift`). */
struct SwipeButtons: View {
  let json: String
  let select: (String) -> Void

  var body: some View {
    let entries = (try? JSONDecoder().decode([SwipeEntry].self, from: Data(json.utf8))) ?? []
    ForEach(entries, id: \.id) { entry in
      let button = SwiftUI.Button(entry.title, systemImage: entry.icon, role: entry.destructive == true ? .destructive : nil) {
        select(entry.id)
      }
      .labelStyle(.iconOnly)
      // Converted as Expo UI's `tint` modifier converts its colour.
      if let tint = entry.tint.flatMap({ try? Color.convert(from: $0) }) {
        button.tint(AnyShapeStyle(tint))
      } else {
        button
      }
    }
  }
}

#endif
