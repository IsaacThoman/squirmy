import Foundation
import Observation

/**
 * Saves albums, playlists, mixes, Liked Songs and single songs on the watch, straight from the
 * server, and keeps playlists and Liked Songs in step with it.
 *
 * The plan lives in `OfflineIndex` (SquirmyKit): which songs each download needs, which are
 * saved, which wait. This service carries it out: it asks the server for each song's download
 * descriptor, fetches the file with a background `URLSession` (which goes on while the app is
 * suspended), and asks again for a fresh signed URL when one expired.
 *
 * Files live in Application Support, one folder per account; the account's covers in its
 * `artwork` folder, and the pages of its downloads are pinned in the response cache.
 */
@MainActor
@Observable
final class DownloadService {
  /// What is saved and what waits. Read it for the Downloads screen and "downloaded" badges.
  private(set) var index = OfflineIndex()
  /// Why nothing is downloading now, when something waits.
  private(set) var pausedReason: PausedReason?
  /// Bytes of saved songs and covers.
  private(set) var storageBytes: Int64 = 0

  enum PausedReason: Equatable {
    case offline
    /// Waiting for Wi-Fi: downloads are off on cellular.
    case cellular
  }

  @ObservationIgnored private var account: Account?
  @ObservationIgnored private var cache: ResponseCache?
  @ObservationIgnored private var tracks: TrackStore?
  @ObservationIgnored private let settings: WatchSettings
  @ObservationIgnored private let network: NetworkMonitor
  @ObservationIgnored private var transfers: [String: Transfer] = [:]
  @ObservationIgnored private var resolving = Set<String>()
  /// Requested collections whose song lists are being read, and when a failed read is due again.
  @ObservationIgnored private var reading = Set<String>()
  @ObservationIgnored private var listRetries: [String: (attempts: Int, at: Date)] = [:]
  @ObservationIgnored private var retryTimer: Task<Void, Never>?
  @ObservationIgnored private var saveTask: Task<Void, Never>?
  @ObservationIgnored private lazy var session: URLSession = makeSession()
  @ObservationIgnored private let delegate = DownloadDelegate()
  /// Called whenever downloads change (the phone's status).
  @ObservationIgnored var onChange: (() -> Void)?
  @ObservationIgnored var backgroundCompletion: (() -> Void)?

  static let sessionIdentifier = "com.isaacthoman.squirmy.watch.downloads"
  private let concurrent = 2

  /// A song being fetched: what the server said of it, for the saved file.
  private struct Transfer: Codable {
    var ref: TrackRef
    var descriptor: PlaybackDescriptor
    var taskId: Int
    /// Fresh URLs asked for after expired ones, so an always-refused URL does not loop.
    var renewals: Int
  }

  init(settings: WatchSettings, network: NetworkMonitor) {
    self.settings = settings
    self.network = network
    delegate.owner = self
    network.onChange { [weak self] _ in self?.pump() }
  }

  // MARK: Account

  /// Loads the account's downloads and resumes them.
  func attach(account: Account, cache: ResponseCache, tracks: TrackStore) {
    self.account = account
    self.cache = cache
    self.tracks = tracks
    index = (try? JSONDecoder().decode(OfflineIndex.self, from: Data(contentsOf: indexURL))) ?? OfflineIndex()
    let saved = (try? JSONDecoder().decode([String: Transfer].self, from: Data(contentsOf: transfersURL))) ?? [:]
    tracks.fallback = { [weak self] trackId, albumId in
      guard let self, let index = Optional(self.index) else { return nil }
      return index.summary(TrackRef(trackId: trackId, albumId: albumId)) ?? index.file(trackId: trackId, albumId: albumId).flatMap { index.summary($0.ref) }
    }
    Task { await ArtworkLoader.shared.setKeptDirectory(artworkDirectory) }
    // Known before the session exists: one relaunched for finished downloads delivers them at once.
    transfers = saved
    // Transfers the system still runs carry on; the rest start again.
    session.getAllTasks { [weak self] tasks in
      let running = Set(tasks.map(\.taskIdentifier))
      Task { @MainActor [weak self] in
        guard let self else { return }
        for (key, transfer) in saved where !running.contains(transfer.taskId) && self.transfers[key]?.taskId == transfer.taskId {
          self.transfers[key] = nil
          self.index.requeue(self.ref(key))
        }
        for task in tasks where !self.transfers.values.contains(where: { $0.taskId == task.taskIdentifier }) { task.cancel() }
        self.measure()
        self.pump()
        self.save()
      }
    }
  }

