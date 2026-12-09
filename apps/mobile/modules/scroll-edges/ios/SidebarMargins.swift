import ObjectiveC
import UIKit

/**
 * A tab's navigation bar (Search's large title and field) on the pages' own margin. The app's
 * pages lay their content out on a 22-point gutter (`gutter` in `src/library/gridLayout.ts`),
 * where Home's and the Library's titles are; UIKit's margins put the bar's title and field at 16
 * on a phone, so switching tabs moved the title and Search had two leading edges. A tab's stack
 * takes the gutter on both sides.
 *
 * It also keeps the bar off a docked iPad sidebar's edge: UIKit gives the views beside a docked
 * sidebar no leading minimum margin, counting on the sidebar's own width in their safe area. The
 * app lays a tab's stack out where the sidebar ends (`SidebarClearance` in `BrowseRoutes.tsx`), so
 * that safe area is gone, and the title sat flush against the sidebar.
 */
extension UINavigationController {
  private static var clearing = false
  private static var clearedKey: UInt8 = 0
  /** The pages' gutter (`src/library/gridLayout.ts`). */
  static let pageGutter: CGFloat = 22

  static func clearSidebarEdges() {
    guard !clearing else { return }
    clearing = true
    let original = #selector(UIViewController.viewWillLayoutSubviews)
    let replacement = #selector(UINavigationController.squirmy_viewWillLayoutSubviews)
    guard let originalMethod = class_getInstanceMethod(UINavigationController.self, original),
          let replacementMethod = class_getInstanceMethod(UINavigationController.self, replacement) else { return }
    // Add the method to UINavigationController first when it only inherits UIViewController's.
    if class_addMethod(UINavigationController.self, original, method_getImplementation(replacementMethod), method_getTypeEncoding(replacementMethod)) {
      class_replaceMethod(UINavigationController.self, replacement, method_getImplementation(originalMethod), method_getTypeEncoding(originalMethod))
    } else {
      method_exchangeImplementations(originalMethod, replacementMethod)
    }
  }

  @objc func squirmy_viewWillLayoutSubviews() {
    squirmy_viewWillLayoutSubviews()
    // Only a tab's own stack: sheets keep the system's margins.
    guard tabController(of: self) != nil else { return }
    let margin = max(Self.pageGutter, systemMinimumLayoutMargins.trailing)
    // The margin this set, if any.
    let cleared = objc_getAssociatedObject(self, &Self.clearedKey) as? CGFloat
    guard cleared != margin else { return }
    objc_setAssociatedObject(self, &Self.clearedKey, margin, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
    var margins = view.directionalLayoutMargins
    margins.leading = margin
    margins.trailing = margin
    viewRespectsSystemMinimumLayoutMargins = false
    view.directionalLayoutMargins = margins
  }
}
