#if os(iOS)
import SDWebImage
import UIKit

typealias ListArtworkOperation = SDWebImageCombinedOperation

struct CoverSpec: Decodable, Equatable {
  /** Resolved by JavaScript: the server's rendition, or a cover kept with a download. */
  let uri: String
  /** expo-image's cache key for the same source, so both share `SDImageCache.shared`. */
  let key: String?
  let thumbhash: String?
}

/**
 * Covers for list rows, through SDWebImage and the same cache expo-image uses
 * (`SDImageCache.shared`, under expo-image's cache key for the source), so a cover drawn
 * anywhere in the app is already there for the list, decoded, and the other way round.
 *
 * Covers are decoded off the main thread by SDWebImage, at the rendition JavaScript picks for
 * the row's size (as `Cover` does), and drawn as they are. Not at a thumbnail size of their own:
 * SDWebImage writes an image decoded from disk back to memory under the original's key, so a
 * thumbnail would stand in for the original wherever expo-image draws that source.
 */
extension ListArtwork {
  private static let manager = SDWebImageManager.shared

  static func key(_ cover: CoverSpec) -> String {
    cover.key ?? cover.uri
  }

  /** A cover already decoded in memory, by this list or by expo-image. */
  static func memoryImage(_ cover: CoverSpec) -> UIImage? {
    return SDImageCache.shared.imageFromMemoryCache(forKey: key(cover))
  }

  /**
   * expo-image's animated image class, which its loads decode into (`createSDWebImageContext`):
   * a cover this list decodes first lands in the shared memory cache as the same kind of image
   * expo-image would have put there. SDWebImage's own when expo-image's can't be found.
   */
  private static let animatedImageClass: AnyClass = NSClassFromString("ExpoImage.AnimatedImage") ?? SDAnimatedImage.self

  /** The context expo-image loads a remote source with: its cache key, scale 1, its image class. */
  private static func context(_ cover: CoverSpec) -> [SDWebImageContextOption: Any] {
    var context: [SDWebImageContextOption: Any] = [.imageScaleFactor: 1.0, .animatedImageClass: animatedImageClass]
    if let key = cover.key { context[.cacheKeyFilter] = SDWebImageCacheKeyFilter { _ in key } }
    return context
  }

  /** Loads the cover; `done` runs on the main thread with the image (nil when it failed) and whether it came from memory. */
  @discardableResult
  static func load(_ cover: CoverSpec, done: @escaping (UIImage?, Bool) -> Void) -> SDWebImageCombinedOperation? {
    guard let url = URL(string: cover.uri) else {
      done(nil, true)
      return nil
    }
    return manager.loadImage(with: url, options: [.retryFailed], context: context(cover), progress: nil) { image, _, error, cacheType, finished, _ in
      if let error = error as NSError?, error.code == SDWebImageError.cancelled.rawValue { return }
      guard finished else { return }
      done(image, cacheType == .memory)
    }
  }
}
#endif
