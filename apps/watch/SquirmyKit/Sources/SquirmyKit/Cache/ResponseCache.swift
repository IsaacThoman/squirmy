import CryptoKit
import Darwin
import Foundation

/**
 * Answers of the API kept on disk per account, for stale-while-revalidate: a screen shows what
 * it showed last time at once, then the fresh answer when it comes, and offline it shows the
 * last answer however old. Entries a download needs (its album or playlist page) are pinned and
 * survive pruning.
 *
 * One file per answer, named by a hash of the endpoint's path and query; its modification date
 * is when it was saved. `invalidate` backdates entries rather than deleting them, so they still
 * serve offline but are fetched again online.
 */
public actor ResponseStore {
  public struct Entry: Sendable {
    public var data: Data
    public var savedAt: Date
    public var etag: String?
  }

  // Keep the key and validator on the body itself. Atomic replacement drops its old validator,
  // and adding an answer never requires serializing a directory-wide key index.
  private struct Metadata: Codable {
    var key: String
    var etag: String?
    static let attribute = "com.squirmy.response"

    static func read(_ url: URL) -> Self? {
      let size = getxattr(url.path, attribute, nil, 0, 0, 0)
      guard size > 0 else { return nil }
      var data = Data(count: size)
      let count = data.withUnsafeMutableBytes { getxattr(url.path, attribute, $0.baseAddress, size, 0, 0) }
      return count == size ? try? JSONDecoder().decode(Self.self, from: data) : nil
    }

    func write(_ url: URL) {
      guard let data = try? JSONEncoder().encode(self) else { return }
      _ = data.withUnsafeBytes { setxattr(url.path, Self.attribute, $0.baseAddress, $0.count, 0, 0) }
    }
  }

  private struct File {
    var key: String?
    var bytes: Int
    var date: Date
    var etag: String?
  }

  private let directory: URL
  private let fileManager = FileManager.default
  private var memory: [String: Entry] = [:]
  private var order: [String] = []
  private(set) var memoryBytes = 0
  private let memoryByteLimit: Int
  private var pinned: Set<String> = []
  private var files: [String: File] = [:]
  private var diskBytes = 0
  private var metadataBytes = 0
  private var pinnedBytes = 0
  private var indexed = false
  private(set) var clearGeneration: UInt64 = 0
  public let diskLimit: Int

  fileprivate enum RefreshError: Error {
    case invalidated
  }

  public init(directory: URL, diskLimit: Int = 40_000_000) {
    self.init(directory: directory, diskLimit: diskLimit, memoryByteLimit: 4 * 1024 * 1024)
  }

  init(directory: URL, diskLimit: Int, memoryByteLimit: Int) {
    self.directory = directory
    self.diskLimit = max(0, diskLimit)
    self.memoryByteLimit = max(0, memoryByteLimit)
  }

  private func indexFiles() {
    guard !indexed else { return }
    indexed = true
    try? fileManager.createDirectory(at: directory, withIntermediateDirectories: true)
    pinned = (try? JSONDecoder().decode(Set<String>.self, from: Data(contentsOf: directory.appendingPathComponent("pinned.json")))) ?? []
    let legacy = (try? JSONDecoder().decode([String: String].self, from: Data(contentsOf: directory.appendingPathComponent("keys.json")))) ?? [:]
    let attributes: Set<URLResourceKey> = [.fileSizeKey, .contentModificationDateKey]
    let urls = (try? fileManager.contentsOfDirectory(at: directory, includingPropertiesForKeys: Array(attributes))) ?? []
    for url in urls {
      let values = try? url.resourceValues(forKeys: attributes)
      guard url.lastPathComponent.count == 69 && url.pathExtension == "json" else {
        let size = values?.fileSize ?? 0
        metadataBytes += size
        if url.lastPathComponent == "pinned.json" { pinnedBytes = size }
        continue
      }
      let metadata = Metadata.read(url)
      let name = url.lastPathComponent
      let file = File(key: metadata?.key ?? legacy[name], bytes: values?.fileSize ?? 0, date: values?.contentModificationDate ?? .distantPast, etag: metadata?.etag)
      files[name] = file
      diskBytes += file.bytes
    }
    if diskBytes > diskLimit { prune(limit: diskLimit - diskLimit / 20) }
  }

  public func get(_ key: String) -> Entry? {
    get(key, name: Self.name(key))
  }

  private func get(_ key: String, name: String) -> Entry? {
    indexFiles()
    if let entry = memory[key] {
      touch(key)
      return entry
    }
    guard let file = files[name], let data = try? Data(contentsOf: directory.appendingPathComponent(name)) else { return nil }
    let entry = Entry(data: data, savedAt: file.date, etag: file.etag)
    remember(key, entry)
    return entry
  }

  public func put(_ key: String, _ data: Data, pin: Bool = false) {
    cancelRefresh(key)
    put(key, name: Self.name(key), Entry(data: data, savedAt: Date(), etag: nil), pin: pin)
  }

  private func put(_ key: String, name: String, _ entry: Entry, pin: Bool) {
    indexFiles()
    if pin { setPinned(key, true) }
    remember(key, entry)
    let url = directory.appendingPathComponent(name)
    do { try entry.data.write(to: url, options: .atomic) } catch { return }
    Metadata(key: key, etag: entry.etag).write(url)
    diskBytes += entry.data.count - (files[name]?.bytes ?? 0)
    files[name] = File(key: key, bytes: entry.data.count, date: entry.savedAt, etag: entry.etag)
    if diskBytes > diskLimit { prune(limit: diskLimit - diskLimit / 20) }
  }

  public func setPinned(_ key: String, _ pin: Bool) {
    indexFiles()
    guard pinned.contains(key) != pin else { return }
    if pin { pinned.insert(key) } else { pinned.remove(key) }
    savePinned()
    if !pin && diskBytes > diskLimit { prune(limit: diskLimit) }
  }

  public func isPinned(_ key: String) -> Bool { indexFiles(); return pinned.contains(key) }

  public func invalidate(prefixes: [String]) {
    indexFiles()
    // Discard nested prefixes. A binary search then suffices even for a large changes event.
    var roots: [String] = []
    for prefix in prefixes.sorted() where roots.last.map({ !prefix.hasPrefix($0) }) ?? true { roots.append(prefix) }
    guard !roots.isEmpty else { return }
    func matches(_ key: String) -> Bool {
      var lo = 0, hi = roots.count
      while lo < hi {
        let mid = (lo + hi) / 2
        if roots[mid] <= key { lo = mid + 1 } else { hi = mid }
      }
      return lo > 0 && key.hasPrefix(roots[lo - 1])
    }
    for key in flights.keys where matches(key) { cancelRefresh(key, invalidated: true) }
    for key in memory.keys where matches(key) { memory[key]?.savedAt = .distantPast }
    let changed = files.compactMap { name, file in file.key.map(matches) == true && file.date != .distantPast ? name : nil }
    for name in changed {
      files[name]?.date = .distantPast
      try? fileManager.setAttributes([.modificationDate: Date.distantPast], ofItemAtPath: directory.appendingPathComponent(name).path)
    }
  }

  public func remove(_ key: String) {
    indexFiles()
    cancelRefresh(key)
    forget(key)
    removeFile(Self.name(key))
    if pinned.remove(key) != nil { savePinned() }
  }

  private func removeFile(_ name: String) {
    guard let file = files[name] else { return }
    let url = directory.appendingPathComponent(name)
    do { try fileManager.removeItem(at: url) } catch where fileManager.fileExists(atPath: url.path) { return } catch {}
    files[name] = nil
    diskBytes -= file.bytes
    if let key = file.key { forget(key) }
  }

  /// Settings clears cached pages. Keep downloaded pages, including requests still pinning them.
  public func clearUnpinned() {
    indexFiles()
    for (key, flight) in flights where !pinned.contains(key) && !flight.waiters.values.contains(where: \.pin) {
      cancelRefresh(key)
    }
    for key in memory.keys where !pinned.contains(key) { forget(key) }
    let retained = Set(pinned.map(Self.name))
    for name in files.keys where !retained.contains(name) { removeFile(name) }
  }

  public func clear() {
    clearGeneration &+= 1
    for key in flights.keys { cancelRefresh(key) }
    memory = [:]
    order = []
    memoryBytes = 0
    pinned = []
    files = [:]
    diskBytes = 0
    metadataBytes = 0
    pinnedBytes = 0
    try? fileManager.removeItem(at: directory)
    try? fileManager.createDirectory(at: directory, withIntermediateDirectories: true)
    indexed = true
  }

  @discardableResult public func prune() -> Int { prune(limit: diskLimit) }

  @discardableResult public func prune(limit: Int) -> Int {
    indexFiles()
    guard diskBytes > limit else { return diskBytes }
    let retained = Set(pinned.map(Self.name))
    let candidates = files.filter { !retained.contains($0.key) }.sorted { $0.value.date < $1.value.date }
    for (name, _) in candidates {
      if diskBytes <= limit { break }
      removeFile(name)
    }
    return diskBytes
  }

  public func size() -> Int { indexFiles(); return diskBytes + metadataBytes }

  private func forget(_ key: String) {
    memoryBytes -= memory.removeValue(forKey: key)?.data.count ?? 0
    order.removeAll { $0 == key }
  }

  private func remember(_ key: String, _ entry: Entry) {
    forget(key)
    guard entry.data.count <= memoryByteLimit else { return }
    memoryBytes += entry.data.count
    memory[key] = entry
    order.append(key)
    while memoryBytes > memoryByteLimit || order.count > 64 { forget(order[0]) }
  }

  private func touch(_ key: String) {
    order.removeAll { $0 == key }
    order.append(key)
  }

  private static let hex = Array("0123456789abcdef".utf8)
  private static func name(_ key: String) -> String {
    var bytes: [UInt8] = []
    bytes.reserveCapacity(69)
    for byte in SHA256.hash(data: Data(key.utf8)) {
      bytes.append(hex[Int(byte >> 4)])
      bytes.append(hex[Int(byte & 15)])
    }
    bytes.append(contentsOf: ".json".utf8)
    return String(decoding: bytes, as: UTF8.self)
  }

  private func savePinned() {
    do {
      let data = try JSONEncoder().encode(pinned)
      try data.write(to: directory.appendingPathComponent("pinned.json"), options: .atomic)
      metadataBytes += data.count - pinnedBytes
      pinnedBytes = data.count
    } catch { return }
  }

  private struct Answer: Sendable {
    let entry: Entry
    let decoded: any Sendable
  }
  private struct Waiter {
    let continuation: CheckedContinuation<Answer, Error>
    let pin: Bool
    let reportInvalidation: Bool
  }
  private final class Flight {
    var waiters: [UUID: Waiter] = [:]
    var task: Task<Void, Never>?
  }
  private var flights: [String: Flight] = [:]

  func waiterCount(for key: String) -> Int { flights[key]?.waiters.count ?? 0 }

  func refresh<T>(_ endpoint: Endpoint<T>, api: APIClient, pin: Bool, playbackGeneration: UInt64? = nil) async throws -> T {
    let key = endpoint.cacheKey
    let id = UUID()
    let answer: Answer = try await withTaskCancellationHandler {
      try Task.checkCancellation()
      return try await withCheckedThrowingContinuation { continuation in
        // A clear can run between reading a stale page and requesting its refresh.
        // Check on the store actor before joining or starting work that could refill it.
        if let playbackGeneration, playbackGeneration != clearGeneration {
          continuation.resume(throwing: CancellationError())
          return
        }
        let waiter = Waiter(continuation: continuation, pin: pin, reportInvalidation: playbackGeneration != nil)
        if let flight = flights[key] { flight.waiters[id] = waiter; return }
        let flight = Flight()
        flights[key] = flight
        flight.waiters[id] = waiter
        let name = Self.name(key)
        let previous = get(key, name: name)
        flight.task = Task {
          do {
            let initial = try await api.response(endpoint, ifNoneMatch: previous?.etag)
            let response: APIClient.Response
            let data: Data
            let value: T
            if initial.notModified, let previous {
              do {
                value = try await api.decodeResponse(T.self, from: previous.data)
                response = initial
                data = previous.data
              } catch {
                // Cached bytes failed to decode (corrupted or schema changed): refetch without ETag.
                let fresh = try await api.response(endpoint, ifNoneMatch: nil)
                value = try await api.decodeResponse(T.self, from: fresh.data)
                response = fresh
                data = fresh.data
              }
            } else {
              response = initial
              data = initial.data
              // Validate before replacing a good offline copy. The flight identity is its generation.
              value = try await api.decodeResponse(T.self, from: data)
            }
            guard flights[key] === flight else { return }
            let entry = Entry(data: data, savedAt: Date(), etag: response.etag)
            let pin = flight.waiters.values.contains(where: \.pin)
            if response.notModified, let validator = previous?.etag {
              renew(key, name: name, validating: validator, entry: entry, pin: pin)
            } else {
              put(key, name: name, entry, pin: pin)
            }
            finish(key, flight, .success(Answer(entry: entry, decoded: value)))
          } catch {
            if flights[key] === flight { finish(key, flight, .failure(error)) }
          }
        }
      }
    } onCancel: {
      Task { await self.cancelWaiter(key, id: id) }
    }
    try Task.checkCancellation()
    if let value = answer.decoded as? T { return value }
    return try await api.decodeResponse(T.self, from: answer.entry.data)
  }

  private func renew(_ key: String, name: String, validating validator: String, entry: Entry, pin: Bool) {
    let url = directory.appendingPathComponent(name)
    // A failed atomic write can leave newer validated bytes in memory than on disk.
    guard files[name] != nil, Metadata.read(url)?.etag == validator else { return put(key, name: name, entry, pin: pin) }
    if pin { setPinned(key, true) }
    if validator != entry.etag { Metadata(key: key, etag: entry.etag).write(url) }
    try? fileManager.setAttributes([.modificationDate: entry.savedAt], ofItemAtPath: url.path)
    files[name]?.date = entry.savedAt
    files[name]?.etag = entry.etag
    remember(key, entry)
  }

  private func finish(_ key: String, _ flight: Flight, _ result: Result<Answer, Error>) {
    flights[key] = nil
    for waiter in flight.waiters.values { waiter.continuation.resume(with: result) }
    flight.waiters = [:]
  }

  private func cancelWaiter(_ key: String, id: UUID) {
    guard let flight = flights[key], let waiter = flight.waiters.removeValue(forKey: id) else { return }
    waiter.continuation.resume(throwing: CancellationError())
    if flight.waiters.isEmpty { cancelRefresh(key) }
  }

  private func cancelRefresh(_ key: String, invalidated: Bool = false) {
    guard let flight = flights[key] else { return }
    flight.task?.cancel()
    flights[key] = nil
    let waiters = flight.waiters.values
    flight.waiters = [:]
    for waiter in waiters {
      let error: Error = invalidated && waiter.reportInvalidation ? RefreshError.invalidated : CancellationError()
      waiter.continuation.resume(throwing: error)
    }
  }
}

