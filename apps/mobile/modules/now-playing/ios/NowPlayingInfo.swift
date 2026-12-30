import ImageIO
import MediaPlayer
import UIKit

/** The lock screen, Control Center and CarPlay share one item, clock and cover. */
final class NowPlayingInfo {
  private var artworkUrl: URL?
  private var artworkLoadingUrl: URL?
  private var artwork: MPMediaItemArtwork?
  private var artworkTask: URLSessionDataTask?
  private var currentEntryId: String?
  // External artwork URLs may contain a Subsonic API key. Keep them out of the shared disk cache.
  // Created lazily so cold launch does not allocate a URLSession until artwork is fetched.
  private var _artworkSession: URLSession?
  private var artworkSession: URLSession {
    if let session = _artworkSession { return session }
    let config = URLSessionConfiguration.ephemeral
    config.waitsForConnectivity = true
    config.timeoutIntervalForRequest = 12
    config.timeoutIntervalForResource = 15
    let session = URLSession(configuration: config)
    _artworkSession = session
    return session
  }
  private var artworkRequestId = 0
  private var lastClockElapsed: Double?
  private var lastClockRate: Double?
  private var lastClockAt: CFAbsoluteTime = 0

  init(artworkSession: URLSession? = nil) {
    _artworkSession = artworkSession
  }

  deinit { _artworkSession?.invalidateAndCancel() }

  static func coverURL(_ text: String?) -> URL? {
    guard let text, !text.isEmpty, let url = URL(string: text) else { return nil }
    if url.isFileURL { return url }
    guard let host = url.host, !host.isEmpty, ["https", "http"].contains(url.scheme?.lowercased()) else { return nil }
    return url
  }

  func setItem(entryId: String, title: String, artist: String?, album: String?, durationMs: Double, artworkUrl: String?) {
    let center = MPNowPlayingInfoCenter.default()
    let url = Self.coverURL(artworkUrl)
    // Repeat-one and duplicate tracks have the same metadata but distinct queue entry ids.
    var info: [String: Any]
    if currentEntryId == entryId, let previous = center.nowPlayingInfo {
      info = previous
      projectElapsed(into: &info)
    } else {
      currentEntryId = entryId
      lastClockRate = nil
      lastClockElapsed = nil
      info = [MPNowPlayingInfoPropertyElapsedPlaybackTime: 0.0, MPNowPlayingInfoPropertyPlaybackRate: 0.0]
    }
    info[MPMediaItemPropertyTitle] = title
    info[MPMediaItemPropertyArtist] = artist
    info[MPMediaItemPropertyAlbumTitle] = album
    info[MPMediaItemPropertyPlaybackDuration] = durationMs / 1000
    info[MPNowPlayingInfoPropertyMediaType] = MPNowPlayingInfoMediaType.audio.rawValue
    info[MPNowPlayingInfoPropertyDefaultPlaybackRate] = 1.0
    info[MPMediaItemPropertyArtwork] = url == self.artworkUrl ? artwork : nil
    center.nowPlayingInfo = info
    if let url {
      if url != self.artworkUrl || (artwork == nil && artworkLoadingUrl != url) { loadArtwork(url) }
    } else {
      clearArtwork()
    }
  }

  func setPlayback(elapsed: Double, rate: Double) {
    let center = MPNowPlayingInfoCenter.default()
    guard currentEntryId != nil, var info = center.nowPlayingInfo else { return }
    let now = CFAbsoluteTimeGetCurrent()
    // Skip duplicate XPC writes when the native audio clock already pushed the same time.
    if let lastRate = lastClockRate, let lastElapsed = lastClockElapsed, lastRate == rate {
      let projected = lastElapsed + lastRate * max(0, now - lastClockAt)
      if abs(projected - elapsed) < 0.25 { return }
    }
    lastClockElapsed = elapsed
    lastClockRate = rate
    lastClockAt = now
    info[MPNowPlayingInfoPropertyElapsedPlaybackTime] = elapsed
    info[MPNowPlayingInfoPropertyPlaybackRate] = rate
    center.nowPlayingInfo = info
    #if os(iOS)
    center.playbackState = rate > 0 ? .playing : .paused
    #endif
  }

  func setQueuePosition(_ index: Int?, _ count: Int?) {
    let center = MPNowPlayingInfoCenter.default()
    guard var info = center.nowPlayingInfo else { return }
    if (info[MPNowPlayingInfoPropertyPlaybackQueueIndex] as? Int) == index,
       (info[MPNowPlayingInfoPropertyPlaybackQueueCount] as? Int) == count { return }
    projectElapsed(into: &info)
    info[MPNowPlayingInfoPropertyPlaybackQueueIndex] = index
    info[MPNowPlayingInfoPropertyPlaybackQueueCount] = count
    center.nowPlayingInfo = info
  }

