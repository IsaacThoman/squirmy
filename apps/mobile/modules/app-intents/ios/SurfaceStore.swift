import Foundation
import ImageIO
import UniformTypeIdentifiers
#if canImport(WidgetKit)
import WidgetKit
#endif

/**
 * Writes the snapshot the widgets and Siri's suggestions read, with the covers it names, into
 * the App Group container. A widget's memory is small, so covers are kept as small JPEGs,
 * fetched (or copied from a download) once per cover, and those no snapshot names are
 * deleted. Each widget is reloaded only when its part of the snapshot changed.
 *
 * Commits happen immediately with whatever artwork is already on disk so interactive widget
 * intents never block waiting on network image fetches; missing covers download in the
 * background and re-commit once available.
 */
final class SurfaceStore {
  static let shared = SurfaceStore()

  /// Covers fill at most a medium widget's height at 3x.
  private static let artworkPixels = 540
  private let queue = DispatchQueue(label: "com.squirmy.surfaces")
  private var last: SurfaceSnapshot?
  /// The latest snapshot requested by JS (before missing-artwork stripping), so async cover fetches can re-commit it.
  private var latestProposed: SurfaceSnapshot?
  private var fetchingNames = Set<String>()

  /// `done` runs once the snapshot is on disk and the widgets were asked to reload.
  func write(_ snapshot: SurfaceSnapshot, artwork: [String: URL], done: @escaping () -> Void = {}) {
    queue.async {
      self.latestProposed = snapshot
      self.commit(snapshot, keepArtworkNames: Set(artwork.keys))
      done()
      self.scheduleMissingFetches(artwork)
    }
  }

  private func scheduleMissingFetches(_ artwork: [String: URL]) {
    guard let folder = SurfacePaths.artworkFolder else { return }
    try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)

    var pending: [(name: String, source: URL, target: URL)] = []
    for (name, source) in artwork {
      guard !fetchingNames.contains(name),
            let target = SurfacePaths.artwork(named: name),
            !FileManager.default.fileExists(atPath: target.path) else { continue }
      fetchingNames.insert(name)
      pending.append((name, source, target))
    }
    guard !pending.isEmpty else { return }