/// A value with where it came from.
public struct Cached<Value: Sendable>: Sendable {
  public var value: Value
  public var savedAt: Date
  /// Fetched just now, not read from disk.
  public var isFresh: Bool
}

/**
 * The API through the response store. `load` is the stale-while-revalidate read screens use;
 * `fetch` always asks the server and keeps the answer.
 */
public final class ResponseCache: Sendable {
  public let api: APIClient
  public let store: ResponseStore

  public init(api: APIClient, store: ResponseStore) {
    self.api = api
    self.store = store
  }

  /// The answer kept on disk, however old.
  public func cached<T>(_ endpoint: Endpoint<T>) async -> Cached<T>? {
    guard let entry = await store.get(endpoint.cacheKey), let value = try? api.decode(T.self, from: entry.data) else { return nil }
    return Cached(value: value, savedAt: entry.savedAt, isFresh: false)
  }

  /// Asks the server and keeps the answer (pinned for a download's pages).
  @discardableResult
  public func fetch<T>(_ endpoint: Endpoint<T>, pin: Bool = false) async throws -> T {
    if endpoint.isCacheable { return try await store.refresh(endpoint, api: api, pin: pin) }
    return try await api.call(endpoint)
  }

  /**
   * The kept answer first (when there is one), then the server's when the kept one is older than
   * `maxAge` or `refresh` is set. Throws only when there is nothing to show: a failed refresh
   * after a kept answer ends the stream quietly, and the screen keeps the old one.
   */
  public func load<T>(_ endpoint: Endpoint<T>, maxAge: TimeInterval = 60, refresh: Bool = false) -> AsyncThrowingStream<Cached<T>, Error> {
    AsyncThrowingStream { continuation in
      let task = Task {
        let kept = await cached(endpoint)
        if let kept { continuation.yield(kept) }
        if let kept, !refresh {
          let age = Date().timeIntervalSince(kept.savedAt)
          if age >= 0 && age < maxAge {
            continuation.finish()
            return
          }
        }
        do {
          let value = try await fetch(endpoint)
          continuation.yield(Cached(value: value, savedAt: Date(), isFresh: true))
          continuation.finish()
        } catch {
          continuation.finish(throwing: kept == nil ? error : nil)
        }
      }
      continuation.onTermination = { _ in task.cancel() }
    }
  }