  /// Stops and forgets (signing out). `wipe` deletes the account's files too.
  func detach(wipe: Bool) {
    session.getAllTasks { tasks in tasks.forEach { $0.cancel() } }
    transfers = [:]
    resolving = []
    reading = []
    listRetries = [:]
    retryTimer?.cancel()
    if wipe, let folder = accountFolder { try? FileManager.default.removeItem(at: folder) }
    account = nil
    cache = nil
    index = OfflineIndex()
    storageBytes = 0
    pausedReason = nil
    Task { await ArtworkLoader.shared.setKeptDirectory(nil) }
  }

  // MARK: Asking

  func isDownloaded(_ kind: DownloadKind, _ id: String) -> Bool { index.isDownloaded(kind, id) }

  func progress(_ kind: DownloadKind, _ id: String) -> CollectionProgress? {
    index.progress(of: DownloadCollection.id(kind, id))
  }

  /// The saved file for a song, if there is one.
  func localFile(trackId: String, albumId: String?) -> (url: URL, file: DownloadedFile)? {
    guard let folder = filesFolder, let file = index.file(trackId: trackId, albumId: albumId) else { return nil }
    let url = folder.appendingPathComponent(file.fileName)
    return FileManager.default.fileExists(atPath: url.path) ? (url, file) : nil
  }

  /**
   * Downloads a collection: reads its songs from the server (and pins its page for offline
   * browsing), then fetches every song not already saved. Throws when the list cannot be read.
   */
  func add(_ kind: DownloadKind, _ id: String, title: String? = nil) async throws {
    guard account != nil else { throw APIError.signedOut }
    let collection = try await readCollection(kind, id, title: title)
    apply(collection.0, summaries: collection.1)
    Haptics.success()
  }

  /**
   * Downloads a collection the iPhone asked for. Unlike `add` it cannot fail: the request is kept
   * (and shows as waiting) until the watch can read the songs, offline now or woken briefly in
   * the background.
   */
  func request(_ kind: DownloadKind, _ id: String, title: String) {
    guard account != nil else { return }
    index.request(kind, id, title: title)
    listRetries[DownloadCollection.id(kind, id)] = nil
    changed()
    pump()
  }

  /// Waits until the song lists being read now are in, for at most `limit`.
  func listsRead(within limit: Duration) async {
    let deadline = ContinuousClock.now + limit
    while !reading.isEmpty, ContinuousClock.now < deadline { try? await Task.sleep(for: .milliseconds(200)) }
  }

  func remove(_ kind: DownloadKind, _ id: String) {
    let pinned = index.collection(kind, id)?.pinnedKeys ?? []
    let deleted = index.remove(kind, id)
    delete(deleted)
    cancelUnneeded()
    if let cache { Task { for key in pinned { await cache.store.setPinned(key, false) } } }
    discardArtwork()
    changed()
  }

  func removeAll() {
    let pinned = index.orderedCollections.flatMap(\.pinnedKeys)
    delete(index.removeAll())
    session.getAllTasks { tasks in tasks.forEach { $0.cancel() } }
    transfers = [:]
    if let cache { Task { for key in pinned { await cache.store.setPinned(key, false) } } }
    discardArtwork()
    changed()
  }

  /// Reads playlists, mixes and Liked Songs again and fetches what changed. `force` ignores when they were last read.
  func sync(force: Bool = false) async {
    guard network.isOnline else { return }
    for collection in index.orderedCollections where collection.kind == .playlist || collection.kind == .liked {
      if !force, let syncedAt = collection.syncedAt, Date().timeIntervalSince(syncedAt) < 15 * 60 { continue }
      guard let read = try? await readCollection(collection.kind, collection.entityId, title: collection.title) else { continue }
      apply(read.0, summaries: read.1)
    }
  }

