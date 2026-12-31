import Foundation

/// Leave room for the index to be written atomically and reserve the rest of active transfers.
public func downloadFits(bytes: Int64, free: Int64, incoming: [Int64]) -> Bool {
  guard free >= 16_000_000, bytes >= 0 else { return false }
  var available = free - 16_000_000
  for remaining in incoming {
    guard max(0, remaining) <= available else { return false }
    available -= max(0, remaining)
  }
  return bytes <= available
}

/// A download that would not fit, said before it starts (`DownloadService.add`).
public struct DownloadWontFit: Error, Equatable, Sendable {
  /// About how much the songs still to fetch take.
  public var needed: Int64
  /// What the watch has free.
  public var free: Int64

  public init(needed: Int64, free: Int64) {
    self.needed = needed
    self.free = free
  }
}

/**
 * About how many bytes `durationMs` of music takes at `quality`, to warn before a download that
 * would not fit. High is AAC at 256 kbps and Data Saver MP3 at 192; an original is lossless
 * for the most part, which the server sends as it is (about 800 kbps is the usual FLAC).
 */
public func estimatedDownloadBytes(durationMs: Int, quality: StreamQuality) -> Int64 {
  let bytesPerSecond: Double = switch quality {
  case .dataSaver: 24_000
  case .high: 32_000
  case .original: 100_000
  }
  return Int64(Double(max(0, durationMs)) / 1000 * bytesPerSecond)
}

extension OfflineIndex {
  /**
   * About how many more bytes downloading `collection` takes: its songs not saved yet, each once
   * (a playlist may hold one twice), leaving out those already coming (`inFlight`, by
   * `TrackRef.key`), which `downloadFits` already counts as incoming.
   */
  public func estimatedBytesToFetch(_ collection: DownloadCollection, durationsMs: [String: Int], quality: StreamQuality, inFlight: Set<String>) -> Int64 {
    var seen = Set<String>()
    return collection.tracks.reduce(Int64(0)) { total, ref in
      // Match nextToDownload. Playback can use another album's file, but this transfer still needs space.
      guard seen.insert(ref.key).inserted, !inFlight.contains(ref.key), files[ref.key] == nil else { return total }
      return total + estimatedDownloadBytes(durationMs: durationsMs[ref.trackId] ?? 0, quality: quality)
    }
  }
}

public enum DownloadPauseReason: Equatable, Sendable {
  case offline, cellular, storage

  /// URLSession enforces the same cellular choice on the background file request.
  public static func network(online: Bool, cellular: Bool, allowsCellular: Bool) -> Self? {
    if !online { return .offline }
    if cellular && !allowsCellular { return .cellular }
    return nil
  }
}

/**
 * What the watch holds for offline listening, and what it still has to fetch: pure state the
 * downloads service persists and drives. A collection (an album, a playlist, Liked Songs, a mix,
 * one song) lists the songs it needs; a song's file is kept while any collection needs it, so an
 * album and a playlist sharing a song store it once.
 *
 * Every change returns or leaves a plan the service carries out: songs to fetch
 * (`nextToDownload`) and files to delete (the `deleted` a removal returns).
 */
public enum DownloadKind: String, Codable, Sendable, CaseIterable {
  case album, playlist, liked, mix, track
}

/// A song as a collection holds it: the recording, and the album it is heard from (which picks its file and cover).
public struct TrackRef: Codable, Sendable, Hashable {
  public var trackId: String
  public var albumId: String?

  public init(trackId: String, albumId: String?) {
    self.trackId = trackId
    self.albumId = albumId
  }

  public init(_ track: TrackSummary) {
    self.init(trackId: track.id, albumId: track.album?.id)
  }

  public var key: String { "\(trackId)|\(albumId ?? "")" }
}

public struct DownloadCollection: Codable, Sendable, Hashable, Identifiable {
  public var kind: DownloadKind
  /// The album, playlist, mix or track id; `likedSongsId` for Liked Songs.
  public var entityId: String
  public var title: String
  public var subtitle: String?
  public var artwork: Artwork?
  /// In the collection's order.
  public var tracks: [TrackRef]
  public var addedAt: Date
  /// When its song list was last read from the server.
  public var syncedAt: Date?
  /// Cache keys of the pages pinned for it (its album or playlist page).
  public var pinnedKeys: [String]
  /// Why the server would not give its song list, for one asked for and not read yet.
  public var listError: String?