  public static let likedSongsPlaybackLimit = 500
  public static let likedSongsPlaybackPageLimit = 3
  /// A single heart can invalidate `/me/likes/track` up to three times: a local Watch prefix
  /// invalidation, the server's `changes` patch, and the server's `invalidate` event
  /// (`userdata/changes.ts`). Allow three invalidation retries per page so one heart never
  /// exhausts playback loading while a sustained storm stays bounded.
  private static let likedSongsInvalidationRetries = 3

  /// Liked Songs playback takes up to 500 songs, newest first. Read at most three pages,
  /// following the server's cursors and skipping overlaps if likes changed between requests.
  /// When `keepPartial` returns true after a later page's non-auth, non-cancellation failure
  /// (including exhausted store invalidations), the songs already collected are returned
  /// instead of discarding them.
  public func likedSongsForPlayback(
    maxAge: TimeInterval = 300,
    keepPartial: (@Sendable ([TrackSummary]) async -> Bool)? = nil
  ) async throws -> [TrackSummary] {
    try Task.checkCancellation()
    let clearGeneration = await store.clearGeneration
    var songs: [TrackSummary] = []
    var seen = Set<String>()
    var cursor: String?
    var cursors = Set<String>()
    for _ in 0..<Self.likedSongsPlaybackPageLimit {
      let page: Page<TrackSummary>
      do {
        page = try await pageForPlayback(.likedTracks(cursor: cursor), maxAge: maxAge, clearGeneration: clearGeneration)
      } catch {
        let invalidated = error is ResponseStore.RefreshError
        if !invalidated {
          let apiError = error.asAPIError
          if apiError == .cancelled || apiError.isUnauthorized { throw error }
        }
        if !songs.isEmpty, let keepPartial {
          let keep = await keepPartial(songs)
          try await checkPlaybackActive(clearGeneration: clearGeneration)
          if keep { break }
        }
        throw invalidated ? APIError.network() : error
      }
      for song in page.items where seen.insert(song.id).inserted {
        songs.append(song)
        if songs.count == Self.likedSongsPlaybackLimit { return songs }
      }
      guard let next = page.nextCursor, cursors.insert(next).inserted else { break }
      cursor = next
    }
    return songs
  }

