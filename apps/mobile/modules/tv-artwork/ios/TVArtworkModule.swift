import ExpoModulesCore
import SDWebImage
import UIKit

public class TVArtworkModule: Module {
  public func definition() -> ModuleDefinition {
    Name("SquirmyTVArtwork")

    View(TVArtworkView.self) {
      Prop("uri") { (view: TVArtworkView, uri: String?) in
        view.uri = uri
      }
      Prop("cornerRadius") { (view: TVArtworkView, radius: Double?) in
        view.cornerRadius = CGFloat(radius ?? 0)
      }
      Prop("circle") { (view: TVArtworkView, circle: Bool?) in
        view.circle = circle ?? false
      }
      Prop("placeholderColor") { (view: TVArtworkView, color: UIColor?) in
        view.placeholderColor = color ?? UIColor(white: 0.18, alpha: 1)
      }
      Prop("placeholderSymbol") { (view: TVArtworkView, symbol: String?) in
        view.placeholderSymbol = symbol
      }
      Prop("placeholderTint") { (view: TVArtworkView, tint: UIColor?) in
        view.placeholderTint = tint ?? .tertiaryLabel
      }
      Prop("focusEffect") { (view: TVArtworkView, enabled: Bool?) in
        view.liftsWithFocus = enabled ?? true
      }
    }
  }
}

/**
 * A cover drawn into its own rounded (or round) shape, so the tvOS focus effect, which acts on
 * the image's opaque pixels, keeps that shape while it lifts, tilts and shines. The effect
 * follows the nearest focusable ancestor: a React Native `Pressable` around this view.
 */
final class TVArtworkView: ExpoView {
  private static let clippedCache: NSCache<NSString, UIImage> = {
    let cache = NSCache<NSString, UIImage>()
    cache.countLimit = 80
    cache.totalCostLimit = 64 * 1024 * 1024
    return cache
  }()

  private let imageView = UIImageView()
  private var source: UIImage?
  private var loaded: String?
  private var fetchingUri: String?
  private var operation: SDWebImageCombinedOperation?
  private var renderedSize: CGSize = .zero
  private var renderedKey: NSString?
  private var needsRender = false
  /** Each render's number; a render that finishes after a newer one started is dropped. */
  private var generation = 0

