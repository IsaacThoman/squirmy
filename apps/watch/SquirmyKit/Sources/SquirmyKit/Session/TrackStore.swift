import Foundation
import Observation

/**
 * Hydrates queue entries into `TrackSummary`s, as client-core's `TrackStore`: summaries are kept
 * by track and album (the album decides the cover), and misses are fetched in batches of up to
 * 500 with `POST /tracks/summaries`. Reading `summary(_:_:)` in a view observes the store, so the
 * row redraws when its summary arrives.
 *
 * Offline, `fallback` answers from what the watch has saved (the offline index's summaries).
 */
@MainActor
@Observable
public final class TrackStore {
  public private(set) var summaries: [String: TrackSummary] = [:]

  @ObservationIgnored private let fetch: @Sendable ([(id: String, albumId: String?)]) async throws -> TrackSummariesResponse
  @ObservationIgnored public var fallback: ((String, String?) -> TrackSummary?)?
  @ObservationIgnored private var missing = Set<String>()
  @ObservationIgnored private var inFlight = Set<String>()
  @ObservationIgnored private var queued: [String: (id: String, albumId: String?)] = [:]
  @ObservationIgnored private var again = Set<String>()
  @ObservationIgnored private var scheduled = false
  @ObservationIgnored private let scheduler: Scheduler
  @ObservationIgnored private let batchDelayMs: Double
  /// Most summaries kept; the least recently added go first.
  @ObservationIgnored private let limit: Int
  @ObservationIgnored private var order: [String] = []

  public init(scheduler: Scheduler = SystemScheduler.shared, batchDelayMs: Double = 10, limit: Int = 3000, fetch: @escaping @Sendable ([(id: String, albumId: String?)]) async throws -> TrackSummariesResponse) {
    self.fetch = fetch
    self.scheduler = scheduler
    self.batchDelayMs = batchDelayMs
    self.limit = limit
  }

  public static func key(_ trackId: String, _ albumId: String?) -> String { "\(trackId)|\(albumId ?? "")" }

  /// The kept summary; a miss is fetched (once) and arrives through observation.
  public func summary(_ trackId: String, _ albumId: String?) -> TrackSummary? {
    let key = Self.key(trackId, albumId)
    if let summary = summaries[key] { return summary }
    if let local = fallback?(trackId, albumId) { return local }
    if !missing.contains(key) && !inFlight.contains(key) && queued[key] == nil { queue(key, (trackId, albumId)) }
    return nil
  }

  public func summary(of entry: QueueEntry) -> TrackSummary? { summary(entry.trackId, entry.albumId) }

  /// The kept summary, without fetching.
  public func peek(_ trackId: String, _ albumId: String?) -> TrackSummary? {
    summaries[Self.key(trackId, albumId)] ?? fallback?(trackId, albumId)
  }

  /// Adds summaries already in hand (an album page, search results).
  public func prime(_ tracks: [TrackSummary]) {
    for track in tracks { store(Self.key(track.id, track.album?.id), track) }
  }

  /// Fetches again, keeping the old summary until the answer comes (an on-demand song gained its album and cover).
  public func refresh(_ trackId: String, _ albumId: String?) {
    let key = Self.key(trackId, albumId)
    missing.remove(key)
    if queued[key] != nil { return }
    if inFlight.contains(key) {
      again.insert(key)
      return
    }
    queue(key, (trackId, albumId))
  }

  /// Refreshes the songs an `invalidate` names (`["track", id]`).
  public func refreshInvalidated(_ keys: [[JSONValue]]) {
    for key in keys where key.count == 2 && key[0].string == "track" {
      guard let trackId = key[1].string else { continue }
      let prefix = Self.key(trackId, nil)
      for stored in Set(summaries.keys).union(missing) where stored.hasPrefix(prefix) {
        let albumId = String(stored.dropFirst(prefix.count))
        refresh(trackId, albumId.isEmpty ? nil : albumId)
      }
    }
  }

  /// Sets a heart on every kept summary of the song.
  public func setLiked(_ trackId: String, _ liked: Bool) {
    for (key, var summary) in summaries where summary.id == trackId && summary.liked != liked {
      summary.liked = liked
      summaries[key] = summary
    }
  }

  /// Applies `changes` patches (hearts, library membership, availability) to kept summaries.
  public func apply(_ changes: EntityChanges) {
    for box in changes.changes {
      switch box.change {
      case .patch(let entity, let id, let fields) where entity == "track":
        for (key, var summary) in summaries where summary.id == id {
          if let liked = fields.liked { summary.liked = liked }
          if let inLibrary = fields.inLibrary { summary.inLibrary = inLibrary }
          if let blocked = fields.blocked { summary.blocked = blocked }
          if let rating = fields.rating { summary.rating = rating }
          summaries[key] = summary
        }
      case .availability(let tracks, _):
        for change in tracks {
          for (key, var summary) in summaries where summary.id == change.id && summary.availability != change.availability {
            summary.availability = change.availability
            summaries[key] = summary
          }
        }
      default: break
      }
    }
  }

  /// What `restore` takes: the most recent summaries, to show the queue at once after a relaunch, offline too.
  public func saved(max count: Int = 500) -> [TrackSummary] {
    order.suffix(count).compactMap { summaries[$0] }
  }

  public func restore(_ tracks: [TrackSummary]) {
    prime(tracks)
  }

  public func clear() {
    summaries = [:]
    order = []
    missing = []
    queued = [:]
    again = []
  }

  private func store(_ key: String, _ summary: TrackSummary) {
    if summaries[key] == nil { order.append(key) } else if summaries[key] == summary { return }
    summaries[key] = summary
    if order.count > limit {
      let drop = order.prefix(order.count - limit)
      for key in drop { summaries[key] = nil }
      order.removeFirst(drop.count)
    }
  }

  private func queue(_ key: String, _ wanted: (id: String, albumId: String?)) {
    queued[key] = wanted
    guard !scheduled else { return }
    scheduled = true
    scheduler.after(batchDelayMs) { [weak self] in self?.flush() }
  }

  private func flush() {
    scheduled = false
    let wanted = Array(queued)
    queued = [:]
    for start in stride(from: 0, to: wanted.count, by: 500) {
      fetchBatch(Array(wanted[start..<min(wanted.count, start + 500)]))
    }
  }

  private func fetchBatch(_ batch: [(key: String, value: (id: String, albumId: String?))]) {
    for item in batch { inFlight.insert(item.key) }
    let request = batch.map { $0.value }
    let fetch = self.fetch
    Task { @MainActor [weak self] in
      let response: TrackSummariesResponse?
      do { response = try await fetch(request) } catch { response = nil }
      guard let self else { return }
      for item in batch { self.inFlight.remove(item.key) }
      if let response {
        var answered = Set<String>()
        for (index, track) in response.tracks.enumerated() {
          let requested = index < response.requestedIds.count ? response.requestedIds[index] : track.id
          // Filed under the album asked for, which may differ from the one the server shows it on.
          for item in batch where item.value.id == requested && !answered.contains(item.key) {
            self.store(item.key, track)
            answered.insert(item.key)
          }
        }
        for item in batch where !answered.contains(item.key) { self.missing.insert(item.key) }
      }
      // A failed batch is asked again by the next read of each key.
      for item in batch where self.again.remove(item.key) != nil { self.queue(item.key, item.value) }
    }
  }
}
