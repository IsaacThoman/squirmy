import Foundation
import ImageIO
import UIKit

/**
 * Cover images, from memory, then disk, then the server (`/api/v1/art`, which needs no token).
 * Images are decoded at the size asked for, once. A download's covers are kept in its account's
 * downloads folder (`keep`), which is read first, so they show offline and survive cache pruning.
 */
actor ArtworkLoader {
  static let shared = ArtworkLoader()

  private let memory = NSCache<NSString, UIImage>()
  private let cacheDirectory: URL
  private var keptDirectory: URL?
  private var loading: [String: Task<UIImage?, Never>] = [:]
  private let session: URLSession

  init() {
    let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
    cacheDirectory = caches.appendingPathComponent("artwork", isDirectory: true)
    try? FileManager.default.createDirectory(at: cacheDirectory, withIntermediateDirectories: true)
    memory.countLimit = 120
    let configuration = URLSessionConfiguration.default
    configuration.urlCache = nil
    configuration.httpCookieStorage = nil
    session = URLSession(configuration: configuration)
  }

  /// Where the signed-in account keeps its downloads' covers; nil when signed out.
  func setKeptDirectory(_ directory: URL?) {
    keptDirectory = directory
    if let directory { try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true) }
  }

  /// The cover at the smallest served size of at least `pixels`; nil offline with nothing kept.
  func image(_ artwork: Artwork?, pixels: Int, base: URL) async -> UIImage? {
    guard let artwork, let url = makeArtworkURL(base: base, artwork, pixels: pixels) else { return nil }
    let name = url.deletingPathExtension().pathComponents.suffix(2).joined(separator: "-") + ".jpg"
    if let image = memory.object(forKey: name as NSString) { return image }
    if let running = loading[name] { return await running.value }
    let task = Task<UIImage?, Never> { [cacheDirectory, keptDirectory, session] in
      for directory in [keptDirectory, cacheDirectory].compactMap({ $0 }) {
        if let data = try? Data(contentsOf: directory.appendingPathComponent(name)), let image = Self.decode(data) { return image }
      }
      guard let (data, response) = try? await session.data(from: url), (response as? HTTPURLResponse)?.statusCode == 200, let image = Self.decode(data) else { return nil }
      // The folder may have gone with the rest of Caches (the system purging it, a reset).
      try? FileManager.default.createDirectory(at: cacheDirectory, withIntermediateDirectories: true)
      try? data.write(to: cacheDirectory.appendingPathComponent(name), options: .atomic)
      return image
    }
    loading[name] = task
    let image = await task.value
    loading[name] = nil
    if let image { memory.setObject(image, forKey: name as NSString) }
    return image
  }

  /// Decode the server's sized rendition here so scrolling only has to draw it.
  private nonisolated static func decode(_ data: Data) -> UIImage? {
    guard let source = CGImageSourceCreateWithData(data as CFData, nil),
          let image = CGImageSourceCreateImageAtIndex(source, 0, [kCGImageSourceShouldCacheImmediately: true] as CFDictionary)
    else { return nil }
    return UIImage(cgImage: image)
  }

  /// Saves a cover into the kept folder (a download's), fetching it when it is not cached.
  func keep(_ artwork: Artwork?, pixels: Int, base: URL) async {
    guard let keptDirectory, let artwork, let url = makeArtworkURL(base: base, artwork, pixels: pixels) else { return }
    let name = url.deletingPathExtension().pathComponents.suffix(2).joined(separator: "-") + ".jpg"
    let kept = keptDirectory.appendingPathComponent(name)
    guard !FileManager.default.fileExists(atPath: kept.path) else { return }
    if let data = try? Data(contentsOf: cacheDirectory.appendingPathComponent(name)) {
      try? data.write(to: kept, options: .atomic)
      return
    }
    guard let (data, response) = try? await session.data(from: url), (response as? HTTPURLResponse)?.statusCode == 200 else { return }
    guard !Task.isCancelled, self.keptDirectory == keptDirectory else { return }
    try? data.write(to: kept, options: .atomic)
  }

  /// Deletes the kept covers no download needs any more, after one was removed. Kept files are
  /// named `<cover id>-<size>.jpg`; any whose cover is not in `artworks` goes.
  func discardKept(keeping artworks: [Artwork], base: URL) {
    guard let keptDirectory, let names = try? FileManager.default.contentsOfDirectory(atPath: keptDirectory.path) else { return }
    let needed = Set(artworks.compactMap { makeArtworkURL(base: base, $0, pixels: 1)?.deletingLastPathComponent().lastPathComponent })
    for name in names {
      guard let dash = name.lastIndex(of: "-"), !needed.contains(String(name[..<dash])) else { continue }
      try? FileManager.default.removeItem(at: keptDirectory.appendingPathComponent(name))
    }
  }

  /// Drops cached covers past `limit` bytes, oldest first (kept covers stay).
  func prune(limit: Int = 30_000_000) {
    let keys: [URLResourceKey] = [.fileSizeKey, .contentModificationDateKey]
    guard let files = try? FileManager.default.contentsOfDirectory(at: cacheDirectory, includingPropertiesForKeys: keys) else { return }
    var entries = files.map { file -> (URL, Int, Date) in
      let values = try? file.resourceValues(forKeys: Set(keys))
      return (file, values?.fileSize ?? 0, values?.contentModificationDate ?? .distantPast)
    }
    var total = entries.reduce(0) { $0 + $1.1 }
    entries.sort { $0.2 < $1.2 }
    for (file, size, _) in entries where total > limit {
      try? FileManager.default.removeItem(at: file)
      total -= size
    }
  }

  func clearMemory() {
    memory.removeAllObjects()
  }

  /// Every cached cover (signing out, `SQUIRMY_RESET`).
  func clear() {
    memory.removeAllObjects()
    try? FileManager.default.removeItem(at: cacheDirectory)
    try? FileManager.default.createDirectory(at: cacheDirectory, withIntermediateDirectories: true)
  }
}
