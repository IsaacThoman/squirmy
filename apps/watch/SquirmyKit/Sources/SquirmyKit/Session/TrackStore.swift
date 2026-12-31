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
  public private(set) var revision = 0

  private typealias Key = TrackRef
  private struct Miss {
    let serial: Int
    let expiry: Double
    let confirmed: Bool
  }
  @ObservationIgnored private var keysByTrackId: [String: Set<Key>] = [:]
  @ObservationIgnored private var missing: [Key: Miss] = [:]
  @ObservationIgnored private var misses = FIFO<(key: Key, miss: Miss)>()
  @ObservationIgnored private var missSerial = 0
  @ObservationIgnored private var inFlight = Set<Key>()
  @ObservationIgnored private var queued = Set<Key>()
  @ObservationIgnored private var requests = FIFO<Key>()
  @ObservationIgnored private var again = Set<Key>()
  @ObservationIgnored private var scheduled = false
  @ObservationIgnored private var batches = 0
  @ObservationIgnored private var generation = 0
  @ObservationIgnored private let scheduler: Scheduler
  @ObservationIgnored private let batchDelayMs: Double
  @ObservationIgnored private let limit: Int
  @ObservationIgnored private var order = FIFO<Key>()

  public init(scheduler: Scheduler = SystemScheduler.shared, batchDelayMs: Double = 10, limit: Int = 3000, fetch: @escaping @Sendable ([(id: String, albumId: String?)]) async throws -> TrackSummariesResponse) {
    self.fetch = fetch
    self.scheduler = scheduler
    self.batchDelayMs = batchDelayMs
    self.limit = max(0, limit)
  }

  public static func key(_ trackId: String, _ albumId: String?) -> String { "\(trackId)|\(albumId ?? "")" }

  /// The kept summary; a miss is fetched (once) and arrives through observation.
  public func summary(_ trackId: String, _ albumId: String?) -> TrackSummary? {
    let key = Key(trackId: trackId, albumId: albumId)
    if let summary = summaries[key.key] { return summary }
    if let local = fallback?(trackId, albumId) { return local }
    if cachedMiss(key) == nil && !inFlight.contains(key) { queue(key) }
    return nil
  }

  public func summary(of entry: QueueEntry) -> TrackSummary? { summary(entry.trackId, entry.albumId) }

  /// A successful batch omitted this track and its negative cache entry is still fresh.
  public func isConfirmedMissing(_ trackId: String, _ albumId: String?) -> Bool {
    cachedMiss(Key(trackId: trackId, albumId: albumId))?.confirmed == true
  }

  /// The kept summary, without fetching.
  public func peek(_ trackId: String, _ albumId: String?) -> TrackSummary? {
    summaries[Self.key(trackId, albumId)] ?? fallback?(trackId, albumId)
  }

  /// Adds summaries already in hand (an album page, search results).
  public func prime(_ tracks: [TrackSummary]) {
    store(tracks.map { (Key($0), $0) })
  }

  /// Fetches again, keeping the old summary until the answer comes (an on-demand song gained its album and cover).
  public func refresh(_ trackId: String, _ albumId: String?) {
    let key = Key(trackId: trackId, albumId: albumId)
    missing[key] = nil
    if inFlight.contains(key) {
      again.insert(key)
    } else {
      queue(key)
    }
  }

  /// Refreshes the songs an `invalidate` names (`["track", id]`).
  public func refreshInvalidated(_ keys: [[JSONValue]]) {
    for key in keys where key.count == 2 && key[0].string == "track" {
      guard let trackId = key[1].string else { continue }
      for ref in keysByTrackId[trackId] ?? [] { refresh(ref.trackId, ref.albumId) }
    }
  }

  /// Sets a heart on every kept summary of the song.
  public func setLiked(_ trackId: String, _ liked: Bool) {
    patch(trackId) { $0.liked = liked }
  }

  private func patch(_ id: String, _ edit: (inout TrackSummary) -> Void) {
    var updates: [(Key, TrackSummary)] = []
    for key in keysByTrackId[id] ?? [] {
      guard var track = summaries[key.key], track.id == id else { continue }
      edit(&track)
      updates.append((key, track))
    }
    store(updates)
  }

  /// Applies `changes` patches (hearts, library membership, availability) to kept summaries.
  public func apply(_ changes: EntityChanges) {
    for box in changes.changes {
      switch box.change {
      case .patch(let entity, let id, let fields) where entity == "track":
        patch(id) { summary in
          if let liked = fields.liked { summary.liked = liked }
          if let inLibrary = fields.inLibrary { summary.inLibrary = inLibrary }
          if let blocked = fields.blocked { summary.blocked = blocked }
          if let rating = fields.rating { summary.rating = rating }
        }
      case .availability(let tracks, _):
        for change in tracks {
          patch(change.id) { $0.availability = change.availability }
        }
      default: break
      }
    }
  }

  /// What `restore` takes: the most recent summaries, to show the queue at once after a relaunch, offline too.
  public func saved(max count: Int = 500) -> [TrackSummary] {
    order.remaining.suffix(max(0, count)).compactMap { summaries[$0.key] }
  }

  public func restore(_ tracks: [TrackSummary]) {
    prime(tracks)
  }

  public func clear() {
    generation += 1
    summaries = [:]
    revision &+= 1
    keysByTrackId = [:]
    order = FIFO()
    missing = [:]
    misses = FIFO()
    queued = []
    requests = FIFO()
    inFlight = []
    again = []
  }

  private func unindex(_ key: Key, from id: String) {
    keysByTrackId[id]?.remove(key)
    if keysByTrackId[id]?.isEmpty == true { keysByTrackId[id] = nil }
  }

  private func forgetIfUnused(_ key: Key) {
    if missing[key] == nil && !queued.contains(key) && !inFlight.contains(key) && summaries[key.key] == nil {
      unindex(key, from: key.trackId)
    }
  }

  private func store(_ updates: [(Key, TrackSummary)]) {
    guard updates.contains(where: { summaries[$0.0.key] != $0.1 || missing[$0.0] != nil }) else { return }
    // Borrow the observable dictionary once for the entire batch, including FIFO evictions.
    func apply(_ values: inout [String: TrackSummary]) {
      for (key, track) in updates {
        if let old = values[key.key] {
          if old.id != track.id && old.id != key.trackId { unindex(key, from: old.id) }
        } else {
          order.append(key)
        }
        missing[key] = nil
        keysByTrackId[key.trackId, default: []].insert(key)
        if track.id != key.trackId { keysByTrackId[track.id, default: []].insert(key) }
        values[key.key] = track
      }
      while order.count > limit, let key = order.pop() {
        if let old = values.removeValue(forKey: key.key), old.id != key.trackId { unindex(key, from: old.id) }
        if missing[key] == nil && !inFlight.contains(key) && !queued.contains(key) { unindex(key, from: key.trackId) }
      }
    }
    apply(&summaries)
    revision &+= 1
  }

  private func expireMisses() {
    let now = scheduler.now()
    while let first = misses.first, first.miss.expiry <= now || misses.count > max(1, limit) {
      misses.pop()
      if missing[first.key]?.serial == first.miss.serial {
        missing[first.key] = nil
        forgetIfUnused(first.key)
      }
    }
  }

  private func cachedMiss(_ key: Key) -> Miss? {
    expireMisses()
    guard let miss = missing[key] else { return nil }
    // A short transport backoff may expire behind an older, confirmed miss in the FIFO.
    guard miss.expiry <= scheduler.now() else { return miss }
    missing[key] = nil
    forgetIfUnused(key)
    return nil
  }

  private func queue(_ key: Key) {
    guard queued.insert(key).inserted else { return }
    keysByTrackId[key.trackId, default: []].insert(key)
    requests.append(key)
    guard !scheduled, batches < 2 else { return }
    scheduled = true
    scheduler.after(batchDelayMs) { [weak self] in
      self?.scheduled = false
      self?.flush()
    }
  }

  private func flush() {
    while batches < 2, requests.count > 0 {
      var batch: [Key] = []
      while batch.count < 500, let key = requests.pop() {
        queued.remove(key)
        inFlight.insert(key)
        batch.append(key)
      }
      fetchBatch(batch)
    }
  }

  private func fetchBatch(_ batch: [Key]) {
    batches += 1
    let generation = self.generation
    let fetch = self.fetch
    Task { @MainActor [weak self] in
      let response = try? await fetch(batch.map { ($0.trackId, $0.albumId) })
      guard let self else { return }
      defer { self.batches -= 1; self.flush() }
      guard generation == self.generation else { return }
      var answers: [String: ArraySlice<TrackSummary>] = [:]
      if let response {
        for (i, track) in response.tracks.enumerated() {
          let id = response.requestedIds.indices.contains(i) ? response.requestedIds[i] : track.id
          answers[id, default: []].append(track)
        }
      }
      var updates: [(Key, TrackSummary)] = []
      let confirmed = response != nil
      let expiry = self.scheduler.now() + (confirmed ? 60_000 : 5_000)
      for key in batch {
        self.inFlight.remove(key)
        // Prefer an exact album match when multiple contexts for one track were batched;
        // fall back to positional matching for default or redirected albums.
        let matched: TrackSummary?
        if let albumId = key.albumId, let bucket = answers[key.trackId], let matchIndex = bucket.firstIndex(where: { $0.album?.id == albumId }) {
          var remaining = bucket
          matched = remaining.remove(at: matchIndex)
          answers[key.trackId] = remaining
        } else {
          matched = answers[key.trackId]?.popFirst()
        }
        if let track = matched {
          updates.append((key, track))
        } else {
          self.missSerial &+= 1
          let miss = Miss(serial: self.missSerial, expiry: expiry, confirmed: confirmed)
          self.missing[key] = miss
          self.misses.append((key, miss))
        }
        if self.again.remove(key) != nil { self.queue(key) }
      }
      self.expireMisses()
      self.store(updates)
    }
  }
}