  var uri: String? {
    didSet {
      guard uri != oldValue else { return }
      cancelLoad()
      source = nil
      loaded = nil
      renderedKey = nil
      generation += 1
      imageView.image = nil
      needsRender = true
      setNeedsLayout()
    }
  }
  var cornerRadius: CGFloat = 0 { didSet { if cornerRadius != oldValue { invalidateRender() } } }
  var circle = false { didSet { if circle != oldValue { invalidateRender() } } }
  var placeholderColor = UIColor(white: 0.18, alpha: 1) { didSet { if placeholderColor != oldValue { invalidateRender() } } }
  var placeholderSymbol: String? { didSet { if placeholderSymbol != oldValue { invalidateRender() } } }
  var placeholderTint = UIColor.tertiaryLabel { didSet { if placeholderTint != oldValue { invalidateRender() } } }
  var liftsWithFocus = true {
    didSet {
#if os(tvOS)
      imageView.adjustsImageWhenAncestorFocused = liftsWithFocus
#endif
    }
  }

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    clipsToBounds = false
    imageView.contentMode = .scaleToFill
#if os(tvOS)
    imageView.adjustsImageWhenAncestorFocused = true
    imageView.masksFocusEffectToContents = true
#endif
    addSubview(imageView)
  }

  deinit {
    operation?.cancel()
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil {
      cancelLoad()
      generation += 1
      source = nil
      loaded = nil
      renderedKey = nil
      imageView.image = nil
      needsRender = true
    } else if needsRender || imageView.image == nil {
      needsRender = true
      setNeedsLayout()
    }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    imageView.frame = bounds
    if bounds.size != renderedSize {
      renderedSize = bounds.size
      renderedKey = nil
      needsRender = true
    }
    guard needsRender, window != nil,
          bounds.width.isFinite, bounds.height.isFinite,
          bounds.width > 0, bounds.height > 0 else { return }
    needsRender = false
    updateArtwork()
  }

  private func invalidateRender() {
    renderedKey = nil
    needsRender = true
    setNeedsLayout()
  }

  private func cancelLoad() {
    operation?.cancel()
    operation = nil
    fetchingUri = nil
  }

  private func showPlaceholder(radius: CGFloat) {
    // tvOS lifts the image's pixels with focus. Bake the glyph into that same bitmap.
    let size = bounds.size
    let scale = effectiveScale()
    let fill = placeholderColor.resolvedColor(with: traitCollection)
    let tint = placeholderTint.resolvedColor(with: traitCollection)
    let id = "placeholder|\(placeholderSymbol ?? "")|\(fill.cgColor.components ?? [])|\(tint.cgColor.components ?? [])"
    let key = Self.cacheKey(uri: id, size: size, radius: radius, circle: circle, scale: scale)
    if let cached = Self.clippedCache.object(forKey: key) {
      imageView.image = cached
      return
    }
    let format = UIGraphicsImageRendererFormat.preferred()
    format.scale = scale
    format.opaque = false
    let rect = CGRect(origin: .zero, size: size)
    let image = UIGraphicsImageRenderer(size: size, format: format).image { context in
      let path = circle ? UIBezierPath(ovalIn: rect) : UIBezierPath(roundedRect: rect, cornerRadius: radius)
      path.addClip()
      fill.setFill()
      context.fill(rect)
      let config = UIImage.SymbolConfiguration(pointSize: min(size.width, size.height) * 0.32)
      if let placeholderSymbol, let symbol = UIImage(systemName: placeholderSymbol, withConfiguration: config) {
        let origin = CGPoint(x: (size.width - symbol.size.width) / 2, y: (size.height - symbol.size.height) / 2)
        symbol.withTintColor(tint, renderingMode: .alwaysOriginal).draw(at: origin)
      }
    }
    let cost = image.cgImage.map { $0.bytesPerRow * $0.height } ?? 0
    Self.clippedCache.setObject(image, forKey: key, cost: cost)
    imageView.image = image
  }

  private func showImage(_ image: UIImage, key: NSString, animated: Bool) {
    renderedKey = key
    if animated {
      UIView.transition(with: imageView, duration: 0.25, options: .transitionCrossDissolve) {
        self.imageView.image = image
      }
    } else {
      imageView.image = image
    }
  }

  private static func cacheKey(uri: String, size: CGSize, radius: CGFloat, circle: Bool, scale: CGFloat) -> NSString {
    let width = Int((size.width * scale).rounded())
    let height = Int((size.height * scale).rounded())
    let corner = Int((radius * scale).rounded())
    return "\(uri)|\(width)x\(height)|r\(corner)|\(circle ? 1 : 0)" as NSString
  }

  private func effectiveScale() -> CGFloat {
    let displayScale = window?.screen.scale ?? traitCollection.displayScale
    return displayScale > 0 ? displayScale : 1
  }

  private func updateArtwork() {
    let size = bounds.size
    guard window != nil, size.width.isFinite, size.height.isFinite, size.width > 0, size.height > 0 else { return }
    let radius = circle ? min(size.width, size.height) / 2 : cornerRadius
    guard let uri, let url = URL(string: uri) else {
      cancelLoad()
      source = nil
      loaded = nil
      renderedKey = nil
      generation += 1
      showPlaceholder(radius: radius)
      return
    }
    let scale = effectiveScale()
    let key = Self.cacheKey(uri: uri, size: size, radius: radius, circle: circle, scale: scale)
    if renderedKey == key, imageView.image != nil { return }
    if let cached = Self.clippedCache.object(forKey: key) {
      cancelLoad()
      source = nil
      loaded = uri
      generation += 1
      showImage(cached, key: key, animated: false)
      return
    }
    if loaded != uri {
      showPlaceholder(radius: radius)
    }
    if let source, loaded == uri {
      renderClipped(source, uri: uri, size: size, radius: radius, circle: circle, scale: scale, key: key, animated: false)
      return
    }
    guard operation == nil || fetchingUri != uri else { return }
    cancelLoad()
    fetchingUri = uri
    operation = SDWebImageManager.shared.loadImage(with: url, options: [.retryFailed], progress: nil) { [weak self] image, _, _, cacheType, finished, _ in
      guard let self, self.uri == uri, self.window != nil else { return }
      if finished {
        self.operation = nil
        self.fetchingUri = nil
      }
      guard let image else { return }
      self.source = image
      self.loaded = uri
      let currentSize = self.bounds.size
      guard currentSize.width.isFinite, currentSize.height.isFinite,
            currentSize.width > 0, currentSize.height > 0 else {
        self.needsRender = true
        self.setNeedsLayout()
        return
      }
      let currentRadius = self.circle ? min(currentSize.width, currentSize.height) / 2 : self.cornerRadius
      let currentScale = self.effectiveScale()
      let currentKey = Self.cacheKey(uri: uri, size: currentSize, radius: currentRadius, circle: self.circle, scale: currentScale)
      // A cover from memory appears at once; one from the network fades in over its color.
      self.renderClipped(image, uri: uri, size: currentSize, radius: currentRadius, circle: self.circle, scale: currentScale, key: currentKey, animated: cacheType != .memory)
    }
  }

  /**
   * Draws the cover into its shape off the main thread, as many covers load at once while a
   * shelf scrolls, caches the clipped bitmap, releases `source`, and shows it.
   */
  private func renderClipped(_ source: UIImage, uri: String, size: CGSize, radius: CGFloat, circle: Bool,
                             scale: CGFloat, key: NSString, animated: Bool) {
    generation += 1
    let current = generation
    let fillColor = placeholderColor.resolvedColor(with: traitCollection).cgColor
    DispatchQueue.global(qos: .userInitiated).async { [weak self] in
      let format = UIGraphicsImageRendererFormat.preferred()
      format.opaque = false
      format.scale = scale
      let rect = CGRect(origin: .zero, size: size)
      let image = UIGraphicsImageRenderer(size: size, format: format).image { ctx in
        let path = circle ? UIBezierPath(ovalIn: rect) : UIBezierPath(roundedRect: rect, cornerRadius: radius)
        path.addClip()
        ctx.cgContext.setFillColor(fillColor)
        ctx.cgContext.fill(rect)
        if source.size.width.isFinite, source.size.height.isFinite, source.size.width > 0, source.size.height > 0 {
          // Aspect fill, centred.
          let fill = max(size.width / source.size.width, size.height / source.size.height)
          let drawn = CGSize(width: source.size.width * fill, height: source.size.height * fill)
          source.draw(in: CGRect(x: (size.width - drawn.width) / 2, y: (size.height - drawn.height) / 2, width: drawn.width, height: drawn.height))
        }
      }
      let cost = image.cgImage.map { $0.bytesPerRow * $0.height } ?? Int(size.width * scale * size.height * scale * 4)
      Self.clippedCache.setObject(image, forKey: key, cost: cost)
      DispatchQueue.main.async {
        guard let self, self.generation == current, self.window != nil, self.uri == uri else { return }
        self.source = nil
        self.showImage(image, key: key, animated: animated)
      }
    }
  }
}
