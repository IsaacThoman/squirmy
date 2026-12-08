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

  /// The song's start and end on the wall clock while it plays, for a timer-driven progress view.
  var interval: ClosedRange<Date>? {
    guard playing, durationMs > 0 else { return nil }
    let start = anchorAt.addingTimeInterval(-positionMs / 1000)
    return start...start.addingTimeInterval(Double(durationMs) / 1000)
  }
}
