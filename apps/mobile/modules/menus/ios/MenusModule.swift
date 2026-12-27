import ExpoModulesCore
import ExpoUI
import SwiftUI

public final class MenusModule: Module {
  public func definition() -> ModuleDefinition {
    Name("SquirmyMenus")

    ExpoUIView(ActionMenuView.self)

    /** iPhone and iPad: the share sheet for a link, showing `title` and the artwork at `image` (`ShareLinkItem`). */
    AsyncFunction("shareLink") { (url: String, title: String, image: String?, promise: Promise) in
      #if os(iOS)
      guard let link = URL(string: url) else {
        promise.reject("ERR_SHARE_URL", "Not a link: \(url)")
        return
      }
      DispatchQueue.main.async {
        ShareLinkItem.share(url: link, title: title, image: image.flatMap(URL.init(string:))) { shared in promise.resolve(shared) }
      }
      #else
      promise.resolve(false)
      #endif
    }

    /**
     * The app's tint, on every window: what UIKit draws in it without a colour of its own takes
     * the accent rather than system blue (an alert's and a confirmation's buttons, a text field's
     * cursor and selection, the share sheet's). `#RRGGBB`; JavaScript sets it again as the
     * appearance or Increase Contrast changes the accent. A window made later takes it as it
     * appears: React Native shows each alert in a window of its own (`RCTAlertController`).
     */
    Function("setWindowTint") { (hex: String) in
      guard let color = Self.color(hex) else { return }
      DispatchQueue.main.async {
        Self.tint = color
        if Self.tintObserver == nil {
          Self.tintObserver = NotificationCenter.default.addObserver(forName: UIWindow.didBecomeVisibleNotification, object: nil, queue: .main) { note in
            (note.object as? UIWindow)?.tintColor = Self.tint
          }
        }
        for scene in UIApplication.shared.connectedScenes {
          guard let scene = scene as? UIWindowScene else { continue }
          for window in scene.windows { window.tintColor = color }
        }
      }
    }
  }

  /** The tint `setWindowTint` last set, for windows that appear after it. */
  nonisolated(unsafe) private static var tint: UIColor?
  nonisolated(unsafe) private static var tintObserver: NSObjectProtocol?

  private static func color(_ hex: String) -> UIColor? {
    let digits = hex.hasPrefix("#") ? String(hex.dropFirst()) : hex
    guard digits.count == 6, let value = UInt32(digits, radix: 16) else { return nil }
    return UIColor(red: CGFloat((value >> 16) & 0xFF) / 255, green: CGFloat((value >> 8) & 0xFF) / 255, blue: CGFloat(value & 0xFF) / 255, alpha: 1)
  }
}

/**
 * One entry of a menu: a button, a submenu when it has `children`, or with `inline` a section
 * of the menu (its entries set apart by dividers). `checked` marks a submenu's current choice.
 */
struct MenuEntry: Decodable {
  let id: String
  let title: String
  /** A quieter line under the title, as a setting's value ("1×", "15 min"). */
  let subtitle: String?
  /** What VoiceOver reads instead of the title and subtitle. */
  let label: String?
  let icon: String?
  let destructive: Bool?
  let checked: Bool?
  let children: [MenuEntry]?
  let inline: Bool?
  /** With `inline`: its entries in a row across the menu, as a `ControlGroup` draws them. */
  let row: Bool?
  /** With `row`: symbols alone, four across (a song's Save, Download, Add to Playlist and Share). The compact group draws four that way already. */
  let compact: Bool?

  static func decode(_ json: String) -> [MenuEntry] {
    (try? JSONDecoder().decode([MenuEntry].self, from: Data(json.utf8))) ?? []
  }
}

