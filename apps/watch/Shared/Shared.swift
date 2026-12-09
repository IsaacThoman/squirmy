import Foundation

/// Code the app and its widgets both compile.
enum SquirmyShared {
  static let launchURL = "squirmy-watch://"
  /// The App Group the app and the widgets share (`App/SquirmyWatch.entitlements`, `Widgets/SquirmyWatchWidgets.entitlements`).
  /// Read from each target's Info.plist, which the iPhone app's config plugin renames along with the entitlements.
  static let appGroup = Bundle.main.object(forInfoDictionaryKey: "SquirmyAppGroup") as? String ?? "group.com.isaacthoman.squirmy.watch"

  /// The shared folder; nil when the build has no App Group (then widgets show their placeholder).
  static var container: URL? { FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroup) }

  private static var nowPlayingURL: URL? { container?.appendingPathComponent("now-playing.json") }
  static var nowPlayingArtworkURL: URL? { container?.appendingPathComponent("now-playing-artwork.jpg") }

  /// What the app last said it plays (nil when it never did, or signed out).
  static func readNowPlaying() -> SharedNowPlaying? {
    guard let url = nowPlayingURL, let data = try? Data(contentsOf: url) else { return nil }
    return try? JSONDecoder().decode(SharedNowPlaying.self, from: data)
  }

  /// Written by the app only.
  static func writeNowPlaying(_ value: SharedNowPlaying?) {
    guard let url = nowPlayingURL else { return }
    if let value, let data = try? JSONEncoder().encode(value) {
      try? data.write(to: url, options: .atomic)
    } else {
      try? FileManager.default.removeItem(at: url)
      if let artwork = nowPlayingArtworkURL { try? FileManager.default.removeItem(at: artwork) }
    }
  }
}

/**
 * The song the session plays, for the widgets and complications (the app writes it when the
 * song, play state or device changes). The position runs from `positionMs` at `anchorAt` while
 * `playing`, so a widget can show progress with `ProgressView(timerInterval:)` without waking the app.
 */
struct SharedNowPlaying: Codable, Equatable, Sendable {
  var title: String
  var artist: String
  var album: String?
  var playing: Bool
  /// The watch plays it; otherwise `deviceName` does.
  var playsHere: Bool
  var deviceName: String?
  var durationMs: Int
  var positionMs: Double
  var anchorAt: Date
  /// The cover's `Artwork.color` (`#rrggbb`), for a tint before the image loads.
  var color: String?
  /// `nowPlayingArtworkURL` holds this song's cover.
  var hasArtwork: Bool
  let rate: Double

  init(
    title: String, artist: String, album: String?, playing: Bool, playsHere: Bool, deviceName: String?,
    durationMs: Int, positionMs: Double, anchorAt: Date, color: String?, hasArtwork: Bool, rate: Double = 1
  ) {
    self.title = title
    self.artist = artist
    self.album = album
    self.playing = playing
    self.playsHere = playsHere
    self.deviceName = deviceName
    self.durationMs = durationMs
    self.positionMs = positionMs
    self.anchorAt = anchorAt
    self.color = color
    self.hasArtwork = hasArtwork
    // Match the range of the playback session's setRate command.
    self.rate = rate.isFinite ? min(2, max(0.5, rate)) : 1
  }

  init(from decoder: Decoder) throws {
    let values = try decoder.container(keyedBy: CodingKeys.self)
    try self.init(
      title: values.decode(String.self, forKey: .title), artist: values.decode(String.self, forKey: .artist),
      album: values.decodeIfPresent(String.self, forKey: .album), playing: values.decode(Bool.self, forKey: .playing),
      playsHere: values.decode(Bool.self, forKey: .playsHere), deviceName: values.decodeIfPresent(String.self, forKey: .deviceName),
      durationMs: values.decode(Int.self, forKey: .durationMs), positionMs: values.decode(Double.self, forKey: .positionMs),
      anchorAt: values.decode(Date.self, forKey: .anchorAt), color: values.decodeIfPresent(String.self, forKey: .color),
      hasArtwork: values.decode(Bool.self, forKey: .hasArtwork), rate: values.decodeIfPresent(Double.self, forKey: .rate) ?? 1
    )
  }

  /// The song's start and end on the wall clock while it plays, for a timer-driven progress view.
  var interval: ClosedRange<Date>? {
    guard playing, durationMs > 0 else { return nil }
    let duration = Double(durationMs)
    let position = min(duration, max(0, positionMs))
    let start = anchorAt.addingTimeInterval(-position / (1000 * rate))
    let end = anchorAt.addingTimeInterval((duration - position) / (1000 * rate))
    return start...end
  }

  enum DisplayState: Equatable {
    case idle
    case paused(fraction: Double?)
    case playing(interval: ClosedRange<Date>, fraction: Double)
    case playingUnknownDuration
    case expiredRemote

    /// A remote device may have advanced while the watch slept. Its last transport command was play.
    var isPlaying: Bool {
      switch self {
      case .playing, .playingUnknownDuration, .expiredRemote: true
      case .paused, .idle: false
      }
    }
  }

  func displayState(at date: Date) -> DisplayState {
    guard playing else {
      let fraction = durationMs > 0 ? min(1, max(0, positionMs / Double(durationMs))) : nil
      return .paused(fraction: fraction)
    }
    guard let interval else { return .playingUnknownDuration }
    guard date < interval.upperBound else { return playsHere ? .paused(fraction: 1) : .expiredRemote }
    let elapsed = date.timeIntervalSince(interval.lowerBound)
    let fraction = min(1, max(0, elapsed * rate * 1000 / Double(durationMs)))
    return .playing(interval: interval, fraction: fraction)
  }
}