  private func checkPlaybackActive(clearGeneration: UInt64) async throws {
    try Task.checkCancellation()
    guard await store.clearGeneration == clearGeneration else { throw CancellationError() }
  }

  /// Reads one page for playback: a fresh cached copy at once, else the server's (retrying a
  /// bounded number of times after store invalidations, and falling back to a still-cached stale
  /// copy only on non-auth, non-cancellation failures when the store was not cleared).
  private func pageForPlayback<T>(
    _ endpoint: Endpoint<T>,
    maxAge: TimeInterval,
    clearGeneration: UInt64
  ) async throws -> T {
    var invalidationRetries = 0
    while true {
      if let kept = await cached(endpoint),
         kept.savedAt != .distantPast
      {
        let age = Date().timeIntervalSince(kept.savedAt)
        if age >= 0 && age < maxAge {
          try await checkPlaybackActive(clearGeneration: clearGeneration)
          return kept.value
        }
      }
      do {
        let value: T
        if endpoint.isCacheable {
          value = try await store.refresh(endpoint, api: api, pin: false, playbackGeneration: clearGeneration)
        } else {
          value = try await api.call(endpoint)
        }
        try await checkPlaybackActive(clearGeneration: clearGeneration)
        return value
      } catch {
        try await checkPlaybackActive(clearGeneration: clearGeneration)
        let invalidated = error is ResponseStore.RefreshError
        if invalidated, invalidationRetries < Self.likedSongsInvalidationRetries {
          invalidationRetries += 1
          continue
        }
        if !invalidated {
          let apiError = error.asAPIError
          if apiError == .cancelled || apiError.isUnauthorized { throw error }
        }
        let fallback = await cached(endpoint)
        try await checkPlaybackActive(clearGeneration: clearGeneration)
        if let fallback { return fallback.value }
        throw error
      }
    }
  }

