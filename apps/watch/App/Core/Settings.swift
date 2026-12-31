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
  var normalization: NormalizationMode { didSet { if !loading { normalizationChosen = true }; save() } }

  @ObservationIgnored private let defaults = UserDefaults.standard
  @ObservationIgnored private var loading = true
  @ObservationIgnored private var normalizationChosen = false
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
    normalizationChosen = stored.normalizationChosen ?? (stored.normalization != nil)
    loading = false
  }

  /// Takes the account's choices for what this watch has not chosen itself.
  func adopt(_ settings: UserSettings) {
    guard !normalizationChosen else { return }
    loading = true
    normalization = settings.normalization
    loading = false
  }

  func reset() {
    loading = true
    defaults.removeObject(forKey: "settings")
    streamQuality = .high
    cellularQuality = .dataSaver
    downloadQuality = .high
    downloadOnCellular = false
    streamOnCellular = true
    autoOpenNowPlaying = true
    normalization = .auto
    normalizationChosen = false
    loading = false
  }

  private struct Stored: Codable {
    var streamQuality: StreamQuality?
    var cellularQuality: StreamQuality?
    var downloadQuality: StreamQuality?
    var downloadOnCellular: Bool?
    var streamOnCellular: Bool?
    var autoOpenNowPlaying: Bool?
    var normalization: NormalizationMode?
    var normalizationChosen: Bool?
  }

  private func save() {
    guard !loading else { return }
    let stored = Stored(
      streamQuality: streamQuality, cellularQuality: cellularQuality, downloadQuality: downloadQuality, downloadOnCellular: downloadOnCellular,
      streamOnCellular: streamOnCellular, autoOpenNowPlaying: autoOpenNowPlaying, normalization: normalizationChosen ? normalization : nil,
      normalizationChosen: normalizationChosen
    )
    if let data = try? JSONEncoder().encode(stored) { defaults.set(data, forKey: "settings") }
  }
}