  private func clearArtwork() {
    artworkTask?.cancel()
    artworkTask = nil
    artworkLoadingUrl = nil
    artworkRequestId += 1
    artworkUrl = nil
    artwork = nil
  }

  func clear() {
    clearArtwork()
    currentEntryId = nil
    lastClockRate = nil
    lastClockElapsed = nil
    let center = MPNowPlayingInfoCenter.default()
    center.nowPlayingInfo = nil
    #if os(iOS)
    center.playbackState = .stopped
    #endif
  }

  /// Projects the last known elapsed time forward to `now` before writing `nowPlayingInfo` back,
  /// so iOS does not re-anchor the Lock Screen, Control Center or CarPlay scrubber to a stale value.
  private func projectElapsed(into info: inout [String: Any], at now: CFAbsoluteTime = CFAbsoluteTimeGetCurrent()) {
    guard let lastElapsed = lastClockElapsed, let lastRate = lastClockRate else { return }
    var projected = max(0, lastElapsed + lastRate * max(0, now - lastClockAt))
    if let duration = info[MPMediaItemPropertyPlaybackDuration] as? Double, duration.isFinite, duration > 0 {
      projected = min(duration, projected)
    }
    info[MPNowPlayingInfoPropertyElapsedPlaybackTime] = projected
    info[MPNowPlayingInfoPropertyPlaybackRate] = lastRate
    lastClockElapsed = projected
    lastClockAt = now
  }

  private static let maxArtworkBytes = 10 * 1024 * 1024
  private static let maxArtworkPixels = 600
  private static let retrySeconds = [1, 4, 16]

  private static func decodeArtwork(_ source: CGImageSource?) -> UIImage? {
    guard let source else { return nil }
    guard let cgImage = CGImageSourceCreateThumbnailAtIndex(source, 0, [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: maxArtworkPixels,
      kCGImageSourceShouldCacheImmediately: true,
    ] as CFDictionary) else {
      return nil
    }
    return UIImage(cgImage: cgImage)
  }

  private func loadArtwork(_ url: URL, attempt: Int = 0) {
    artworkTask?.cancel()
    artworkTask = nil
    artworkRequestId += 1
    let requestId = artworkRequestId
    artworkUrl = url
    artworkLoadingUrl = url
    artwork = nil
    let apply: @MainActor (UIImage?, Bool) -> Void = { [weak self] image, retryable in
      guard let self, self.artworkRequestId == requestId, self.artworkUrl == url else {
        return
      }
      self.artworkTask = nil
      self.artworkLoadingUrl = nil
      guard let image else {
        // A reconnect or a new item supersedes this retry even if it uses the same URL.
        guard retryable, attempt < Self.retrySeconds.count else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + .seconds(Self.retrySeconds[attempt])) { [weak self] in
          guard let self, self.artworkRequestId == requestId else { return }
          self.loadArtwork(url, attempt: attempt + 1)
        }
        return
      }
      let artwork = MPMediaItemArtwork(boundsSize: image.size) { _ in image }
      self.artwork = artwork
      guard var info = MPNowPlayingInfoCenter.default().nowPlayingInfo else {
        return
      }
      self.projectElapsed(into: &info)
      info[MPMediaItemPropertyArtwork] = artwork
      MPNowPlayingInfoCenter.default().nowPlayingInfo = info
    }
    if url.isFileURL {
      DispatchQueue.global(qos: .utility).async {
        let image = Self.decodeArtwork(CGImageSourceCreateWithURL(url as CFURL, nil))
        DispatchQueue.main.async { apply(image, false) }
      }
      return
    }
    let task = artworkSession.dataTask(with: url) { data, response, error in
      let status = (response as? HTTPURLResponse)?.statusCode ?? 0
      guard error == nil, (200..<300).contains(status), let data, data.count <= Self.maxArtworkBytes else {
        let retryable = error != nil || status == 408 || status == 429 || status >= 500
        DispatchQueue.main.async { apply(nil, retryable) }
        return
      }
      let image = Self.decodeArtwork(CGImageSourceCreateWithData(data as CFData, nil))
      DispatchQueue.main.async { apply(image, false) }
    }
    artworkTask = task
    task.resume()
  }
}
