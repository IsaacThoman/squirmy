import ImageIO
import UIKit

private let carPlayDecodeQueue = DispatchQueue(
  label: "squirmy.carplay.artwork.decode", qos: .userInitiated, attributes: .concurrent
)
private let carPlayDecodeLimit = DispatchSemaphore(value: 4)

@MainActor
final class CarPlayArtwork {
  private static var placeholders: [String: UIImage] = [:]
  private static let diskCache: URLCache = {
    let base = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first
    let dir = base?.appendingPathComponent("SquirmyCarPlayArtwork", isDirectory: true)
    return URLCache(memoryCapacity: 16 * 1024 * 1024, diskCapacity: 64 * 1024 * 1024, directory: dir)
  }()

  private let cache = NSCache<NSString, UIImage>()
  private let session: URLSession
  /// External server artwork URLs may carry auth tokens in their query string; keep them out of disk cache.
  private let ephemeralSession: URLSession
  private var pending: [String: [(UIImage) -> Void]] = [:]
  private var tasks: [String: URLSessionDataTask] = [:]

  init() {
    cache.totalCostLimit = 24 * 1024 * 1024
    let config = URLSessionConfiguration.default
    config.urlCache = Self.diskCache
    config.requestCachePolicy = .returnCacheDataElseLoad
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

  private static func cacheKey(url: URL, pixels: Int, scale: CGFloat) -> String {
    "\(pixels):\(scale):\(url.absoluteString)"
  }

  /** Returns an already-decoded cover synchronously so rows and tiles skip placeholder flashes. */
  func cached(_ url: URL, pixels: Int, scale: CGFloat) -> UIImage? {
    cache.object(forKey: Self.cacheKey(url: url, pixels: pixels, scale: scale) as NSString)
  }

  /** Drops in-memory decoded images and cancels in-flight downloads without tearing down the HTTP/disk cache. */
  func resetInFlight() {
    for task in tasks.values { task.cancel() }
    tasks.removeAll()
    pending.removeAll()
  }

  func load(_ url: URL, pixels: Int, scale: CGFloat, receive: @escaping (UIImage) -> Void) {
    guard url.isFileURL || ["https", "http"].contains(url.scheme?.lowercased()) else { return }
    let key = Self.cacheKey(url: url, pixels: pixels, scale: scale)
    if let cached = cache.object(forKey: key as NSString) {
      receive(cached)
      return
    }
    if pending[key] != nil {
      pending[key]?.append(receive)
      return
    }
    pending[key] = [receive]

    if url.isFileURL {
      carPlayDecodeQueue.async { [weak self] in
        carPlayDecodeLimit.wait()
        let source = CGImageSourceCreateWithURL(url as CFURL, nil)
        let thumbnail = Self.thumbnail(source, pixels: pixels)
        carPlayDecodeLimit.signal()
        DispatchQueue.main.async { [weak self] in self?.complete(key, with: thumbnail, scale: scale) }
      }
    } else {
      let activeSession = url.query == nil ? session : ephemeralSession
      let task = activeSession.dataTask(with: url) { [weak self] data, response, _ in
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status), let data, data.count <= 10 * 1024 * 1024 else {
          DispatchQueue.main.async { [weak self] in self?.complete(key, with: nil, scale: scale) }
          return
        }
        // Decode off URLSession's serial delegate queue so multiple covers decompress in parallel.
        carPlayDecodeQueue.async { [weak self] in
          carPlayDecodeLimit.wait()
          let source = CGImageSourceCreateWithData(data as CFData, nil)
          let thumbnail = Self.thumbnail(source, pixels: pixels)
          carPlayDecodeLimit.signal()
          DispatchQueue.main.async { [weak self] in self?.complete(key, with: thumbnail, scale: scale) }
        }
      }
      tasks[key] = task
      task.resume()
    }
  }

  private func complete(_ key: String, with thumbnail: CGImage?, scale: CGFloat) {
    tasks.removeValue(forKey: key)
    let receivers = pending.removeValue(forKey: key)
    guard let thumbnail else { return }
    let image = UIImage(cgImage: thumbnail, scale: scale, orientation: .up)
    cache.setObject(image, forKey: key as NSString, cost: thumbnail.bytesPerRow * thumbnail.height)
    receivers?.forEach { $0(image) }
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

  /** A cover still loading, or a place that has none: the app's colors and a symbol (a note unless it says). */
  static func placeholder(size: CGFloat, scale: CGFloat, dark: Bool, symbol name: String = "music.note") -> UIImage {
    let pixels = Int((size * scale).rounded())
    let key = "\(pixels):\(scale):\(dark):\(name)"
    if let cached = placeholders[key] { return cached }
    let size = CGSize(width: size, height: size)
    let format = UIGraphicsImageRendererFormat()
    format.scale = scale
    format.opaque = true
    let image = UIGraphicsImageRenderer(size: size, format: format).image { context in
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
    if placeholders.count >= 64 { placeholders.removeAll(keepingCapacity: true) }
    placeholders[key] = image
    return image
  }
}