final class ActionMenuProps: UIBaseViewProps {
  /** The entries, as a JSON array of `MenuEntry`. Decoded only while the menu is visible. */
  @Field var entries: String = "[]"
  @Field var updatesWhileOpen: Bool = false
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
      // In the order given wherever the menu opens: SwiftUI otherwise turns a menu that opens
      // upwards upside down, so Block came first (`docs/ios-design.md`, Menus).
      if props.trigger == "longPress" {
        anchor.contextMenu { content(children) }.menuOrder(.fixed)
      } else if #available(iOS 14.0, tvOS 17.0, *) {
        #if os(iOS)
        // SwiftUI.Menu has no destructive role for a submenu. menuEntriesJson omits this
        // key on ordinary entries, so those menus stay in SwiftUI without a decode at mount.
        // The player's menu also needs a stable button as song actions come and go.
        if children.count == 1, props.updatesWhileOpen || props.entries.contains("\"destructive\"") {
          MenuButton(props: props, entries: props.updatesWhileOpen ? props.entries : nil)
            .frame(width: 44, height: 44).background { anchor.accessibilityHidden(true) }
        } else {
          SwiftUI.Menu { content(children) } label: { anchor }.menuOrder(.fixed)
        }
        #else
        SwiftUI.Menu { content(children) } label: { anchor }.menuOrder(.fixed)
        #endif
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

#if os(iOS)
/** As in the queue's ListMenus, build the system menu only when the button opens it. */
private struct MenuButton: UIViewRepresentable {
  let props: ActionMenuProps
  let entries: String?

  final class Button: UIButton {
    weak var props: ActionMenuProps?
    var entries: String?
  }

  func makeUIView(context: Context) -> Button {
    let button = Button(type: .custom)
    button.showsMenuAsPrimaryAction = true
    button.preferredMenuElementOrder = .fixed
    button.menu = UIMenu(children: [UIDeferredMenuElement.uncached { [weak button] complete in
      guard let props = button?.props else { return complete([]) }
      complete(Self.elements(MenuEntry.decode(props.entries)) { id in props.onSelect(["id": id]) })
    }])
    return button
  }

  func updateUIView(_ button: Button, context: Context) {
    button.props = props
    let previous = button.entries
    button.entries = entries
    guard let previous, let entries, previous != entries else { return }
    // A skip can change a single artist link into several named links.
    // JS handles the latest entries, so update their visible actions too.
    // Decode only while open. UIKit also asks once per visible submenu.
    lazy var current = MenuEntry.decode(entries)
    button.contextMenuInteraction?.updateVisibleMenu { menu in
      let rows = menu.title.isEmpty ? current : Self.children(of: menu.identifier.rawValue, in: current)
      guard let rows else { return menu }
      return menu.replacingChildren(Self.elements(rows) { id in props.onSelect(["id": id]) })
    }
  }

  private static func children(of id: String, in entries: [MenuEntry]) -> [MenuEntry]? {
    for entry in entries {
      guard let children = entry.children else { continue }
      if entry.id == id { return children }
      if let nested = Self.children(of: id, in: children) { return nested }
    }
    return nil
  }

