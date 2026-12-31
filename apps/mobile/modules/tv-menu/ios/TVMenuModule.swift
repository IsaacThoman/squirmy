import ExpoModulesCore
import UIKit

/** Tracks open system context and button menus so JavaScript (such as idle return) knows when one is on screen. */
private final class MenuVisibilityTracker {
  static let shared = MenuVisibilityTracker()
  private var openCount = 0
  private var listeners: [UUID: (Bool) -> Void] = [:]

  var isOpen: Bool { openCount > 0 }

  func addListener(_ listener: @escaping (Bool) -> Void) -> UUID {
    let id = UUID()
    listeners[id] = listener
    return id
  }

  func removeListener(_ id: UUID) {
    listeners.removeValue(forKey: id)
  }

  func opened() {
    let wasOpen = openCount > 0
    openCount += 1
    if !wasOpen { notify(true) }
  }

  func closed() {
    let run = {
      guard self.openCount > 0 else { return }
      self.openCount -= 1
      if self.openCount == 0 { self.notify(false) }
    }
    if Thread.isMainThread { run() } else { DispatchQueue.main.async(execute: run) }
  }

  private func notify(_ open: Bool) {
    for listener in listeners.values { listener(open) }
  }
}

public class TVMenuModule: Module {
  private var visibilityListener: UUID?

  public func definition() -> ModuleDefinition {
    Name("SquirmyTVMenu")
    Events("menuOpenChanged")

    OnCreate { [weak self] in
      DispatchQueue.main.async { [weak self] in
        guard let self else { return }
        self.visibilityListener = MenuVisibilityTracker.shared.addListener { [weak self] open in
          self?.sendEvent("menuOpenChanged", ["open": open])
        }
      }
    }

    OnDestroy {
      let id = self.visibilityListener
      self.visibilityListener = nil
      if let id {
        DispatchQueue.main.async {
          MenuVisibilityTracker.shared.removeListener(id)
        }
      }
    }

    Function("isMenuOpen") { () -> Bool in
      if Thread.isMainThread { return MenuVisibilityTracker.shared.isOpen }
      return DispatchQueue.main.sync { MenuVisibilityTracker.shared.isOpen }
    }

    View(TVTabPage.self)
    View(TVLibraryList.self)
    View(TVTabFocusView.self) {
      Events("onFocusWithinChange")
    }

    View(TVMenuView.self) {
      Events("onAction")
      Prop("title") { (view: TVMenuView, title: String?) in
        view.title = title ?? ""
      }
      Prop("actions") { (view: TVMenuView, actions: [MenuAction]?) in
        view.actions = actions ?? []
      }
    }

    View(TVPlayerView.self) {
      Events("onCommand")
      Prop("items") { (view: TVPlayerView, items: [PlayerItem]) in view.update(items) }
      Prop("timer") { (view: TVPlayerView, timer: String?) in view.timer.text = timer }
    }

    View(TVTimelineView.self) {
      Prop("progress") { (view: TVTimelineView, value: Double) in view.progress = value }
      Prop("elapsed") { (view: TVTimelineView, value: String) in view.elapsed.text = value }
      Prop("remaining") { (view: TVTimelineView, value: String) in view.remaining.text = value }
      Prop("active") { (view: TVTimelineView, value: Bool) in view.active = value }
      Prop("preview") { (view: TVTimelineView, value: Bool) in view.preview = value }
      OnViewDidUpdateProps { (view: TVTimelineView) in view.setNeedsLayout() }
    }

    View(TVButtonView.self) {
      // Avoid `onPress`: react-native-tvos registers `topPress` as a bubbling event on every view.
      Events("onButtonPress", "onAction")
      Prop("title") { (view: TVButtonView, title: String?) in
        view.title = title
      }
      Prop("systemImage") { (view: TVButtonView, image: String?) in
        view.systemImage = image
      }
      Prop("prominent") { (view: TVButtonView, prominent: Bool?) in
        view.prominent = prominent ?? false
      }
      Prop("selected") { (view: TVButtonView, selected: Bool?) in
        view.selected = selected ?? false
      }
      Prop("tint") { (view: TVButtonView, tint: UIColor?) in
        view.tint = tint
      }
      Prop("actions") { (view: TVButtonView, actions: [MenuAction]?) in
        view.actions = actions ?? []
      }
      Prop("enabled") { (view: TVButtonView, enabled: Bool?) in
        view.button.isEnabled = enabled ?? true
      }
      OnViewDidUpdateProps { (view: TVButtonView) in
        view.configure()
      }
    }
  }
}