  /// Marks the answers an `invalidate` or `changes` event names as stale.
  public func invalidate(_ invalidation: Invalidation) async {
    await store.invalidate(prefixes: invalidation.keys.flatMap(cachePrefixes(forQueryKey:)))
  }

  public func invalidate(prefixes: [String]) async {
    await store.invalidate(prefixes: prefixes)
  }
}

/**
 * The cache keys (path prefixes) a server query key covers (contracts' `queryKeys`). A key
 * names a list or an entity; its prefixes cover what lies under it, as a TanStack query key does.
 */
public func cachePrefixes(forQueryKey key: [JSONValue]) -> [String] {
  let parts = key.compactMap { $0.string }
  guard let root = parts.first else { return [] }
  let id = parts.count > 1 ? parts[1] : nil
  switch root {
  case "me": return ["/auth/me"]
  case "home":
    if parts.count >= 3, parts[1] == "mix" { return ["/mixes/\(segment(parts[2]))"] }
    if parts.count >= 4, parts[1] == "similar" { return ["/mixes/\(parts[2])/\(segment(parts[3]))"] }
    return ["/home", "/mixes/"]
  case "library":
    if id == "albums" { return ["/library/albums"] }
    if id == "artists" { return ["/library/artists"] }
    if id == "tracks" { return ["/library/tracks"] }
    if id == "items" { return ["/library/items"] }
    if id == "collection" { return parts.count > 2 ? ["/collection/\(parts[2])"] : ["/collection/"] }
    return ["/library/", "/collection/"]
  case "album": return id.map { ["/albums/\(segment($0))"] } ?? ["/albums/"]
  case "artist": return id.map { ["/artists/\(segment($0))"] } ?? ["/artists/"]
  case "track": return id.map { ["/tracks/\(segment($0))"] } ?? ["/tracks/"]
  case "lyrics": return id.map { ["/tracks/\(segment($0))/lyrics"] } ?? []
  case "likes": return ["/me/likes/"]
  case "playlists":
    if let id, id != "folders" { return ["/playlists/\(segment(id))"] }
    return ["/playlists"]
  case "search": return ["/search"]
  case "settings": return ["/me/settings"]
  default: return []
  }
}