  private static func elements(_ entries: [MenuEntry], select: @escaping (String) -> Void) -> [UIMenuElement] {
    entries.map { entry in
      let image = entry.icon.flatMap { UIImage(systemName: $0) }
      if let children = entry.children {
        var options: UIMenu.Options = []
        if entry.inline == true { options.insert(.displayInline) }
        if entry.destructive == true { options.insert(.destructive) }
        let menu = UIMenu(title: entry.title, image: image, identifier: .init(rawValue: entry.id),
                          options: options, children: elements(children, select: select))
        menu.subtitle = entry.subtitle
        if let label = entry.label { menu.accessibilityLabel = label }
        if entry.row == true, !UIApplication.shared.preferredContentSizeCategory.isAccessibilityCategory {
          menu.preferredElementSize = entry.compact == true ? .small : .medium
        }
        return menu
      }
      let action = UIAction(title: entry.title, image: image, attributes: entry.destructive == true ? .destructive : []) { _ in
        select(entry.id)
      }
      action.subtitle = entry.subtitle
      if let label = entry.label { action.accessibilityLabel = label }
      if entry.checked == true { action.state = .on }
      return action
    }
  }
}
#endif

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
    let entries = self.entries ?? json.map(MenuEntry.decode) ?? []
    ForEach(entries, id: \.id) { entry in
      if let children = entry.children, entry.inline == true {
        if entry.row == true, rowGroups, !largeText {
          row(children)
        } else if entry.title.isEmpty {
          Section { MenuEntries(entries: children, select: select) }
        } else {
          Section(entry.title) { MenuEntries(entries: children, select: select) }
        }
      } else if let children = entry.children {
        submenu(entry, children)
      } else if entry.checked == true {
        checked(entry)
      } else {
        button(entry)
      }
    }
  }

  /**
   * At the accessibility text sizes a row of buttons is a section of full-width labelled rows, as
   * UIKit's menus draw their small and medium elements there: the symbols alone are no larger, and
   * their names would not fit across. The menu scrolls when they are more than the screen holds.
   * Read from the app's setting rather than the environment, which a menu's button may cap (Now
   * Playing's ⋯ is held at the default size, as the system's circular buttons are).
   */
  private var largeText: Bool {
    #if os(iOS)
    return UIApplication.shared.preferredContentSizeCategory.isAccessibilityCategory
    #else
    return false
    #endif
  }

  /** Whether a section can draw as a row of buttons: the compact control group exists on iOS only, so the TV lists them. */
  private var rowGroups: Bool {
    #if os(iOS)
    if #available(iOS 16.4, *) { return true }
    #endif
    return false
  }

  @ViewBuilder
  private func row(_ children: [MenuEntry]) -> some View {
    #if os(iOS)
    if #available(iOS 16.4, *) {
      Section { ControlGroup { MenuEntries(entries: children, select: select) }.controlGroupStyle(.compactMenu) }
    }
    #endif
  }

  /** The current choice of a submenu: a toggle that is on, as a picker in a menu draws its checkmark. */
  @ViewBuilder
  private func checked(_ entry: MenuEntry) -> some View {
    let on = Binding(get: { true }, set: { _ in select(entry.id) })
    Group {
      if let icon = entry.icon {
        Toggle(isOn: on) { Label(entry.title, systemImage: icon) }
      } else {
        Toggle(entry.title, isOn: on)
      }
    }
    .spokenLabel(entry.label)
  }

  // As Expo UI's `Menu` and `Button` draw a labelled entry: a title, a subtitle under it, and a symbol.
  @ViewBuilder
  private func submenu(_ entry: MenuEntry, _ children: [MenuEntry]) -> some View {
    if #available(iOS 14.0, tvOS 17.0, *) {
      if let subtitle = entry.subtitle {
        SwiftUI.Menu {
          MenuEntries(entries: children, select: select)
        } label: {
          Text(entry.title)
          Text(subtitle)
          if let icon = entry.icon { Image(systemName: icon) }
        }
        .accessibilityLabel(entry.label ?? "\(entry.title), \(subtitle)")
      } else if let icon = entry.icon {
        SwiftUI.Menu(entry.title, systemImage: icon) { MenuEntries(entries: children, select: select) }.spokenLabel(entry.label)
      } else {
        SwiftUI.Menu(entry.title) { MenuEntries(entries: children, select: select) }.spokenLabel(entry.label)
      }
    }
  }

  @ViewBuilder
  private func button(_ entry: MenuEntry) -> some View {
    let role: SwiftUI.ButtonRole? = entry.destructive == true ? .destructive : nil
    if let subtitle = entry.subtitle {
      SwiftUI.Button(role: role) { select(entry.id) } label: {
        Text(entry.title)
        Text(subtitle)
        if let icon = entry.icon { Image(systemName: icon) }
      }
      .accessibilityLabel(entry.label ?? "\(entry.title), \(subtitle)")
    } else if let icon = entry.icon {
      SwiftUI.Button(entry.title, systemImage: icon, role: role) { select(entry.id) }.spokenLabel(entry.label)
    } else {
      SwiftUI.Button(entry.title, role: role) { select(entry.id) }.spokenLabel(entry.label)
    }
  }
}

private extension View {
  /** What VoiceOver reads for an entry, when it says more than the title (`MenuEntry.label`); the title otherwise. */
  @ViewBuilder
  func spokenLabel(_ label: String?) -> some View {
    if let label { accessibilityLabel(label) } else { self }
  }
}