struct MenuAction: Record {
  @Field var id: String = ""
  @Field var title: String = ""
  @Field var subtitle: String?
  /** An SF Symbol. */
  @Field var image: String?
  @Field var destructive: Bool = false
  @Field var disabled: Bool = false
  /** On: a checkmark. */
  @Field var checked: Bool = false
  /** A submenu, such as the playlists under Add to Playlist. */
  @Field var children: [MenuAction]?
  /** Shown inline, set apart by separators, rather than as a submenu. */
  @Field var inline: Bool = false
}

/**
 * Gives the focusable view inside it the system's context menu: hold the remote's click on it
 * and the glass menu opens beside it, as across tvOS. React Native's `Pressable` is that view;
 * a menu choice comes back as `onAction` with the action's id.
 */
/** A menu entry, its submenus and inline groups included; `choose` gets the id of what was picked. */
func menuElement(_ action: MenuAction, choose: @escaping (String) -> Void) -> UIMenuElement? {
  let image = action.image.flatMap { UIImage(systemName: $0) }
  if let children = action.children {
    let elements = children.compactMap { menuElement($0, choose: choose) }
    if action.inline && elements.isEmpty { return nil }
    return UIMenu(title: action.title, image: image, options: action.inline ? .displayInline : [], children: elements)
  }
  let item = UIAction(title: action.title, image: image) { _ in choose(action.id) }
  if let subtitle = action.subtitle { item.subtitle = subtitle }
  var attributes: UIMenuElement.Attributes = []
  if action.destructive { attributes.insert(.destructive) }
  if action.disabled { attributes.insert(.disabled) }
  item.attributes = attributes
  item.state = action.checked ? .on : .off
  return item
}

final class TVMenuView: ExpoView, UIContextMenuInteractionDelegate {
  let onAction = EventDispatcher()
  var title = ""
  var actions: [MenuAction] = [] { didSet { attach() } }
  private lazy var interaction = UIContextMenuInteraction(delegate: self)
  private weak var host: UIView?
  private var menuOpen = false

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    clipsToBounds = false
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    // Off screen, the menu lets go of its view: React Native reuses views, and one given to
    // another row must not keep this row's menu.
    if window == nil { detach() } else { attach() }
  }

  deinit {
    endMenu()
    host?.removeInteraction(interaction)
  }

  private func endMenu() {
    guard menuOpen else { return }
    menuOpen = false
    MenuVisibilityTracker.shared.closed()
  }

  private func detach() {
    endMenu()
    host?.removeInteraction(interaction)
    host = nil
  }

  override func didAddSubview(_ subview: UIView) {
    super.didAddSubview(subview)
    attach()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    if host == nil || host?.isDescendant(of: self) != true { attach() }
  }

  /** Moves the interaction onto the first focusable view inside, or takes it off without actions. */
  private func attach() {
    let target = actions.isEmpty || window == nil ? nil : focusable(in: self)
    if target === host, target != nil { return }
    endMenu()
    host?.removeInteraction(interaction)
    host = target
    target?.addInteraction(interaction)
  }

  private func focusable(in view: UIView) -> UIView? {
    for child in view.subviews {
      if child.canBecomeFocused { return child }
      if let found = focusable(in: child) { return found }
    }
    return nil
  }

  private func element(_ action: MenuAction) -> UIMenuElement? {
    menuElement(action) { [weak self] id in self?.onAction(["id": id]) }
  }

  func contextMenuInteraction(_ interaction: UIContextMenuInteraction, configurationForMenuAtLocation location: CGPoint) -> UIContextMenuConfiguration? {
    let items = actions.compactMap(element)
    guard !items.isEmpty else { return nil }
    return UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { _ in
      // The focused item already names this menu. On tvOS 26 a header overlaps the first action.
      UIMenu(title: "", children: items)
    }
  }

  func contextMenuInteraction(_ interaction: UIContextMenuInteraction, willDisplayMenuFor configuration: UIContextMenuConfiguration, animator: (any UIContextMenuInteractionAnimating)?) {
    guard !menuOpen else { return }
    menuOpen = true
    MenuVisibilityTracker.shared.opened()
  }

  func contextMenuInteraction(_ interaction: UIContextMenuInteraction, willEndFor configuration: UIContextMenuConfiguration, animator: (any UIContextMenuInteractionAnimating)?) {
    // A queue action can remove the host before UIKit finishes restoring focus.
    guard menuOpen, let animator else { return endMenu() }
    menuOpen = false
    animator.addCompletion { MenuVisibilityTracker.shared.closed() }
  }
}

final class TrackedMenuButton: UIButton {
  private(set) var isMenuOpen = false
  var onMenuDidClose: (() -> Void)?

  deinit {
    endMenu()
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil { endMenu() }
  }

