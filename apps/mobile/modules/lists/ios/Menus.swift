#if os(iOS)
import UIKit

/**
 * Menus whose entries JavaScript gives only when one opens (`UIDeferredMenuElement`): a row
 * carries no menu items at all until its ⋯ is pressed, and what it offers then is worked out
 * from the song's state at that moment (saved or not, downloaded or not).
 */
enum ListMenus {
  /** Menus waiting on JavaScript's entries, by request number. Main thread only. */
  private static var pending: [Int: (completion: ([UIMenuElement]) -> Void, select: (String) -> Void)] = [:]
  private static var nextRequest = 1

  /**
   * A menu that asks for its entries as it opens. `item` names the row the menu is for, read
   * once as it opens: a recycled cell may show another row by the time an entry is picked, and
   * the entry still acts on the row the menu was opened on. `request` sends that row and the
   * request number to JavaScript, which answers with `provideMenu`; `select` gets the row and the
   * id of the entry chosen.
   */
  static func deferred(item: @escaping () -> String, request: @escaping (String, Int) -> Void,
                       select: @escaping (String, String) -> Void) -> UIMenu {
    let element = UIDeferredMenuElement.uncached { completion in
      let number = nextRequest
      nextRequest += 1
      let id = item()
      pending[number] = (completion, { entry in select(id, entry) })
      request(id, number)
      // A menu JavaScript never answers (it was busy, or the row went away) closes empty rather than spin.
      DispatchQueue.main.asyncAfter(deadline: .now() + 3) {
        pending.removeValue(forKey: number)?.completion([])
      }
    }
    return UIMenu(children: [element])
  }

  /**
   * `configuration` keeping its entries in the order given (`docs/ios-design.md`, Menus): left to
   * itself UIKit turns a menu upside down when it opens upwards, so Block would come first.
   */
  static func fixed(_ configuration: UIContextMenuConfiguration) -> UIContextMenuConfiguration {
    if #available(iOS 16.0, *) { configuration.preferredMenuElementOrder = .fixed }
    return configuration
  }

  /** JavaScript's answer to a request: the entries, or nothing to show. */
  static func resolve(_ number: Int, entries: [MenuEntry]) {
    guard let request = pending.removeValue(forKey: number) else { return }
    request.completion(elements(entries, select: request.select))
  }

  /** The entries as UIKit menu elements, as `MenuEntries` in `modules/menus` draws them in SwiftUI. */
  static func elements(_ entries: [MenuEntry], select: @escaping (String) -> Void) -> [UIMenuElement] {
    entries.map { entry in
      let image = entry.icon.flatMap { UIImage(systemName: $0) }
      if let children = entry.children {
        let menu = UIMenu(title: entry.inline == true ? "" : entry.title, image: image,
                          options: entry.inline == true ? .displayInline : entry.destructive == true ? .destructive : [],
                          children: elements(children, select: select))
        if #available(iOS 15.0, *), let subtitle = entry.subtitle { menu.subtitle = subtitle }
        if let label = entry.label { menu.accessibilityLabel = label }
        // A row of symbols, except at the accessibility text sizes: there every entry is a row with
        // its name, as symbols alone say nothing and the menu scrolls anyway.
        if #available(iOS 16.0, *), entry.row == true, !UIApplication.shared.preferredContentSizeCategory.isAccessibilityCategory {
          menu.preferredElementSize = entry.compact == true ? .small : .medium
        }
        return menu
      }
      let action = UIAction(title: entry.title, image: image,
                            attributes: entry.destructive == true ? .destructive : []) { _ in select(entry.id) }
      if #available(iOS 15.0, *), let subtitle = entry.subtitle { action.subtitle = subtitle }
      if let label = entry.label { action.accessibilityLabel = label }
      if entry.checked == true { action.state = .on }
      return action
    }
  }
}
#endif
