import ObjectiveC
import UIKit

/**
 * A tab's navigation stack on the pages' own margin. The app's pages lay their content out on a
 * 22-point gutter (`gutter` in `src/library/gridLayout.ts`), where Home's, the Library's and
 * Search's titles are; UIKit's margins put anything the system draws in the stack (a navigation
 * bar's title, the search tab's field) at 16 on a phone, so it would stand on another leading edge
 * than the page's. A tab's stack takes the gutter on both sides.
 */
extension UINavigationController {
  private static var clearing = false
  private static var clearedKey: UInt8 = 0
  /** The pages' gutter (`src/library/gridLayout.ts`). */
  static let pageGutter: CGFloat = 22

  static func matchPageGutter() {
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
    // Only a tab's own stack in the main app window: sheets and excluded overlay windows keep the system's margins.
    guard !squirmy_inExcludedScrollEdgesWindow, tabController(of: self) != nil else { return }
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