    Task.detached(priority: .userInitiated) {
      var fetchedAny = false
      await withTaskGroup(of: Bool.self) { group in
        for item in pending {
          group.addTask { await Self.store(item.source, at: item.target) }
        }
        for await ok in group where ok { fetchedAny = true }
      }
      self.queue.async {
        for item in pending { self.fetchingNames.remove(item.name) }
        if fetchedAny, let latest = self.latestProposed {
          self.commit(latest, keepArtworkNames: [])
        }
      }
    }
  }

  private static func store(_ source: URL, at target: URL) async -> Bool {
    guard let encoded = await thumbnailData(from: source) else { return false }
    do {
      try encoded.write(to: target, options: .atomic)
      return true
    } catch {
      return false
    }
  }

  /// Fetches (or reads from disk) an image and shrinks it to a small JPEG for widgets and Siri suggestions.
  static func thumbnailData(from source: URL, maxPixels: Int = artworkPixels) async -> Data? {
    let data: Data?
    if source.isFileURL {
      data = try? Data(contentsOf: source)
    } else {
      var request = URLRequest(url: source, timeoutInterval: 15)
      request.cachePolicy = .useProtocolCachePolicy
      if let (body, response) = try? await URLSession.shared.data(for: request),
         let http = response as? HTTPURLResponse, (200...299).contains(http.statusCode) {
        data = body
      } else {
        data = nil
      }
    }
    guard let data, let image = CGImageSourceCreateWithData(data as CFData, nil),
          let thumbnail = CGImageSourceCreateThumbnailAtIndex(image, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: maxPixels,
          ] as CFDictionary) else {
      return nil
    }
    let encoded = NSMutableData()
    guard let destination = CGImageDestinationCreateWithData(encoded, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
    CGImageDestinationAddImage(destination, thumbnail, [kCGImageDestinationLossyCompressionQuality: 0.85] as CFDictionary)
    guard CGImageDestinationFinalize(destination) else { return nil }
    return encoded as Data
  }

  private func commit(_ proposed: SurfaceSnapshot, keepArtworkNames: Set<String>) {
    guard let url = SurfacePaths.snapshot else { return }
    var snapshot = proposed
    // A cover that is not on disk yet is left out until its fetch finishes, rather than drawn broken.
    let present = { (name: String?) -> String? in
      guard let name, let file = SurfacePaths.artwork(named: name), FileManager.default.fileExists(atPath: file.path) else { return nil }
      return name
    }
    if var nowPlaying = snapshot.nowPlaying {
      nowPlaying.artwork = present(nowPlaying.artwork)
      snapshot.nowPlaying = nowPlaying
    }
    snapshot.recent = snapshot.recent.map { item in
      var item = item
      item.artwork = present(item.artwork)
      item.covers = item.covers?.compactMap(present)
      return item
    }

    let previous = last ?? SurfacePaths.read()
    let nowPlayingChanged = !Self.sameNowPlaying(previous?.nowPlaying, snapshot.nowPlaying) || previous?.signedIn != snapshot.signedIn
    let recentChanged = previous?.recent != snapshot.recent || previous?.signedIn != snapshot.signedIn
    let keep = Set([snapshot.nowPlaying?.artwork].compactMap { $0 } + snapshot.recent.flatMap { [$0.artwork].compactMap { $0 } + ($0.covers ?? []) })
      .union(keepArtworkNames)
      .union(fetchingNames)
    if previous != nil && !nowPlayingChanged && !recentChanged {
      prune(keeping: keep)
      return
    }

    do {
      try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
      try JSONEncoder().encode(snapshot).write(to: url, options: .atomic)
    } catch {
      NSLog("[surfaces] Could not write the widget snapshot: %@", String(describing: error))
      return
    }
    last = snapshot
    prune(keeping: keep)

    #if canImport(WidgetKit)
    if nowPlayingChanged { WidgetCenter.shared.reloadTimelines(ofKind: "NowPlaying") }
    if recentChanged { WidgetCenter.shared.reloadTimelines(ofKind: "RecentlyPlayed") }
    #endif
    if recentChanged {
      // Siri learns the names of what can be played from the shortcuts' suggested items.
      DispatchQueue.main.async { SquirmyIntentsHost.refreshShortcuts() }
    }
  }

  /// Ignores clock-equivalent `(anchorAt, positionMs)` drift while playing so updating `recent`
  /// does not burn WidgetKit reload budget on an unchanged `NowPlaying` timeline.
  private static func sameNowPlaying(_ a: SurfaceNowPlaying?, _ b: SurfaceNowPlaying?) -> Bool {
    switch (a, b) {
    case (nil, nil): return true
    case let (lhs?, rhs?):
      guard lhs.title == rhs.title,
            lhs.artist == rhs.artist,
            lhs.album == rhs.album,
            lhs.artwork == rhs.artwork,
            lhs.color == rhs.color,
            lhs.playing == rhs.playing,
            lhs.durationMs == rhs.durationMs,
            lhs.device == rhs.device else { return false }
      if lhs.playing {
        let lhsStart = lhs.anchorAt - lhs.positionMs
        let rhsStart = rhs.anchorAt - rhs.positionMs
        return abs(lhsStart - rhsStart) < 2500
      }
      return abs(lhs.positionMs - rhs.positionMs) < 1000
    default:
      return false
    }
  }

  private func prune(keeping names: Set<String>) {
    guard let folder = SurfacePaths.artworkFolder,
          let files = try? FileManager.default.contentsOfDirectory(atPath: folder.path) else { return }
    for file in files where !names.contains(file) {
      try? FileManager.default.removeItem(at: folder.appendingPathComponent(file))
    }
  }
}