  func retryFailed() {
    listRetries = [:]
    index.retryFailed()
    changed()
    pump()
  }

  private func readRequested() {
    let now = Date()
    for waiting in index.awaitingList where !reading.contains(waiting.id) && (listRetries[waiting.id]?.at ?? .distantPast) <= now {
      reading.insert(waiting.id)
      Task { [weak self] in await self?.readRequested(waiting) }
    }
  }

  private func readRequested(_ waiting: DownloadCollection) async {
    defer { reading.remove(waiting.id) }
    do {
      let read = try await readCollection(waiting.kind, waiting.entityId, title: waiting.title)
      // Removed, or the account left, while it was read.
      guard index.collections[waiting.id] != nil else { return }
      listRetries[waiting.id] = nil
      apply(read.0, summaries: read.1)
    } catch {
      let apiError = error.asAPIError
      if apiError.isRefusal && !apiError.isUnauthorized {
        index.refusedList(waiting.id, message: apiError.userMessage)
        changed()
      } else {
        let attempts = (listRetries[waiting.id]?.attempts ?? 0) + 1
        listRetries[waiting.id] = (attempts, Date().addingTimeInterval(min(30 * 60, 30 * pow(2, Double(attempts - 1)))))
        scheduleRetry()
      }
    }
  }

  // MARK: Reading collections

  private func readCollection(_ kind: DownloadKind, _ id: String, title: String?) async throws -> (DownloadCollection, [TrackSummary]) {
    guard let cache else { throw APIError.signedOut }
    switch kind {
    case .album:
      let endpoint = Endpoint<AlbumDetail>.album(id)
      let album = try await cache.fetch(endpoint, pin: true)
      let playable = album.tracks.filter { $0.availability == .server && !$0.blocked }
      return (DownloadCollection(kind: .album, entityId: id, title: album.title, subtitle: album.artistCredit, artwork: album.artwork, tracks: playable.map(TrackRef.init), syncedAt: Date(), pinnedKeys: [endpoint.cacheKey]), album.tracks)
    case .playlist:
      let endpoint = Endpoint<PlaylistDetail>.playlist(id)
      let playlist = try await cache.fetch(endpoint, pin: true)
      let playable = playlist.tracks.filter { $0.availability == .server && !$0.blocked }
      return (DownloadCollection(kind: .playlist, entityId: id, title: playlist.summary.name, subtitle: playlist.summary.ownerName, artwork: playlist.summary.artworks.first, tracks: playable.map(TrackRef.init), syncedAt: Date(), pinnedKeys: [endpoint.cacheKey]), playlist.tracks)
    case .mix:
      let endpoint = Endpoint<MixDetail>.mix(id)
      let mix = try await cache.fetch(endpoint, pin: true)
      let playable = mix.tracks.filter { $0.availability == .server && !$0.blocked }
      return (DownloadCollection(kind: .mix, entityId: id, title: mix.summary.name, subtitle: mix.summary.description, artwork: mix.summary.artworks.first, tracks: playable.map(TrackRef.init), syncedAt: Date(), pinnedKeys: [endpoint.cacheKey]), mix.tracks)
    case .liked:
      var all: [TrackSummary] = []
      var cursor: String?
      var keys: [String] = []
      repeat {
        let endpoint = Endpoint<Page<TrackSummary>>.likedTracks(limit: 200, cursor: cursor)
        let page = try await cache.fetch(endpoint, pin: cursor == nil)
        if cursor == nil { keys.append(endpoint.cacheKey) }
        all += page.items
        cursor = page.nextCursor
      } while cursor != nil && all.count < 10_000
      let playable = all.filter { $0.availability == .server && !$0.blocked }
      return (DownloadCollection(kind: .liked, entityId: likedSongsId, title: title ?? "Liked Songs", artwork: nil, tracks: playable.map(TrackRef.init), syncedAt: Date(), pinnedKeys: keys), all)
    case .track:
      let endpoint = Endpoint<TrackSummary>.track(id)
      let track = try await cache.fetch(endpoint, pin: true)
      return (DownloadCollection(kind: .track, entityId: id, title: track.title, subtitle: track.artistCredit, artwork: track.album?.artwork, tracks: track.availability == .server ? [TrackRef(track)] : [], syncedAt: Date(), pinnedKeys: [endpoint.cacheKey]), [track])
    }
  }

