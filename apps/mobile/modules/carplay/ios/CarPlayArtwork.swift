import ImageIO
import UIKit

// Limit work before dispatch. Blocking a concurrent queue inside every decode grows its thread pool.
private let carPlayDecodeQueue: OperationQueue = {
  let queue = OperationQueue()
  queue.name = "squirmy.carplay.artwork.decode"
  queue.qualityOfService = .userInitiated
  queue.maxConcurrentOperationCount = 4
  return queue
}()

@MainActor
final class CarPlayArtwork {
  private static var placeholders: [String: UIImageAsset] = [:]
  private static let diskCache: URLCache = {
    let base = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first
    let dir = base?.appendingPathComponent("SquirmyCarPlayArtwork", isDirectory: true)
    return URLCache(memoryCapacity: 16 * 1024 * 1024, diskCapacity: 64 * 1024 * 1024, directory: dir)
  }()

  @MainActor
  private final class Request {
    let url: URL
    let pixels: Int
    let scale: CGFloat
    let key: String
    var receivers: [(UIImage?) -> Void] = []
    var download: URLSessionDataTask?
    var decode: BlockOperation?

    init(url: URL, pixels: Int, scale: CGFloat, key: String) {
      self.url = url
      self.pixels = pixels
      self.scale = scale
      self.key = key
    }

    deinit {
      download?.cancel()
      decode?.cancel()
    }
  }

  private let cache = NSCache<NSString, UIImage>()
  private let session: URLSession
  private let ephemeralSession: URLSession
  private var pending: [String: Request] = [:]

  init() {
    cache.totalCostLimit = 24 * 1024 * 1024
    let config = URLSessionConfiguration.default
    config.urlCache = Self.diskCache
    config.requestCachePolicy = .returnCacheDataElseLoad
    config.httpShouldSetCookies = false
    config.urlCredentialStorage = nil
    config.timeoutIntervalForRequest = 15
    config.timeoutIntervalForResource = 25
    config.httpMaximumConnectionsPerHost = 8
    session = URLSession(configuration: config)

    let ephemeral = URLSessionConfiguration.ephemeral
    ephemeral.timeoutIntervalForRequest = 15
    ephemeral.timeoutIntervalForResource = 25
    ephemeral.httpMaximumConnectionsPerHost = 8
    ephemeralSession = URLSession(configuration: ephemeral)
  }

  deinit {
    session.invalidateAndCancel()
    ephemeralSession.invalidateAndCancel()
  }

  /// Only public covers belong on disk. Jellyfin and Emby version and resize them with query parameters.
  static func allowsDiskCache(_ url: URL) -> Bool {
    guard url.user == nil, url.password == nil, url.fragment == nil else { return false }
    guard url.query != nil else { return true }
    guard url.path.hasSuffix("/Images/Primary"),
          let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems,
          items.contains(where: { $0.name == "tag" }) else { return false }
    return items.allSatisfy { ["tag", "maxWidth", "maxHeight", "format"].contains($0.name) }
  }

  private static func cacheKey(url: URL, pixels: Int, scale: CGFloat) -> String {
    "\(pixels):\(scale):\(url.absoluteString)"
  }

  /** Returns an already-decoded cover synchronously so rows and tiles skip placeholder flashes. */
  func cached(_ url: URL, pixels: Int, scale: CGFloat) -> UIImage? {
    cache.object(forKey: Self.cacheKey(url: url, pixels: pixels, scale: scale) as NSString)
  }

  func resetInFlight() {
    pending.removeAll()
    cache.removeAllObjects()
  }

  func load(_ url: URL, pixels: Int, scale: CGFloat, receive: @escaping (UIImage?) -> Void) {
    guard url.isFileURL || ["https", "http"].contains(url.scheme?.lowercased()) else { receive(nil); return }
    let key = Self.cacheKey(url: url, pixels: pixels, scale: scale)
    if let cached = cache.object(forKey: key as NSString) {
      receive(cached)
      return
    }
    if let request = pending[key] {
      request.receivers.append(receive)
      return
    }
    let request = Request(url: url, pixels: pixels, scale: scale, key: key)
    request.receivers.append(receive)
    pending[key] = request

    start(request, retry: true)
  }

