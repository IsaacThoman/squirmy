import ExpoModulesCore
import ExpoUI
import SwiftUI

public final class MenusModule: Module {
  public func definition() -> ModuleDefinition {
    Name("SquirmyMenus")

    ExpoUIView(ActionMenuView.self)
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
