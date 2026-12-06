import Foundation
import Observation

/**
 * The watch's own settings, kept in UserDefaults. Streaming and download quality start from
 * what this account chose on its other devices (`UserSettings`) until changed here.
 */
@MainActor
@Observable
final class WatchSettings {
  /// Streaming quality on Wi-Fi (and through the iPhone).
  var streamQuality: StreamQuality { didSet { save() } }
  /// Streaming quality on cellular.
  var cellularQuality: StreamQuality { didSet { save() } }
  var downloadQuality: StreamQuality { didSet { save() } }
  /// Downloads may use cellular data.
  var downloadOnCellular: Bool { didSet { save(); onDownloadPolicyChange?() } }
  /// Streaming may use cellular data.
  var streamOnCellular: Bool { didSet { save() } }
  /// Opens Now Playing when playback starts and at launch while something plays.
  var autoOpenNowPlaying: Bool { didSet { save() } }
  var normalization: NormalizationMode { didSet { save() } }
  var recentSearches: [String] { didSet { save() } }

  @ObservationIgnored private let defaults = UserDefaults.standard
  @ObservationIgnored private var loading = true
  @ObservationIgnored var onDownloadPolicyChange: (() -> Void)?

  init() {
    let stored = (UserDefaults.standard.data(forKey: "settings")).flatMap { try? JSONDecoder().decode(Stored.self, from: $0) } ?? Stored()
    // AAC 256 (`high`) by default: it streams everywhere and seeks quickly; originals are a choice.
    streamQuality = stored.streamQuality ?? .high
    cellularQuality = stored.cellularQuality ?? .dataSaver
    downloadQuality = stored.downloadQuality ?? .high
    downloadOnCellular = stored.downloadOnCellular ?? false
    streamOnCellular = stored.streamOnCellular ?? true
    autoOpenNowPlaying = stored.autoOpenNowPlaying ?? true
    normalization = stored.normalization ?? .auto
    recentSearches = stored.recentSearches ?? []
    loading = false
  }

  /// Takes the account's choices for what this watch has not chosen itself.
  func adopt(_ settings: UserSettings) {
    let stored = (defaults.data(forKey: "settings")).flatMap { try? JSONDecoder().decode(Stored.self, from: $0) } ?? Stored()
    if stored.normalization == nil { normalization = settings.normalization }
  }

  func rememberSearch(_ query: String) {
    let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return }
    recentSearches = Array(([trimmed] + recentSearches.filter { $0.caseInsensitiveCompare(trimmed) != .orderedSame }).prefix(10))
  }

  func reset() {
    defaults.removeObject(forKey: "settings")
  }

  private struct Stored: Codable {
    var streamQuality: StreamQuality?
    var cellularQuality: StreamQuality?
    var downloadQuality: StreamQuality?
    var downloadOnCellular: Bool?
    var streamOnCellular: Bool?
    var autoOpenNowPlaying: Bool?
    var normalization: NormalizationMode?
    var recentSearches: [String]?
  }

  private func save() {
    guard !loading else { return }
    let stored = Stored(
      streamQuality: streamQuality, cellularQuality: cellularQuality, downloadQuality: downloadQuality, downloadOnCellular: downloadOnCellular,
      streamOnCellular: streamOnCellular, autoOpenNowPlaying: autoOpenNowPlaying, normalization: normalization, recentSearches: recentSearches
    )
    if let data = try? JSONEncoder().encode(stored) { defaults.set(data, forKey: "settings") }
  }
}
