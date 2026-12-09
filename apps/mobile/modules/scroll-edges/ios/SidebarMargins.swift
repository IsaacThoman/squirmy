import ObjectiveC
import UIKit

/**
 * Keeps a tab's navigation bar (Search's large title and field) off a docked iPad sidebar's edge.
 * UIKit gives the views beside a docked sidebar no leading minimum margin, counting on the
 * sidebar's own width in their safe area. The app lays a tab's stack out where the sidebar ends
 * (`SidebarClearance` in `BrowseRoutes.tsx`), so that safe area is gone, and the title sat flush
 * against the sidebar. The stack takes its trailing minimum on the leading side too while UIKit
 * leaves it short, and the system's margins again once the sidebar goes.
 */
extension UINavigationController {
  private static var clearing = false
  private static var clearedKey: UInt8 = 0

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
    let minimum = systemMinimumLayoutMargins
    let short = minimum.leading < minimum.trailing && tabController(of: self) != nil
    // The leading margin this set, if any.
    let cleared = objc_getAssociatedObject(self, &Self.clearedKey) as? CGFloat
    if short {
      guard cleared != minimum.trailing else { return }
      objc_setAssociatedObject(self, &Self.clearedKey, minimum.trailing, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
      viewRespectsSystemMinimumLayoutMargins = false
      view.directionalLayoutMargins = NSDirectionalEdgeInsets(top: 0, leading: minimum.trailing, bottom: 0, trailing: minimum.trailing)
    } else if cleared != nil {
      objc_setAssociatedObject(self, &Self.clearedKey, nil, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
      viewRespectsSystemMinimumLayoutMargins = true
      view.directionalLayoutMargins = .zero
    }
  }
}