  private func apply(_ collection: DownloadCollection, summaries: [TrackSummary]) {
    let deleted = index.put(collection, summaries: summaries)
    delete(deleted)
    tracks?.prime(summaries)
    cancelUnneeded()
    changed()
    keepArtwork(collection, summaries: summaries)
    pump()
  }

  private func keepArtwork(_ collection: DownloadCollection, summaries: [TrackSummary]) {
    guard let account else { return }
    let base = account.serverURL
    var artworks = [collection.artwork].compactMap { $0 }
    var seen = Set(artworks.map(\.id))
    for summary in summaries { if let artwork = summary.album?.artwork, seen.insert(artwork.id).inserted { artworks.append(artwork) } }
    Task {
      for artwork in artworks.prefix(200) {
        for pixels in [160, 300] { await ArtworkLoader.shared.keep(artwork, pixels: pixels, base: base) }
      }
      await MainActor.run { [weak self] in self?.measure() }
    }
  }

  /// Deletes the covers kept for downloads that are gone: those no remaining download or song shows.
  private func discardArtwork() {
    guard let account else { return }
    var artworks: [Artwork] = []
    for collection in index.orderedCollections {
      if let artwork = collection.artwork { artworks.append(artwork) }
      for ref in collection.tracks { if let artwork = index.summary(ref)?.album?.artwork { artworks.append(artwork) } }
    }
    let base = account.serverURL
    Task {
      await ArtworkLoader.shared.discardKept(keeping: artworks, base: base)
      await MainActor.run { [weak self] in self?.measure() }
    }
  }

  // MARK: Fetching

  /// Starts as many songs as the policy and the concurrency allow.
  func pump() {
    guard account != nil, let cache else { return }
    // A song list is small: it is read on any connection, and the songs follow the download policy.
    if network.isOnline { readRequested() }
    let waiting = index.hasWork
    if !network.isOnline {
      pausedReason = waiting ? .offline : nil
      return
    }
    if network.isCellular && !settings.downloadOnCellular {
      pausedReason = waiting ? .cellular : nil
      return
    }
    pausedReason = nil
    let busy = Set(transfers.keys).union(resolving)
    let next = index.nextToDownload(limit: concurrent - busy.count, inFlight: busy)
    for ref in next { start(ref, cache: cache) }
    scheduleRetry()
  }

  private func start(_ ref: TrackRef, cache: ResponseCache, renewals: Int = 0) {
    resolving.insert(ref.key)
    index.started(ref)
    let query = PlaybackQuery.download(albumId: ref.albumId, quality: settings.downloadQuality)
    Task { [weak self] in
      do {
        let descriptor = try await cache.api.call(.playback(ref.trackId, query))
        await MainActor.run { self?.fetchFile(ref, descriptor, renewals: renewals) }
      } catch {
        let apiError = error.asAPIError
        await MainActor.run {
          guard let self else { return }
          self.resolving.remove(ref.key)
          self.index.failed(ref, message: apiError.userMessage, refusal: apiError.isRefusal && !apiError.isUnauthorized)
          self.changed()
          self.pump()
        }
      }
    }
  }

  private func fetchFile(_ ref: TrackRef, _ descriptor: PlaybackDescriptor, renewals: Int) {
    resolving.remove(ref.key)
    guard index.collections.values.contains(where: { $0.tracks.contains(ref) }), let account, let url = resolveStreamURL(base: account.serverURL, descriptor.url) else {
      return pump()
    }
    var request = URLRequest(url: url)
    request.allowsCellularAccess = settings.downloadOnCellular
    request.allowsExpensiveNetworkAccess = settings.downloadOnCellular
    let task = session.downloadTask(with: request)
    task.taskDescription = ref.key
    if let bytes = descriptor.bytes { task.countOfBytesClientExpectsToReceive = Int64(bytes) }
    transfers[ref.key] = Transfer(ref: ref, descriptor: descriptor, taskId: task.taskIdentifier, renewals: renewals)
    index.started(ref, expected: descriptor.bytes.map(Int64.init))
    task.resume()
    save()
  }