  /// Asked for (by the iPhone), its song list not read yet: the watch reads it when it can.
  public var isAwaitingList: Bool { syncedAt == nil && tracks.isEmpty }

  public var id: String { Self.id(kind, entityId) }
  public static func id(_ kind: DownloadKind, _ entityId: String) -> String { "\(kind.rawValue):\(entityId)" }

  public init(kind: DownloadKind, entityId: String, title: String, subtitle: String? = nil, artwork: Artwork? = nil, tracks: [TrackRef] = [], addedAt: Date = Date(), syncedAt: Date? = nil, pinnedKeys: [String] = []) {
    self.kind = kind
    self.entityId = entityId
    self.title = title
    self.subtitle = subtitle
    self.artwork = artwork
    self.tracks = tracks
    self.addedAt = addedAt
    self.syncedAt = syncedAt
    self.pinnedKeys = pinnedKeys
  }
}

/// A song saved on the watch, with the playback descriptor it was fetched by (its signed URL dropped).
public struct DownloadedFile: Codable, Sendable, Hashable {
  public var ref: TrackRef
  /// Relative to the account's downloads folder.
  public var fileName: String
  public var bytes: Int64
  public var savedAt: Date
  /// What the server said of the file: codec, duration, loudness, gapless trims.
  public var source: PlaybackDescriptor

  public init(ref: TrackRef, fileName: String, bytes: Int64, descriptor: PlaybackDescriptor, savedAt: Date = Date()) {
    self.ref = ref
    self.fileName = fileName
    self.bytes = bytes
    self.savedAt = savedAt
    var source = descriptor
    source.url = ""
    self.source = source
  }

  /// A descriptor that plays the saved file: what the session client resolves an entry to offline. It never expires.
  public func descriptor(fileURL: URL) -> PlaybackDescriptor {
    var descriptor = source
    descriptor.url = fileURL.absoluteString
    descriptor.expiresAt = "9999-12-31T00:00:00.000Z"
    return descriptor
  }
}

public enum TrackDownloadState: Codable, Sendable, Hashable {
  case queued
  case downloading(received: Int64, expected: Int64?)
  /// Failed for now; tried again at `retryAt`.
  case failed(message: String, attempts: Int, retryAt: Date)
  /// The server will not serve it (gone, blocked, explicit, not on the server): not tried again until the next sync.
  case unavailable(message: String)
}

/// The state the phone and the Downloads screen show for a collection.
public enum CollectionDownloadState: String, Codable, Sendable {
  case queued, downloading, done, failed
}

public struct CollectionProgress: Sendable, Hashable {
  public var done: Int
  public var total: Int
  /// Bytes of its songs on the watch.
  public var bytes: Int64
  public var state: CollectionDownloadState
  /// Songs the server would not serve.
  public var unavailable: Int
  /// 0–1 counting the bytes of songs in flight.
  public var fraction: Double
}

private struct DownloadTotals {
  var total = 0
  var done = 0
  var bytes: Int64 = 0
  var unavailable = 0
  var failed = 0
  var downloading = 0
  var partial = 0.0

  mutating func count(file: DownloadedFile?, pending: TrackDownloadState?, by delta: Int) {
    total += delta
    if let file {
      done += delta
      bytes += Int64(delta) * file.bytes
      return
    }
    switch pending {
    case .downloading(let received, let expected):
      downloading += delta
      if downloading <= 0 {
        downloading = 0
        partial = 0
      } else if let expected, expected > 0 {
        partial += Double(delta) * min(1, max(0, Double(received) / Double(expected)))
      }
    case .failed: failed += delta
    case .unavailable: unavailable += delta
    default: break
    }
  }