  private func endMenu() {
    guard isMenuOpen else { return }
    isMenuOpen = false
    MenuVisibilityTracker.shared.closed()
    onMenuDidClose?()
  }

  override func contextMenuInteraction(_ interaction: UIContextMenuInteraction, willDisplayMenuFor configuration: UIContextMenuConfiguration, animator: (any UIContextMenuInteractionAnimating)?) {
    super.contextMenuInteraction(interaction, willDisplayMenuFor: configuration, animator: animator)
    guard !isMenuOpen else { return }
    isMenuOpen = true
    MenuVisibilityTracker.shared.opened()
  }

  override func contextMenuInteraction(_ interaction: UIContextMenuInteraction, willEndFor configuration: UIContextMenuConfiguration, animator: (any UIContextMenuInteractionAnimating)?) {
    super.contextMenuInteraction(interaction, willEndFor: configuration, animator: animator)
    guard let animator else { return endMenu() }
    animator.addCompletion { [weak self] in self?.endMenu() }
  }
}

/**
 * The system's button: the frosted platter that turns white and lifts when focused, with the
 * system's motion. With `actions` it opens that menu when clicked, as "More" buttons do.
 */
final class TVButtonView: ExpoView {
  let onButtonPress = EventDispatcher()
  let onAction = EventDispatcher()
  fileprivate let button = TrackedMenuButton(type: .system)
  private var needsConfigureAfterMenu = false
  var title: String?
  var systemImage: String?
  var prominent = false
  var selected = false
  var tint: UIColor?
  var actions: [MenuAction] = []

  override var accessibilityLabel: String? {
    didSet { button.accessibilityLabel = accessibilityLabel ?? title }
  }

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    clipsToBounds = false
    button.preferredMenuElementOrder = .fixed
    button.onMenuDidClose = { [weak self] in
      guard let self, self.needsConfigureAfterMenu else { return }
      self.needsConfigureAfterMenu = false
      self.configure()
    }
    button.addAction(UIAction { [weak self] _ in self?.onButtonPress([:]) }, for: .primaryActionTriggered)
    addSubview(button)
    configure()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    button.frame = bounds
  }

  func configure() {
    // A ticking sleep timer updates the actions every second. Keep the presented menu intact.
    if button.isMenuOpen {
      needsConfigureAfterMenu = true
      return
    }
    var configuration = prominent || selected ? UIButton.Configuration.borderedProminent() : UIButton.Configuration.bordered()
    configuration.cornerStyle = .capsule
    configuration.title = title
    // One line, always: the view's width comes from React Native, which cannot measure the button.
    configuration.titleLineBreakMode = .byTruncatingTail
    if let systemImage {
      configuration.image = UIImage(systemName: systemImage)
      configuration.imagePadding = 12
    }
    if let tint { configuration.baseForegroundColor = tint }
    if title == nil { configuration.contentInsets = .zero }
    button.configuration = configuration
    // A toggle that is on: a lighter platter than a resting button's, with dark ink, as the
    // system's music app shows Autoplay on. Focused, it turns white like any other button.
    if selected {
      button.configurationUpdateHandler = { button in
        guard var configuration = button.configuration else { return }
        configuration.baseBackgroundColor = button.isFocused ? .white : UIColor(white: 1, alpha: 0.62)
        configuration.baseForegroundColor = UIColor(white: 0.07, alpha: 1)
        button.configuration = configuration
      }
    } else if prominent {
      button.configurationUpdateHandler = { button in
        guard var configuration = button.configuration else { return }
        let focused = button.isEnabled && button.isFocused
        configuration.baseBackgroundColor = focused ? .white : UIColor(white: 1, alpha: button.isEnabled ? 0.24 : 0.12)
        configuration.baseForegroundColor = focused ? UIColor(white: 0.07, alpha: 1) : UIColor(white: 1, alpha: button.isEnabled ? 1 : 0.4)
        button.configuration = configuration
      }
    } else if let tint {
      button.configurationUpdateHandler = { button in
        guard var configuration = button.configuration else { return }
        // Keep resting tinted icons legible against the white focused platter on tvOS.
        configuration.baseForegroundColor = button.isFocused ? UIColor(white: 0.07, alpha: 1) : tint
        button.configuration = configuration
      }
    } else {
      button.configurationUpdateHandler = nil
    }
    button.setNeedsUpdateConfiguration()
    button.accessibilityLabel = accessibilityLabel ?? title
    let elements = actions.compactMap { menuElement($0) { [weak self] id in self?.onAction(["id": id]) } }
    if elements.isEmpty {
      button.menu = nil
      button.showsMenuAsPrimaryAction = false
    } else {
      button.menu = UIMenu(children: elements)
      button.showsMenuAsPrimaryAction = true
    }
  }
}