  fileprivate func progressed(key: String, received: Int64, expected: Int64) {
    guard let transfer = transfers[key] else { return }
    index.progressed(transfer.ref, received: received, expected: expected > 0 ? expected : transfer.descriptor.bytes.map(Int64.init))
  }

  /// The file is in `temporary` (moved there by the delegate before the system deletes it).
  fileprivate func finished(key: String, temporary: URL?, status: Int?, error: Error?) {
    guard let transfer = transfers.removeValue(forKey: key) else {
      if let temporary { try? FileManager.default.removeItem(at: temporary) }
      return
    }
    defer {
      save()
      changed()
      pump()
    }
    if let temporary, let status, (200..<300).contains(status), let folder = filesFolder {
      let name = Self.fileName(transfer.ref, transfer.descriptor)
      let destination = folder.appendingPathComponent(name)
      try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      try? FileManager.default.removeItem(at: destination)
      do {
        try FileManager.default.moveItem(at: temporary, to: destination)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        var excluded = destination
        try? excluded.setResourceValues(values)
        let bytes = (try? destination.resourceValues(forKeys: [.fileSizeKey]).fileSize).map(Int64.init) ?? 0
        let file = DownloadedFile(ref: transfer.ref, fileName: name, bytes: bytes, descriptor: transfer.descriptor)
        if index.finished(file, summary: tracks?.peek(transfer.ref.trackId, transfer.ref.albumId)) {
          storageBytes += bytes
        } else {
          try? FileManager.default.removeItem(at: destination)
        }
      } catch {
        index.failed(transfer.ref, message: "The watch is out of space.", refusal: false)
      }
      return
    }
    if let temporary { try? FileManager.default.removeItem(at: temporary) }
    // An expired or refused signed URL: ask for a fresh one, a few times.
    if let status, [401, 403, 404, 410].contains(status), transfer.renewals < 2, let cache {
      index.requeue(transfer.ref)
      start(transfer.ref, cache: cache, renewals: transfer.renewals + 1)
      return
    }
    if (error as? URLError)?.code == .cancelled { return index.requeue(transfer.ref) }
    let message = error.map { $0.asAPIError.userMessage } ?? "The download failed."
    index.failed(transfer.ref, message: message, refusal: status.map { (400..<500).contains($0) && $0 != 408 && $0 != 429 } ?? false)
  }

  private func cancelUnneeded() {
    let needed = Set(index.collections.values.flatMap { $0.tracks.map(\.key) })
    let unneeded = transfers.filter { !needed.contains($0.key) }
    guard !unneeded.isEmpty else { return }
    let ids = Set(unneeded.values.map(\.taskId))
    for key in unneeded.keys { transfers[key] = nil }
    session.getAllTasks { tasks in tasks.filter { ids.contains($0.taskIdentifier) }.forEach { $0.cancel() } }
  }

  private func scheduleRetry() {
    retryTimer?.cancel()
    let lists = index.awaitingList.compactMap { listRetries[$0.id]?.at }
    guard let at = (lists + [index.nextRetry].compactMap { $0 }).min() else { return }
    let delay = max(1, at.timeIntervalSinceNow)
    retryTimer = Task { [weak self] in
      try? await Task.sleep(for: .seconds(delay))
      guard !Task.isCancelled else { return }
      self?.pump()
    }
  }

  // MARK: Storage

  private var accountFolder: URL? {
    guard let account else { return nil }
    return FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
      .appendingPathComponent("Downloads", isDirectory: true).appendingPathComponent(account.folderName, isDirectory: true)
  }

  private var filesFolder: URL? { accountFolder?.appendingPathComponent("files", isDirectory: true) }
  private var artworkDirectory: URL? { accountFolder?.appendingPathComponent("artwork", isDirectory: true) }
  private var indexURL: URL { accountFolder!.appendingPathComponent("index.json") }
  private var transfersURL: URL { accountFolder!.appendingPathComponent("transfers.json") }

