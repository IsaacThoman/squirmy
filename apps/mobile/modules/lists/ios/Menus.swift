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
   * A menu that asks for its entries as it opens: `request` sends the request number to
   * JavaScript, which answers with `provideMenu`; `select` gets the id of the entry chosen.
   */
  static func deferred(request: @escaping (Int) -> Void, select: @escaping (String) -> Void) -> UIMenu {
    let element = UIDeferredMenuElement.uncached { completion in
      let number = nextRequest
      nextRequest += 1
      pending[number] = (completion, select)
      request(number)
      // A menu JavaScript never answers (it was busy, or the row went away) closes empty rather than spin.
      DispatchQueue.main.asyncAfter(deadline: .now() + 3) {
        pending.removeValue(forKey: number)?.completion([])
      }
    }
    return UIMenu(children: [element])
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
                          options: entry.inline == true ? .displayInline : [], children: elements(children, select: select))
        if #available(iOS 15.0, *), let subtitle = entry.subtitle { menu.subtitle = subtitle }
        if let label = entry.label { menu.accessibilityLabel = label }
        return menu
      }
      let action = UIAction(title: entry.title, image: image,
                            attributes: entry.destructive == true ? .destructive : []) { _ in select(entry.id) }
      if #available(iOS 15.0, *), let subtitle = entry.subtitle { action.subtitle = subtitle }
      if let label = entry.label { action.accessibilityLabel = label }
      return action
    }
  }
}
#endif