  private func start(_ request: Request, retry: Bool) {
    let url = request.url
    if url.isFileURL { decode(request, data: nil, retry: retry); return }
    let activeSession = Self.allowsDiskCache(url) ? session : ephemeralSession
    let task = activeSession.dataTask(with: url) { [weak self, weak request] data, response, error in
      DispatchQueue.main.async {
        guard let self, let request, self.pending[request.key] === request else { return }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status), let data, data.count <= 10 * 1024 * 1024 else {
          self.finish(request, thumbnail: nil, retry: retry && (error != nil || status >= 500 || status == 408))
          return
        }
        self.decode(request, data: data, retry: retry)
      }
    }
    request.download = task
    task.resume()
  }

  // Each operation owns only a weak request. Clearing pending cancels even queued local file
  // decodes, and a late result cannot consume a new request for the same URL after reset.
  private func decode(_ request: Request, data: Data?, retry: Bool) {
    let operation = BlockOperation { [weak self, weak request, url = request.url, pixels = request.pixels] in
      let source: CGImageSource?
      if let data {
        source = CGImageSourceCreateWithData(data as CFData, nil)
      } else {
        source = CGImageSourceCreateWithURL(url as CFURL, nil)
      }
      guard request != nil else { return }
      let thumbnail = Self.thumbnail(source, pixels: pixels)
      DispatchQueue.main.async {
        guard let request else { return }
        self?.finish(request, thumbnail: thumbnail, retry: retry)
      }
    }
    request.decode = operation
    carPlayDecodeQueue.addOperation(operation)
  }

  private func finish(_ request: Request, thumbnail: CGImage?, retry: Bool) {
    guard pending[request.key] === request else { return }
    if thumbnail == nil && retry {
      DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self, weak request] in
        guard let self, let request, self.pending[request.key] === request else { return }
        self.start(request, retry: false)
      }
      return
    }
    pending.removeValue(forKey: request.key)
    let image = thumbnail.map { UIImage(cgImage: $0, scale: request.scale, orientation: .up) }
    if let image, let thumbnail {
      cache.setObject(image, forKey: request.key as NSString, cost: thumbnail.bytesPerRow * thumbnail.height)
    }
    request.receivers.forEach { $0(image) }
  }

  nonisolated private static func thumbnail(_ source: CGImageSource?, pixels: Int) -> CGImage? {
    guard let source else { return nil }
    return CGImageSourceCreateThumbnailAtIndex(source, 0, [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: pixels,
      kCGImageSourceShouldCacheImmediately: true,
    ] as CFDictionary)
  }

  static func buttonImage(_ name: String, label: String) -> UIImage? {
    // UIImage(systemName:) may return a process-wide singleton.
    guard let symbol = UIImage(systemName: name) else { return nil }
    let image = symbol.withRenderingMode(.alwaysOriginal).withRenderingMode(.alwaysTemplate)
    image.accessibilityLabel = label
    return image
  }

  /** CarPlay resolves both appearances from the asset, including for rows already on screen. */
  static func placeholder(size: CGFloat, scale: CGFloat, dark: Bool, symbol name: String = "music.note") -> UIImage {
    let key = "\(size):\(scale):\(name)"
    let traits = UITraitCollection { $0.displayScale = scale; $0.userInterfaceStyle = dark ? .dark : .light }
    if let cached = placeholders[key] { return cached.image(with: traits) }
    let asset = UIImageAsset()
    for style in [UIUserInterfaceStyle.light, .dark] {
      let variant = UITraitCollection { $0.displayScale = scale; $0.userInterfaceStyle = style }
      let image = drawPlaceholder(size: size, scale: scale, dark: style == .dark, symbol: name)
      asset.register(image, with: variant)
    }
    if placeholders.count >= 64 { placeholders.removeAll(keepingCapacity: true) }
    placeholders[key] = asset
    return asset.image(with: traits)
  }

  private static func drawPlaceholder(size: CGFloat, scale: CGFloat, dark: Bool, symbol name: String) -> UIImage {
    let size = CGSize(width: size, height: size)
    let format = UIGraphicsImageRendererFormat()
    format.scale = scale
    format.opaque = true
    return UIGraphicsImageRenderer(size: size, format: format).image { context in
      let rect = CGRect(origin: .zero, size: size)
      let fill = dark ? UIColor(red: 0.16, green: 0.13, blue: 0.23, alpha: 1)
        : UIColor(red: 0.94, green: 0.92, blue: 0.97, alpha: 1)
      let ink = dark ? UIColor(red: 0.80, green: 0.76, blue: 1, alpha: 1)
        : UIColor(red: 0.36, green: 0.26, blue: 0.62, alpha: 1)
      fill.setFill()
      context.fill(rect)
      let symbol = UIImage(systemName: name, withConfiguration: UIImage.SymbolConfiguration(pointSize: size.width * 0.36))
      if let symbol = symbol?.withTintColor(ink, renderingMode: .alwaysOriginal) {
        let origin = CGPoint(x: (size.width - symbol.size.width) / 2, y: (size.height - symbol.size.height) / 2)
        symbol.draw(at: origin)
      }
    }
  }
}
