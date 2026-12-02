#if os(iOS)
import ExpoRouter
import UIKit

/**
 * Lets a list's tiles be the source of expo-router's zoom transition (`Link.AppleZoom`), which
 * otherwise only knows React views. JavaScript pushes the page with a zoom identifier that names
 * the list, the row and the tile (`browseZoomId` in `src/native/browseList.ts`); when the
 * transition asks for its source, as the page opens and again as it closes, this finds that
 * tile's cover on screen now, wherever the list has since scrolled it, or nothing once it is gone.
 */
enum ListZoom {
  static let prefix = "squirmy-list"

  static func install() {
    LinkZoomExternalSources.lookup = { identifier in view(for: identifier) }
  }

  static func view(for identifier: String) -> UIView? {
    let parts = identifier.split(separator: "|", maxSplits: 3, omittingEmptySubsequences: false).map(String.init)
    guard parts.count == 4, parts[0] == prefix else { return nil }
    return ListRegistry.shared.existing(parts[1])?.view?.zoomView(parts[3], in: parts[2])
  }
}
#endif
