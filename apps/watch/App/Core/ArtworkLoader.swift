import CryptoKit
import Foundation
import ImageIO
import UIKit

/// NSCache synchronizes access. Views can draw an already decoded rendition without an actor hop.
private final class DecodedCovers: @unchecked Sendable {
  private let cache: NSCache<NSURL, UIImage>

  init() {
    cache = NSCache()
    cache.countLimit = 80
    cache.totalCostLimit = 12 * 1024 * 1024
  }

  func image(_ url: URL) -> UIImage? { cache.object(forKey: url as NSURL) }

  func insert(_ bitmap: CGImage, for url: URL) -> UIImage {
    let image = UIImage(cgImage: bitmap)
    cache.setObject(image, forKey: url as NSURL, cost: bitmap.bytesPerRow * bitmap.height)
    return image
  }

  func clear() { cache.removeAllObjects() }
}

/// Decoded ThumbHash pixels and opaque UIImage placeholder, built off the main actor.
final class DecodedThumbHash: Sendable {
  let pixels: RGBAImage?
  let image: UIImage?

  init(pixels: RGBAImage?, image: UIImage?) {
    self.pixels = pixels
    self.image = image
  }
}

/// NSCache synchronizes access. Views can read an already decoded ThumbHash without an actor hop.
private final class DecodedThumbHashes: @unchecked Sendable {
  private let cache: NSCache<NSString, DecodedThumbHash>

  init() {
    cache = NSCache()
    cache.countLimit = 160
  }

  func entry(_ hash: String) -> DecodedThumbHash? { cache.object(forKey: hash as NSString) }

  func insert(_ entry: DecodedThumbHash, for hash: String) {
    cache.setObject(entry, forKey: hash as NSString)
  }

  func clear() { cache.removeAllObjects() }
}

