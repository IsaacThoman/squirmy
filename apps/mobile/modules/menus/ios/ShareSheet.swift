#if os(iOS)
import LinkPresentation
import UIKit

/**
 * The system share sheet for a link, its header showing what is shared: the item's name (and
 * who, after a dot) and its artwork, as `LPLinkMetadata`, rather than whatever the link's page
 * says of itself (the app's name and icon). The artwork loads while the sheet opens.
 */
final class ShareLinkItem: NSObject, UIActivityItemSource {
  private let url: URL
  private let metadata: LPLinkMetadata

  init(url: URL, title: String, image: URL?) {
    self.url = url
    let metadata = LPLinkMetadata()
    metadata.originalURL = url
    metadata.url = url
    metadata.title = title
    if let image {
      let provider = NSItemProvider()
      provider.registerObject(ofClass: UIImage.self, visibility: .all) { completion in
        let task = URLSession.shared.dataTask(with: image) { data, _, error in
          completion(data.flatMap(UIImage.init(data:)), error)
        }
        task.resume()
        return nil
      }
      metadata.imageProvider = provider
    }
    self.metadata = metadata
  }

  func activityViewControllerPlaceholderItem(_ activityViewController: UIActivityViewController) -> Any { url }

  func activityViewController(_ activityViewController: UIActivityViewController, itemForActivityType activityType: UIActivity.ActivityType?) -> Any? { url }

  func activityViewControllerLinkMetadata(_ activityViewController: UIActivityViewController) -> LPLinkMetadata? { metadata }

  /** The top of what is presented, which the sheet goes over: Now Playing or a sheet when one is up. */
  static func presenter() -> UIViewController? {
    let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
    let windows = (scenes.first { $0.activationState == .foregroundActive } ?? scenes.first)?.windows ?? []
    var top = (windows.first { $0.isKeyWindow } ?? windows.first)?.rootViewController
    while let presented = top?.presentedViewController, !presented.isBeingDismissed { top = presented }
    return top
  }

  /**
   * Shows the share sheet for `url`; `done` once it closes, with whether something was shared.
   * While something is still going away (a menu, an alert, the sheet a moment ago) UIKit would drop
   * the sheet without a word, so it waits for that to finish, a few times at most, and otherwise
   * says nothing was shared: `done` is always called.
   */
  static func share(url: URL, title: String, image: URL?, attempts: Int = 3, done: @escaping (Bool) -> Void) {
    guard let presenter = presenter() else {
      done(false)
      return
    }
    if let leaving = presenter.presentedViewController {
      guard attempts > 0, leaving.isBeingDismissed else {
        done(false)
        return
      }
      let retry = { share(url: url, title: title, image: image, attempts: attempts - 1, done: done) }
      if let coordinator = leaving.transitionCoordinator {
        coordinator.animate(alongsideTransition: nil) { _ in DispatchQueue.main.async(execute: retry) }
      } else {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.35, execute: retry)
      }
      return
    }
    let sheet = UIActivityViewController(activityItems: [ShareLinkItem(url: url, title: title, image: image)], applicationActivities: nil)
    sheet.completionWithItemsHandler = { _, completed, _, _ in done(completed) }
    // iPad: a popover from the middle of what it covers, as no button is known here.
    if let popover = sheet.popoverPresentationController {
      popover.sourceView = presenter.view
      popover.sourceRect = CGRect(x: presenter.view.bounds.midX, y: presenter.view.bounds.midY, width: 0, height: 0)
      popover.permittedArrowDirections = []
    }
    presenter.present(sheet, animated: true)
  }
}
#endif