/// The cache prefixes an entity `changes` names: its own pages.
public func cachePrefixes(forEntity entity: String, id: String) -> [String] {
  switch entity {
  case "track": return ["/tracks/\(segment(id))"]
  case "album": return ["/albums/\(segment(id))"]
  case "artist": return ["/artists/\(segment(id))"]
  case "playlist": return ["/playlists/\(segment(id))"]
  case "mix": return ["/mixes/\(segment(id))"]
  default: return []
  }
}

/// The cache prefixes one `changes` entry makes stale: the pages of the entities it names, and the liked lists when a heart changed.
public func cachePrefixes(for change: EntityChange) -> [String] {
  switch change {
  case .availability(let tracks, let albums):
    return tracks.flatMap { cachePrefixes(forEntity: "track", id: $0.id) } + albums.flatMap { cachePrefixes(forEntity: "album", id: $0) }
  case .patch(let entity, let id, let fields):
    var extra: [String] = []
    if fields.liked != nil || fields.inLibrary != nil {
      extra.append(contentsOf: ["/me/likes/\(entity)", "/library/"])
    }
    if fields.blocked != nil {
      if entity == "track" {
        extra.append(contentsOf: ["/me/likes/track", "/library/", "/albums/", "/artists/", "/playlists/"])
      } else if entity == "artist" {
        extra.append(contentsOf: ["/me/likes/artist", "/library/", "/albums/", "/artists/"])
      }
    }
    return cachePrefixes(forEntity: entity, id: id) + extra
  case .updated(let entity, let ids), .deleted(let entity, let ids):
    return ids.flatMap { cachePrefixes(forEntity: entity, id: $0) }
  case .other:
    return []
  }
}

extension ResponseCache {
  public func apply(_ changes: EntityChanges) async {
    await store.invalidate(prefixes: changes.changes.flatMap { cachePrefixes(for: $0.change) })
  }
}
