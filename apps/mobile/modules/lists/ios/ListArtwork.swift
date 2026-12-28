#if os(iOS)
import UIKit

/** Decoded ThumbHash placeholders shared by the phone and the guest remote.
 * Each host supplies the cache key, memory lookup and cancellable load for its own covers.
 */
enum ListArtwork {
  private static let placeholders: NSCache<NSString, UIImage> = {
    let cache = NSCache<NSString, UIImage>()
    cache.countLimit = 400
    return cache
  }()

  private static let placeholderQueue = DispatchQueue(label: "squirmy.lists.thumbhash", qos: .utility)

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
}

extension ThumbHash {
  static func image(fromBase64 hash: String) -> UIImage? {
    guard let decoded = rgba(fromBase64: hash),
          let colorSpace = CGColorSpace(name: CGColorSpace.sRGB) else { return nil }
    var pixels = decoded.rgba
    for i in stride(from: 0, to: pixels.count, by: 4) {
      let alpha = Int(pixels[i + 3])
      if alpha == 255 { continue }
      for channel in i..<(i + 3) {
        pixels[channel] = UInt8((Int(pixels[channel]) * alpha + 127) / 255)
      }
    }
    let bitmapInfo = CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue)
      .union(.byteOrder32Big)
    guard let provider = CGDataProvider(data: Data(pixels) as CFData),
          let image = CGImage(
            width: decoded.width, height: decoded.height,
            bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: decoded.width * 4,
            space: colorSpace, bitmapInfo: bitmapInfo, provider: provider,
            decode: nil, shouldInterpolate: true, intent: .defaultIntent
          ) else { return nil }
    return UIImage(cgImage: image, scale: 1, orientation: .up)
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
  private var operation: ListArtworkOperation?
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

  deinit {
    operation?.cancel()
  }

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
    if let image = ListArtwork.memoryImage(next) {
      imageView.image = image
      return
    }
    let token = loadToken
    let cached = next.thumbhash.flatMap(ListArtwork.cachedPlaceholder)
    imageView.image = cached
    if cached == nil, let hash = next.thumbhash {
      ListArtwork.decodePlaceholder(hash) { [weak self] image in
        guard let self, self.loadToken == token, let image else { return }
        self.imageView.image = image
      }
    }
    operation = ListArtwork.load(next) { [weak self] image, fromMemory in
      guard let self, self.loadToken == token else { return }
      self.loadToken &+= 1
      self.operation = nil
      guard let image else {
        self.showIcon()
        return
      }
      // As `Cover` does (expo-image's `transition={120}`), except for a cover already in memory.
      if fromMemory || self.window == nil || UIAccessibility.isReduceMotionEnabled {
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