/// Artwork's URL identifies the server (including its base path), asset, and served pixel size.
/// Downloaded covers keep their original names inside the account-specific downloads directory.
actor ArtworkLoader {
  static let shared = ArtworkLoader()
  private nonisolated let memory = DecodedCovers()
  private nonisolated let thumbHashes = DecodedThumbHashes()
  private let cacheDirectory = URL.cachesDirectory.appendingPathComponent("artwork", isDirectory: true)
  private var keptDirectory: URL?
  private var keptBase: URL?
  private struct FetchKey: Hashable {
    let url: URL
    let allowsCellular: Bool
  }

  private let session: URLSession
  private var fetching: [FetchKey: Task<Data?, Never>] = [:]
  private var decodingThumbHashes: [String: Task<DecodedThumbHash, Never>] = [:]
  private var generation: UInt64 = 0
  private var hasPruned = false
  private var writesSincePruning = 0
  private var bytesSincePruning = 0

  init() {
    let configuration = URLSessionConfiguration.default
    configuration.urlCache = nil
    configuration.httpCookieStorage = nil
    session = URLSession(configuration: configuration)
  }

  func setKeptDirectory(_ directory: URL?) { setKeptDirectory(directory, base: nil) }

  func setKeptDirectory(_ directory: URL?, base: URL?) {
    if directory != keptDirectory || base != keptBase { clearMemory() }
    keptDirectory = directory
    keptBase = base
  }

  /// Reconcile once on attach, serialized with cover retention and removal.
  func keptSize(in directory: URL) throws -> Int64 {
    guard directory == keptDirectory else { return 0 }
    do {
      let files = try FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: [.fileSizeKey])
      return files.reduce(0) { $0 + Int64((try? $1.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0) }
    } catch let error as NSError where error.domain == NSCocoaErrorDomain && error.code == NSFileReadNoSuchFileError { return 0 }
  }

  nonisolated func memoryImage(for url: URL) -> UIImage? { memory.image(url) }

  nonisolated func memoryThumbHash(for hash: String) -> DecodedThumbHash? { thumbHashes.entry(hash) }

  /// Decodes a ThumbHash off the main actor, coalescing concurrent callers for the same hash.
  func thumbHash(_ hash: String) async -> DecodedThumbHash {
    if let hit = thumbHashes.entry(hash) { return hit }
    if let existing = decodingThumbHashes[hash] { return await existing.value }
    let task = Task.detached(priority: .userInitiated) {
      let pixels = ThumbHash.decode(base64: hash)
      return DecodedThumbHash(pixels: pixels, image: pixels?.uiImage)
    }
    decodingThumbHashes[hash] = task
    let decoded = await task.value
    decodingThumbHashes[hash] = nil
    thumbHashes.insert(decoded, for: hash)
    return decoded
  }

  private func keptFile(_ url: URL, base: URL) -> URL? {
    guard keptBase == nil || keptBase == base else { return nil }
    let name = url.deletingPathExtension().pathComponents.suffix(2).joined(separator: "-") + ".jpg"
    return keptDirectory?.appendingPathComponent(name)
  }

  private func cacheFile(_ url: URL) -> URL {
    let digest = SHA256.hash(data: Data(url.absoluteString.utf8))
    return cacheDirectory.appendingPathComponent(digest.map { String(format: "%02x", $0) }.joined() + ".jpg")
  }

  private func localBytes(_ url: URL, base: URL) -> Data? {
    if let file = keptFile(url, base: base), let data = try? Data(contentsOf: file) { return data }
    return try? Data(contentsOf: cacheFile(url))
  }

  private func decode(_ data: Data, url: URL) -> UIImage? {
    guard let pixels = Int(url.deletingPathExtension().lastPathComponent),
          let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
          let bitmap = CGImageSourceCreateThumbnailAtIndex(source, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true, kCGImageSourceThumbnailMaxPixelSize: pixels,
          ] as CFDictionary)
    else { return nil }
    return memory.insert(bitmap, for: url)
  }

  /// A lookup that never opens a network request, even on a cache miss.
  func cachedImage(for artwork: Artwork?, pixels: Int, base: URL) -> UIImage? {
    guard let url = makeArtworkURL(base: base, artwork, pixels: pixels) else { return nil }
    return memory.image(url) ?? localBytes(url, base: base).flatMap { decode($0, url: url) }
  }

  func image(_ artwork: Artwork?, pixels: Int, base: URL) async -> UIImage? {
    guard !Task.isCancelled, let url = makeArtworkURL(base: base, artwork, pixels: pixels) else { return nil }
    if let image = cachedImage(for: artwork, pixels: pixels, base: base) { return image }
    let current = generation
    guard let data = await fetch(url, allowsCellular: true), generation == current, !Task.isCancelled else { return nil }
    return memory.image(url) ?? decode(data, url: url)
  }

  /// Image display and download retention join the same HTTP request when their cellular policy matches.
  private func fetch(_ url: URL, allowsCellular: Bool) async -> Data? {
    let key = FetchKey(url: url, allowsCellular: allowsCellular)
    if let existing = fetching[key] { return await existing.value }
    let task = Task<Data?, Never> { [session] in
      var request = URLRequest(url: url)
      request.allowsCellularAccess = allowsCellular
      request.allowsExpensiveNetworkAccess = allowsCellular
      guard let (bytes, response) = try? await session.data(for: request),
            (response as? HTTPURLResponse)?.statusCode == 200 else { return nil }
      return bytes
    }
    let current = generation
    fetching[key] = task
    let bytes = await task.value
    guard current == generation else { return nil }
    fetching[key] = nil
    if let bytes {
      do {
        try FileManager.default.createDirectory(at: cacheDirectory, withIntermediateDirectories: true)
        try bytes.write(to: cacheFile(url), options: .atomic)
        bytesSincePruning += bytes.count
        writesSincePruning += 1
        if !hasPruned || writesSincePruning >= 16 || bytesSincePruning >= 2 * 1024 * 1024 { prune() }
      } catch { /* Cache storage is optional; the requested bytes can still be displayed or kept. */ }
    }
    return bytes
  }

  func keep(_ artwork: Artwork?, pixels: Int, base: URL) async {
    _ = await keep(artwork, pixels: pixels, base: base, allowsCellular: true, directory: keptDirectory)
  }

  /// Returns newly retained bytes. Two callers retaining the same rendition count its file once.
  func keep(_ artwork: Artwork?, pixels: Int, base: URL, allowsCellular: Bool, directory: URL?) async -> Int64 {
    guard !Task.isCancelled, directory == nil || directory == keptDirectory,
          let url = makeArtworkURL(base: base, artwork, pixels: pixels), let file = keptFile(url, base: base),
          !FileManager.default.fileExists(atPath: file.path) else { return 0 }
    let current = generation
    let bytes: Data?
    if let local = try? Data(contentsOf: cacheFile(url)) { bytes = local }
    else { bytes = await fetch(url, allowsCellular: allowsCellular) }
    guard let bytes, !Task.isCancelled, current == generation, file == keptFile(url, base: base),
          !FileManager.default.fileExists(atPath: file.path) else { return 0 }
    do {
      try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
      try bytes.write(to: file, options: .atomic)
      return Int64(bytes.count)
    } catch { return 0 }
  }

  /// Discard unused renditions.
  func discardKept(keeping artworks: [Artwork], base: URL) {
    _ = discardKept(ids: Set(artworks.map(\.id)), base: base, directory: keptDirectory)
  }

  func discardKept(in index: OfflineIndex, base: URL, directory: URL) -> Int64 {
    var ids = Set(index.collections.values.compactMap { $0.artwork?.id })
    for summary in index.summaries.values {
      if let id = summary.album?.artwork?.id { ids.insert(id) }
    }
    return discardKept(ids: ids, base: base, directory: directory)
  }

  private func discardKept(ids: Set<String>, base: URL, directory: URL?) -> Int64 {
    guard let keptDirectory, directory == nil || keptDirectory == directory, keptBase == nil || keptBase == base,
          let files = try? FileManager.default.contentsOfDirectory(at: keptDirectory, includingPropertiesForKeys: [.fileSizeKey]) else { return 0 }
    var removed: Int64 = 0
    for file in files {
      let name = file.lastPathComponent
      guard let dash = name.lastIndex(of: "-"), !ids.contains(String(name[..<dash])) else { continue }
      let size = (try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
      if (try? FileManager.default.removeItem(at: file)) != nil { removed += Int64(size) }
    }
    return removed
  }

  /// Drops cached covers past the byte limit, oldest first. The account's retained covers stay.
  func prune(limit: Int = 30_000_000) {
    let keys: Set<URLResourceKey> = [.fileSizeKey, .contentModificationDateKey]
    guard let files = try? FileManager.default.contentsOfDirectory(at: cacheDirectory, includingPropertiesForKeys: Array(keys)) else { return }
    let entries = files.map { file in
      let values = try? file.resourceValues(forKeys: keys)
      return (file, values?.fileSize ?? 0, values?.contentModificationDate ?? .distantPast)
    }
    var total = entries.reduce(0) { $0 + $1.1 }
    if total > limit {
      for (file, size, _) in entries.sorted(by: { $0.2 < $1.2 }) where total > limit {
        if (try? FileManager.default.removeItem(at: file)) != nil { total -= size }
      }
    }
    hasPruned = true
    writesSincePruning = 0
    bytesSincePruning = 0
  }

  func clearMemory() {
    generation &+= 1
    for task in fetching.values { task.cancel() }
    fetching.removeAll()
    memory.clear()
    thumbHashes.clear()
  }

  func clear() {
    clearMemory()
    try? FileManager.default.removeItem(at: cacheDirectory)
    hasPruned = false
  }
}
