import CryptoKit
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
  }

  private let directory: URL
  private let fileManager = FileManager.default
  private var memory: [String: Entry] = [:]
  private var order: [String] = []
  private var pinned: Set<String>
  /// Cache keys of the files, so a prefix can be invalidated without reading every file.
  private var keys: [String: String]
  private let memoryLimit = 64
  /// Unpinned answers past this many bytes are dropped, oldest first.
  public let diskLimit: Int

  public init(directory: URL, diskLimit: Int = 40_000_000) {
    self.directory = directory
    self.diskLimit = diskLimit
    try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    pinned = (try? JSONDecoder().decode(Set<String>.self, from: Data(contentsOf: directory.appendingPathComponent("pinned.json")))) ?? []
    keys = (try? JSONDecoder().decode([String: String].self, from: Data(contentsOf: directory.appendingPathComponent("keys.json")))) ?? [:]
  }

  public func get(_ key: String) -> Entry? {
    if let entry = memory[key] {
      touch(key)
      return entry
    }
    let file = url(key)
    guard let data = try? Data(contentsOf: file) else { return nil }
    let savedAt = (try? fileManager.attributesOfItem(atPath: file.path)[.modificationDate] as? Date) ?? .distantPast
    let entry = Entry(data: data, savedAt: savedAt)
    remember(key, entry)
    return entry
  }

  public func put(_ key: String, _ data: Data, pin: Bool = false) {
    let entry = Entry(data: data, savedAt: Date())
    remember(key, entry)
    try? data.write(to: url(key), options: .atomic)
    if keys[name(key)] == nil {
      keys[name(key)] = key
      saveKeys()
    }
    if pin && !pinned.contains(key) {
      pinned.insert(key)
      savePinned()
    }
  }

  public func setPinned(_ key: String, _ pin: Bool) {
    guard pinned.contains(key) != pin else { return }
    if pin { pinned.insert(key) } else { pinned.remove(key) }
    savePinned()
  }

  public func isPinned(_ key: String) -> Bool { pinned.contains(key) }

  /// Marks every answer whose key starts with one of `prefixes` as stale: still served, fetched again first.
  public func invalidate(prefixes: [String]) {
    guard !prefixes.isEmpty else { return }
    for (file, key) in keys where prefixes.contains(where: { key.hasPrefix($0) }) {
      if var entry = memory[key] {
        entry.savedAt = .distantPast
        memory[key] = entry
      }
      try? fileManager.setAttributes([.modificationDate: Date.distantPast], ofItemAtPath: directory.appendingPathComponent(file).path)
    }
  }

  public func remove(_ key: String) {
    memory[key] = nil
    order.removeAll { $0 == key }
    try? fileManager.removeItem(at: url(key))
    keys[name(key)] = nil
    saveKeys()
    if pinned.remove(key) != nil { savePinned() }
  }

  /// Everything, pinned or not (signing out).
  public func clear() {
    memory = [:]
    order = []
    pinned = []
    keys = [:]
    try? fileManager.removeItem(at: directory)
    try? fileManager.createDirectory(at: directory, withIntermediateDirectories: true)
  }

  /// Drops the oldest unpinned answers until the rest fit `diskLimit`. Returns the bytes kept.
  @discardableResult
  public func prune() -> Int {
    let pinnedFiles = Set(pinned.map(name))
    guard let files = try? fileManager.contentsOfDirectory(at: directory, includingPropertiesForKeys: [.fileSizeKey, .contentModificationDateKey]) else { return 0 }
    var entries: [(url: URL, size: Int, date: Date, pinned: Bool)] = []
    for file in files where file.pathExtension == "json" && file.lastPathComponent.count == 69 {
      let values = try? file.resourceValues(forKeys: [.fileSizeKey, .contentModificationDateKey])
      entries.append((file, values?.fileSize ?? 0, values?.contentModificationDate ?? .distantPast, pinnedFiles.contains(file.lastPathComponent)))
    }
    var total = entries.reduce(0) { $0 + $1.size }
    for entry in entries.filter({ !$0.pinned }).sorted(by: { $0.date < $1.date }) where total > diskLimit {
      try? fileManager.removeItem(at: entry.url)
      total -= entry.size
      if let key = keys.removeValue(forKey: entry.url.lastPathComponent) {
        memory[key] = nil
        order.removeAll { $0 == key }
      }
    }
    saveKeys()
    return total
  }

  /// Bytes on disk.
  public func size() -> Int {
    guard let files = try? fileManager.contentsOfDirectory(at: directory, includingPropertiesForKeys: [.fileSizeKey]) else { return 0 }
    return files.reduce(0) { $0 + ((try? $1.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0) }
  }

  private func remember(_ key: String, _ entry: Entry) {
    memory[key] = entry
    touch(key)
    if order.count > memoryLimit {
      let oldest = order.removeFirst()
      memory[oldest] = nil
    }
  }

  private func touch(_ key: String) {
    order.removeAll { $0 == key }
    order.append(key)
  }

  private func name(_ key: String) -> String {
    SHA256.hash(data: Data(key.utf8)).map { String(format: "%02x", $0) }.joined() + ".json"
  }

  private func url(_ key: String) -> URL { directory.appendingPathComponent(name(key)) }

  private func savePinned() {
    try? JSONEncoder().encode(pinned).write(to: directory.appendingPathComponent("pinned.json"), options: .atomic)
  }

  private func saveKeys() {
    try? JSONEncoder().encode(keys).write(to: directory.appendingPathComponent("keys.json"), options: .atomic)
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
    let data = try await api.data(endpoint)
    let value = try api.decode(T.self, from: data)
    if endpoint.isCacheable { await store.put(endpoint.cacheKey, data, pin: pin) }
    return value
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
        if let kept, !refresh, Date().timeIntervalSince(kept.savedAt) < maxAge {
          continuation.finish()
          return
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
    return cachePrefixes(forEntity: entity, id: id) + (fields.liked != nil || fields.inLibrary != nil ? ["/me/likes/\(entity)", "/library/"] : [])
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