  var progress: CollectionProgress {
    let state: CollectionDownloadState =
      done + unavailable == total ? (done == 0 && total > 0 ? .failed : .done)
      : downloading > 0 ? .downloading
      : failed > 0 && failed + done + unavailable == total ? .failed
      : done > 0 ? .downloading : .queued
    let fraction = total == 0 ? 1 : min(1, max(0, (Double(done) + (downloading == 0 ? 0 : partial)) / Double(total)))
    return CollectionProgress(done: done, total: total, bytes: bytes, state: state, unavailable: unavailable, fraction: fraction)
  }
}

/// Leaves follow collection order. Each subtree records its earliest eligible download, so
/// completed tracks and whole ranges of future retries can be skipped in a batch query.
private struct DownloadSchedule {
  var tracks: [TrackRef] = []
  var positions: [String: Int] = [:]
  var dates: [Double] = []
  var capacity = 1

  init() {}

  init(collections: [String: DownloadCollection], order: [String], pending: [String: TrackDownloadState]) {
    for id in order.reversed() {
      for track in collections[id]?.tracks ?? [] where positions[track.key] == nil {
        positions[track.key] = tracks.count
        tracks.append(track)
      }
    }
    while capacity < tracks.count { capacity *= 2 }
    dates = Array(repeating: .infinity, count: 2 * capacity)
    for (key, position) in positions { dates[capacity + position] = Self.due(pending[key]) }
    for i in (1..<capacity).reversed() { dates[i] = min(dates[2 * i], dates[2 * i + 1]) }
  }

  private static func due(_ state: TrackDownloadState?) -> Double {
    switch state {
    case .queued: -.infinity
    case .failed(_, _, let date): date.timeIntervalSinceReferenceDate
    default: .infinity
    }
  }

  mutating func update(_ key: String, _ state: TrackDownloadState?) {
    guard let position = positions[key] else { return }
    var i = capacity + position
    var date = Self.due(state)
    while dates[i] != date {
      dates[i] = date
      if i == 1 { break }
      i /= 2
      date = min(dates[i * 2], dates[i * 2 + 1])
    }
  }

  func next(_ now: Date, limit: Int, excluding: Set<String>) -> [TrackRef] {
    guard limit > 0, !tracks.isEmpty else { return [] }
    var result: [TrackRef] = []
    func visit(_ i: Int) {
      guard result.count < limit, dates[i] <= now.timeIntervalSinceReferenceDate else { return }
      if i >= capacity {
        let track = tracks[i - capacity]
        if !excluding.contains(track.key) { result.append(track) }
      } else {
        visit(2 * i)
        visit(2 * i + 1)
      }
    }
    visit(1)
    return result
  }
}

public struct OfflineIndex: Codable, Sendable, Equatable {
  public private(set) var collections: [String: DownloadCollection] = [:]
  /// Collection ids, most recently added first.
  public private(set) var order: [String] = []
  /// By `TrackRef.key`.
  public private(set) var files: [String: DownloadedFile] = [:]
  /// Songs needed and not saved yet, by `TrackRef.key`.
  public private(set) var pending: [String: TrackDownloadState] = [:]
  /// What is known of each needed song (title, artist, cover), by `TrackRef.key`.
  public private(set) var summaries: [String: TrackSummary] = [:]
  private var retryCounts: [String: Int]?

  private var filesByTrackId: [String: [String]] = [:]
  private var owners: [String: Set<String>] = [:]
  private var totals: [String: DownloadTotals] = [:]
  private var schedule = DownloadSchedule()
  public private(set) var totalBytes: Int64 = 0

