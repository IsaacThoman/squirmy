#if os(iOS)
import SDWebImage
import UIKit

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
enum Artwork {
  static let manager = SDWebImageManager.shared

  private static let placeholders: NSCache<NSString, UIImage> = {
    let cache = NSCache<NSString, UIImage>()
    cache.countLimit = 400
    return cache
  }()

  private static let placeholderQueue = DispatchQueue(label: "squirmy.lists.thumbhash", qos: .utility)

  static func key(_ cover: CoverSpec) -> String {
    cover.key ?? cover.uri
  }

  /** A cover already decoded in memory, by this list or by expo-image. */
  static func memoryImage(_ cover: CoverSpec) -> UIImage? {
    return SDImageCache.shared.imageFromMemoryCache(forKey: key(cover))
  }

  /** A ThumbHash already decoded and cached in memory. */
  static func cachedPlaceholder(_ hash: String) -> UIImage? {
    placeholders.object(forKey: hash as NSString)
  }

  /** Decodes an uncached ThumbHash off the main thread; `done` runs on the main thread. */
  static func decodePlaceholder(_ hash: String, done: @escaping (UIImage?) -> Void) {
    placeholderQueue.async {
      let key = hash as NSString
      let image = placeholders.object(forKey: key) ?? ThumbHash.image(fromBase64: hash).map {
        placeholders.setObject($0, forKey: key)
        return $0
      }
      DispatchQueue.main.async { done(image) }
    }
  }

  /** The ThumbHash shown until the cover loads, decoded once per hash (a 32 px image). */
  static func placeholder(_ hash: String) -> UIImage? {
    if let image = cachedPlaceholder(hash) { return image }
    guard let image = ThumbHash.image(fromBase64: hash) else { return nil }
    placeholders.setObject(image, forKey: hash as NSString)
    return image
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

/**
 * A cover: the image when it has loaded, its ThumbHash until then, and the music note on the
 * surface colour when there is none or it cannot be had (as `Cover` in `src/ui.tsx`).
 */
final class ArtworkView: UIView {
  private let imageView = UIImageView()
  private let iconView = UIImageView()
  private var cover: CoverSpec?
  private var operation: SDWebImageCombinedOperation?
  private var loadToken: UInt64 = 0
  private var iconPoints: CGFloat
  private var iconColor: UIColor?

  /** The cover is drawn, or left out for something else to draw in its place (the player's own, flying in). */
  var imageHidden = false {
    didSet { imageView.isHidden = imageHidden; iconView.alpha = imageHidden ? 0 : 1 }
  }

  /** `continuous`: the corners' curve; React Native's (and expo-image's) `borderRadius` is circular. */
  init(radius: CGFloat, iconPoints: CGFloat, continuous: Bool = true) {
    self.iconPoints = iconPoints
    super.init(frame: .zero)
    clipsToBounds = true
    layer.cornerRadius = radius
    layer.cornerCurve = continuous ? .continuous : .circular
    imageView.contentMode = .scaleAspectFill
    imageView.clipsToBounds = true
    // Drawn smaller than it was decoded (an original from expo-image's cache): mipmaps keep it sharp.
    imageView.layer.minificationFilter = .trilinear
    iconView.contentMode = .center
    iconView.isHidden = true
    addSubview(imageView)
    addSubview(iconView)
    isAccessibilityElement = false
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

  override func layoutSubviews() {
    super.layoutSubviews()
    imageView.frame = bounds
    iconView.frame = bounds
  }

  func apply(colors: ListColors) {
    // A theme's colours are made once, so the same objects mean nothing changed.
    guard colors.quiet !== iconColor else { return }
    iconColor = colors.quiet
    backgroundColor = colors.surface
    iconView.image = UIImage(systemName: "music.note", withConfiguration: UIImage.SymbolConfiguration(pointSize: iconPoints))?
      .withTintColor(colors.quiet, renderingMode: .alwaysOriginal)
  }

  func setCover(_ next: CoverSpec?) {
    guard next != cover || (next == nil && iconView.isHidden) else { return }
    operation?.cancel()
    operation = nil
    loadToken &+= 1
    cover = next
    guard let next else {
      showIcon()
      return
    }
    iconView.isHidden = true
    if let image = Artwork.memoryImage(next) {
      imageView.image = image
      return
    }
    let token = loadToken
    let cached = next.thumbhash.flatMap(Artwork.cachedPlaceholder)
    imageView.image = cached
    if cached == nil, let hash = next.thumbhash {
      Artwork.decodePlaceholder(hash) { [weak self] image in
        guard let self, self.loadToken == token, let image else { return }
        self.imageView.image = image
      }
    }
    operation = Artwork.load(next) { [weak self] image, fromMemory in
      guard let self, self.loadToken == token else { return }
      self.loadToken &+= 1
      self.operation = nil
      guard let image else {
        self.showIcon()
        return
      }
      // As `Cover` does (expo-image's `transition={120}`), except for a cover already in memory.
      if fromMemory || self.window == nil {
        self.imageView.image = image
      } else {
        UIView.transition(with: self.imageView, duration: 0.12, options: [.transitionCrossDissolve, .allowUserInteraction]) {
          self.imageView.image = image
        }
      }
    }
  }

  private func showIcon() {
    imageView.image = nil
    iconView.isHidden = false
  }
}
#endif