  private static func fileName(_ ref: TrackRef, _ descriptor: PlaybackDescriptor) -> String {
    let base = [ref.trackId, ref.albumId].compactMap { $0 }.joined(separator: "_")
    return "\(base).\(descriptor.fileExtension)"
  }

  private func delete(_ names: [String]) {
    guard let folder = filesFolder else { return }
    for name in names { try? FileManager.default.removeItem(at: folder.appendingPathComponent(name)) }
    if !names.isEmpty { measure() }
  }

  private func ref(_ key: String) -> TrackRef {
    let parts = key.split(separator: "|", omittingEmptySubsequences: false)
    return TrackRef(trackId: String(parts.first ?? ""), albumId: parts.count > 1 && !parts[1].isEmpty ? String(parts[1]) : nil)
  }

  private func measure() {
    var total = index.totalBytes
    if let artwork = artworkDirectory, let files = try? FileManager.default.contentsOfDirectory(at: artwork, includingPropertiesForKeys: [.fileSizeKey]) {
      total += files.reduce(Int64(0)) { $0 + Int64((try? $1.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0) }
    }
    storageBytes = total
  }

  private func changed() {
    save()
    onChange?()
  }

  /// Writes the index soon, once for a burst of changes.
  private func save() {
    guard let folder = accountFolder else { return }
    saveTask?.cancel()
    let index = self.index
    let transfers = self.transfers
    let indexURL = self.indexURL
    let transfersURL = self.transfersURL
    saveTask = Task.detached(priority: .utility) {
      try? await Task.sleep(for: .milliseconds(300))
      guard !Task.isCancelled else { return }
      try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      try? JSONEncoder().encode(index).write(to: indexURL, options: .atomic)
      try? JSONEncoder().encode(transfers).write(to: transfersURL, options: .atomic)
    }
  }

  private func makeSession() -> URLSession {
    #if DEBUG
      // The watch simulator does not always run background transfers; this runs them in-process instead.
      let foreground = ProcessInfo.processInfo.environment["SQUIRMY_FOREGROUND_DOWNLOADS"] == "1"
    #else
      let foreground = false
    #endif
    let configuration = foreground ? URLSessionConfiguration.default : URLSessionConfiguration.background(withIdentifier: Self.sessionIdentifier)
    configuration.sessionSendsLaunchEvents = true
    configuration.isDiscretionary = false
    configuration.httpCookieStorage = nil
    configuration.urlCache = nil
    return URLSession(configuration: configuration, delegate: delegate, delegateQueue: nil)
  }

  /// The system finished the session's events while the app was in the background.
  fileprivate func eventsFinished() {
    backgroundCompletion?()
    backgroundCompletion = nil
  }
}

/// URLSession's delegate, off the main actor: it moves each finished file out of the system's temporary location at once.
private final class DownloadDelegate: NSObject, URLSessionDownloadDelegate, @unchecked Sendable {
  weak var owner: DownloadService?

  func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64, totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
    guard let key = downloadTask.taskDescription else { return }
    Task { @MainActor [weak owner] in owner?.progressed(key: key, received: totalBytesWritten, expected: totalBytesExpectedToWrite) }
  }

  func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
    guard let key = downloadTask.taskDescription else { return }
    let status = (downloadTask.response as? HTTPURLResponse)?.statusCode
    // The system deletes `location` when this returns.
    let kept = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    let moved = (try? FileManager.default.moveItem(at: location, to: kept)) != nil
    Task { @MainActor [weak owner] in owner?.finished(key: key, temporary: moved ? kept : nil, status: status, error: nil) }
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    guard let error, let key = task.taskDescription else { return }
    let status = (task.response as? HTTPURLResponse)?.statusCode
    Task { @MainActor [weak owner] in owner?.finished(key: key, temporary: nil, status: status, error: error) }
  }

  func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
    Task { @MainActor [weak owner] in owner?.eventsFinished() }
  }
}