  private enum CodingKeys: CodingKey { case collections, order, files, pending, summaries, retryCounts }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    collections = try c.decode([String: DownloadCollection].self, forKey: .collections)
    order = try c.decode([String].self, forKey: .order)
    files = try c.decode([String: DownloadedFile].self, forKey: .files)
    pending = try c.decode([String: TrackDownloadState].self, forKey: .pending)
    summaries = try c.decode([String: TrackSummary].self, forKey: .summaries)
    retryCounts = try c.decodeIfPresent([String: Int].self, forKey: .retryCounts)
    for (key, file) in files {
      filesByTrackId[file.ref.trackId, default: []].append(key)
      totalBytes += file.bytes
    }
    for collection in collections.values { addMembership(collection) }
    rebuildSchedule()
  }

  public static func == (lhs: Self, rhs: Self) -> Bool {
    lhs.collections == rhs.collections && lhs.order == rhs.order && lhs.files == rhs.files
      && lhs.pending == rhs.pending && lhs.summaries == rhs.summaries && lhs.retryCounts == rhs.retryCounts
  }

  public static let maxAttempts = 6

  public init() {}

  // MARK: Reading

  public var orderedCollections: [DownloadCollection] { order.compactMap { collections[$0] } }

  public func collection(_ kind: DownloadKind, _ entityId: String) -> DownloadCollection? {
    collections[DownloadCollection.id(kind, entityId)]
  }

  public func isDownloaded(_ kind: DownloadKind, _ entityId: String) -> Bool {
    collection(kind, entityId) != nil
  }

  /// The saved file for a song: for its album when known, else any copy of the recording.
  public func file(trackId: String, albumId: String?) -> DownloadedFile? {
    if let file = files[TrackRef(trackId: trackId, albumId: albumId).key] { return file }
    return filesByTrackId[trackId]?.last.flatMap { files[$0] }
  }

  public func summary(_ ref: TrackRef) -> TrackSummary? { summaries[ref.key] }

  /// Later pages can leave the response cache. The download keeps every saved song in like order.
  public var downloadedLikedSongs: [TrackSummary]? {
    guard let liked = collection(.liked, likedSongsId), !liked.isAwaitingList else { return nil }
    var seen = Set<String>()
    return liked.tracks.compactMap { ref in
      guard files[ref.key] != nil, let song = summaries[ref.key], seen.insert(song.id).inserted else { return nil }
      return song
    }
  }

  /// Every saved song with its summary, in the order the collections list them, each once.
  public var downloadedTracks: [TrackSummary] {
    var seen = Set<String>()
    var list: [TrackSummary] = []
    for collection in orderedCollections {
      for ref in collection.tracks where files[ref.key] != nil && !seen.contains(ref.key) {
        seen.insert(ref.key)
        if let summary = summaries[ref.key] { list.append(summary) }
      }
    }
    return list
  }

  /// The collections whose song lists are still to be read.
  public var awaitingList: [DownloadCollection] {
    orderedCollections.reversed().filter { $0.isAwaitingList && $0.listError == nil }
  }

  public func progress(of collectionId: String) -> CollectionProgress? {
    progress(of: collectionId, activeTransfers: [:])
  }

  /// Overlays byte updates held by the download service without changing the saved manifest.
  public func progress(of collectionId: String, activeTransfers: [String: TrackDownloadState]) -> CollectionProgress? {
    guard let collection = collections[collectionId] else { return nil }
    if collection.isAwaitingList {
      return CollectionProgress(done: 0, total: 0, bytes: 0, state: collection.listError == nil ? .queued : .failed, unavailable: 0, fraction: 0)
    }
    var sum = totals[collectionId] ?? DownloadTotals()
    for (key, transfer) in activeTransfers where owners[key]?.contains(collectionId) == true && files[key] == nil {
      sum.count(file: nil, pending: pending[key], by: -1)
      sum.count(file: nil, pending: transfer, by: 1)
    }
    return sum.progress
  }

  // MARK: Planning

  /**
   * Adds a collection or replaces its song list (a sync), and returns the file names no
   * collection needs any more, for the service to delete.
   */
  @discardableResult
  public mutating func put(_ collection: DownloadCollection, summaries known: [TrackSummary] = []) -> [String] {
    var collection = collection
    // A song listed twice is fetched once.
    var seen = Set<String>()
    collection.tracks = collection.tracks.filter { seen.insert($0.key).inserted }
    let previous = collections[collection.id]
    if let existing = previous {
      removeMembership(existing)
      collection.addedAt = existing.addedAt
    } else {
      order.insert(collection.id, at: 0)
    }
    collections[collection.id] = collection
    for summary in known where seen.contains(TrackRef(summary).key) { summaries[TrackRef(summary).key] = summary }
    for ref in collection.tracks where files[ref.key] == nil {
      switch pending[ref.key] {
      case nil: setPending(.queued, for: ref.key)
      // A sync gives songs the server refused another chance.
      case .unavailable?:
        retryCounts?[ref.key] = nil
        setPending(.queued, for: ref.key)
      default: break
      }
    }
    addMembership(collection)
    rebuildSchedule()
    return collectGarbage(previous)
  }

  /**
   * Keeps a collection asked for before its song list can be read (a request from the iPhone that
   * arrived offline, say), so it is not lost: it shows as waiting until `put` brings the list.
   * One already held is left as it is.
   */
  public mutating func request(_ kind: DownloadKind, _ entityId: String, title: String) {
    let id = DownloadCollection.id(kind, entityId)
    if collections[id] != nil {
      collections[id]?.listError = nil
      return
    }
    collections[id] = DownloadCollection(kind: kind, entityId: entityId, title: title)
    order.insert(id, at: 0)
  }

  /// The server will not give a requested collection's songs (gone, or not the user's to see).
  public mutating func refusedList(_ collectionId: String, message: String) {
    guard collections[collectionId]?.isAwaitingList == true else { return }
    collections[collectionId]?.listError = message
  }

  /// Removes a collection; returns the file names to delete.
  @discardableResult
  public mutating func remove(_ kind: DownloadKind, _ entityId: String) -> [String] {
    let id = DownloadCollection.id(kind, entityId)
    guard let removed = collections.removeValue(forKey: id) else { return [] }
    removeMembership(removed)
    order.removeAll { $0 == id }
    rebuildSchedule()
    return collectGarbage(removed)
  }

  /// Removes everything; returns every file name.
  @discardableResult
  public mutating func removeAll() -> [String] {
    let names = files.values.map(\.fileName)
    self = OfflineIndex()
    return names
  }

  /// Songs to start fetching now, in collection order: queued ones, and failed ones whose retry is due; at most `limit`, none of `inFlight`.
  public func nextToDownload(now: Date = Date(), limit: Int, inFlight: Set<String> = []) -> [TrackRef] {
    schedule.next(now, limit: limit, excluding: inFlight)
  }

  /// When the next failed song is due to be tried again.
  public var nextRetry: Date? {
    pending.values.compactMap { if case .failed(_, _, let at) = $0 { at } else { nil } }.min()
  }

  /// Whether anything is left to fetch now or later.
  public var hasWork: Bool {
    !awaitingList.isEmpty || pending.values.contains { if case .unavailable = $0 { false } else { true } }
  }

  // MARK: Progress

  public mutating func started(_ ref: TrackRef, expected: Int64? = nil) {
    guard let state = pending[ref.key] else { return }
    if case .failed(_, let attempts, _) = state {
      if retryCounts == nil { retryCounts = [:] }
      retryCounts?[ref.key] = attempts
    }
    setPending(.downloading(received: 0, expected: expected), for: ref.key)
  }

  public mutating func progressed(_ ref: TrackRef, received: Int64, expected: Int64?) {
    guard pending[ref.key] != nil else { return }
    setPending(.downloading(received: received, expected: expected), for: ref.key)
  }

  /// The file is saved. Returns false when no collection needs it any more (the service deletes it).
  @discardableResult
  public mutating func finished(_ file: DownloadedFile, summary: TrackSummary? = nil) -> Bool {
    let key = file.ref.key
    guard owners[key] != nil else { return false }
    updateTotals(key, by: -1)
    pending[key] = nil
    schedule.update(key, nil)
    retryCounts?[key] = nil
    if let old = files[key] { totalBytes -= old.bytes } else { filesByTrackId[file.ref.trackId, default: []].append(key) }
    files[key] = file
    totalBytes += file.bytes
    updateTotals(key, by: 1)
    if let summary { summaries[key] = summary }
    return true
  }

  /// Fetching failed. A refusal is not tried again until the next sync; anything else backs off and retries.
  public mutating func failed(_ ref: TrackRef, message: String, refusal: Bool, now: Date = Date()) {
    guard let state = pending[ref.key] else { return }
    if case .unavailable = state { return }
    if refusal {
      setPending(.unavailable(message: message), for: ref.key)
      return
    }
    let attempts: Int
    if case .failed(_, let previous, _) = state { attempts = previous + 1 } else { attempts = (retryCounts?[ref.key] ?? 0) + 1 }
    if attempts >= Self.maxAttempts {
      retryCounts?[ref.key] = nil
      setPending(.unavailable(message: message), for: ref.key)
      return
    }
    // 30 s, 1 min, 2 min, 4 min, 8 min.
    let delay = min(30 * 60, 30 * pow(2, Double(attempts - 1)))
    setPending(.failed(message: message, attempts: attempts, retryAt: now.addingTimeInterval(delay)), for: ref.key)
  }

  /// A song that was fetching goes back to the queue (the transfer was cancelled, the app relaunched).
  public mutating func requeue(_ ref: TrackRef) {
    guard case .downloading? = pending[ref.key] else { return }
    setPending(.queued, for: ref.key)
  }

  /// Every song fetching goes back to the queue: on launch, before transfers are matched up again.
  public mutating func requeueAll() {
    for (key, state) in pending { if case .downloading = state { setPending(.queued, for: key) } }
  }

  /// The previous process may have been interrupted between changing a file and writing the index.
  public mutating func requeueMissingFiles(present names: Set<String>) {
    for (key, file) in files where !names.contains(file.fileName) {
      updateTotals(key, by: -1)
      removeFile(key, file)
      guard owners[key] != nil else {
        retryCounts?[key] = nil
        summaries[key] = nil
        continue
      }
      pending[key] = .queued
      updateTotals(key, by: 1)
      schedule.update(key, .queued)
    }
  }

  /// Retries every failed or refused song (and song list) now.
  public mutating func retryFailed() {
    retryCounts = nil
    for id in collections.keys { collections[id]?.listError = nil }
    for (key, state) in pending {
      switch state {
      case .failed, .unavailable: setPending(.queued, for: key)
      default: break
      }
    }
  }

  public mutating func setSummaries(_ list: [TrackSummary]) {
    for summary in list where owners[TrackRef(summary).key] != nil { summaries[TrackRef(summary).key] = summary }
  }

  // MARK: Private

  private mutating func setPending(_ state: TrackDownloadState, for key: String) {
    updateTotals(key, by: -1)
    pending[key] = state
    updateTotals(key, by: 1)
    schedule.update(key, state)
  }

  private mutating func updateTotals(_ key: String, by delta: Int) {
    guard let ids = owners[key] else { return }
    for id in ids { totals[id]?.count(file: files[key], pending: pending[key], by: delta) }
  }

  private mutating func addMembership(_ collection: DownloadCollection) {
    var sum = DownloadTotals()
    for track in collection.tracks {
      let key = track.key
      if owners[key, default: []].insert(collection.id).inserted {
        sum.count(file: files[key], pending: pending[key], by: 1)
      }
    }
    totals[collection.id] = sum
  }

  private mutating func removeMembership(_ collection: DownloadCollection) {
    for track in collection.tracks {
      let key = track.key
      owners[key]?.remove(collection.id)
      if owners[key]?.isEmpty == true { owners[key] = nil }
    }
    totals[collection.id] = nil
  }

  private mutating func rebuildSchedule() {
    schedule = DownloadSchedule(collections: collections, order: order, pending: pending)
  }

  private mutating func removeFile(_ key: String, _ file: DownloadedFile) {
    files[key] = nil
    totalBytes -= file.bytes
    filesByTrackId[file.ref.trackId]?.removeAll { $0 == key }
    if filesByTrackId[file.ref.trackId]?.isEmpty == true { filesByTrackId[file.ref.trackId] = nil }
  }

  private mutating func collectGarbage(_ previous: DownloadCollection?) -> [String] {
    var deleted: [String] = []
    for track in previous?.tracks ?? [] where owners[track.key] == nil {
      let key = track.key
      if let file = files[key] {
        removeFile(key, file)
        deleted.append(file.fileName)
      }
      pending[key] = nil
      retryCounts?[key] = nil
      summaries[key] = nil
    }
    return deleted.sorted()
  }
}
