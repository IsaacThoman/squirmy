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
  private(set) var pausedReason: DownloadPauseReason?

  /// A page for `kind`/`id` came on screen (`visible`) or left it; it draws the download's progress itself.
  func pageShowsProgress(_ kind: DownloadKind, _ id: String, visible: Bool) {
    let key = "\(kind.rawValue):\(id)"
    let count = (pagesShowingProgress[key] ?? 0) + (visible ? 1 : -1)
    pagesShowingProgress[key] = count > 0 ? count : nil
  }

  func showsProgressOnItsPage(_ kind: DownloadKind, _ id: String) -> Bool {
    pagesShowingProgress["\(kind.rawValue):\(id)"] != nil
  }
  /// Bytes of saved songs and covers.
  private(set) var storageBytes: Int64 = 0

  @ObservationIgnored private var account: Account?
  /// Collections whose page is on screen and shows their progress in its header (`HeroPage`): a download started
  /// from there needs no toast, which would cover the title.
  @ObservationIgnored private var pagesShowingProgress: [String: Int] = [:]
  @ObservationIgnored private var cache: ResponseCache?
  @ObservationIgnored private var tracks: TrackStore?
  @ObservationIgnored private let settings: WatchSettings
  @ObservationIgnored private let network: NetworkMonitor
  @ObservationIgnored private var transfers: [String: Transfer] = [:]
  @ObservationIgnored private var resolving: [String: UUID] = [:]
  @ObservationIgnored private var revisions = DownloadRevisions()
  /// Requested collections whose song lists are being read, and when a failed read is due again.
  @ObservationIgnored private var reading: [String: DownloadRevisions.Read] = [:]
  @ObservationIgnored private var listRetries: [String: (attempts: Int, at: Date)] = [:]
  @ObservationIgnored private var retryTimer: Task<Void, Never>?
  @ObservationIgnored private var saveTask: Task<Void, Never>?
  @ObservationIgnored private var pinTask: Task<Void, Never>?
  @ObservationIgnored private var artworkTasks: [String: Task<Void, Never>] = [:]
  @ObservationIgnored private var restoring = false
  @ObservationIgnored private var storageNeeded: (key: String, bytes: Int64)?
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
    var allowsCellular: Bool?
  }

  private struct Manifest: Codable {
    var index: OfflineIndex
    var transfers: [String: Transfer]
  }

  init(settings: WatchSettings, network: NetworkMonitor) {
    self.settings = settings
    self.network = network
    delegate.owner = self
    network.onChange { [weak self] _ in self?.pump() }
    settings.onDownloadPolicyChange = { [weak self] in self?.pump() }
  }

  // MARK: Account

  /// Loads the account's downloads and resumes them.
  func attach(account: Account, cache: ResponseCache, tracks: TrackStore) {
    revisions.reset()
    let revision = revisions.account
    self.account = account
    self.cache = cache
    self.tracks = tracks
    let manifest = try? JSONDecoder().decode(Manifest.self, from: Data(contentsOf: manifestURL))
    index = manifest?.index ?? (try? JSONDecoder().decode(OfflineIndex.self, from: Data(contentsOf: indexURL))) ?? OfflineIndex()
    if let filesFolder {
      let filenames = (try? FileManager.default.contentsOfDirectory(atPath: filesFolder.path)) ?? []
      index.requeueMissingFiles(present: Set(filenames))
    }
    let saved = manifest?.transfers ?? (try? JSONDecoder().decode([String: Transfer].self, from: Data(contentsOf: transfersURL))) ?? [:]
    index.requeueAll()
    for transfer in saved.values { index.started(transfer.ref, expected: transfer.descriptor.bytes.map(Int64.init)) }
    tracks.fallback = { [weak self] trackId, albumId in
      guard let self, self.revisions.account == revision else { return nil }
      let index = self.index
      return index.summary(TrackRef(trackId: trackId, albumId: albumId)) ?? index.file(trackId: trackId, albumId: albumId).flatMap { index.summary($0.ref) }
    }
    Task { await ArtworkLoader.shared.setKeptDirectory(artworkDirectory) }
    // Known before the session exists: one relaunched for finished downloads delivers them at once.
    transfers = saved
    restoring = true
    // Transfers the system still runs carry on; the rest start again.
    session.getAllTasks { [weak self] tasks in
      let running = Set(tasks.map(\.taskIdentifier))
      Task { @MainActor [weak self] in
        guard let self, self.revisions.account == revision else { return }
        self.restoring = false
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
    revisions.reset()
    saveTask?.cancel()
    if !wipe { writeManifest() }
    cancelTransfers(Set(transfers.keys), requeue: false)
    transfers = [:]
    resolving = [:]
    reading = [:]
    restoring = false
    storageNeeded = nil
    listRetries = [:]
    retryTimer?.cancel()
    cancelArtworkTasks()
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
    let revision = revisions.begin(DownloadCollection.id(kind, id))
    let collection = try await readCollection(kind, id, title: title)
    guard revisions.isCurrent(revision) else { throw APIError.cancelled }
    try checkFits(collection.0, summaries: collection.1)
    apply(collection.0, summaries: collection.1)
    Haptics.success()
  }

  /**
   * Says before the download starts that the songs it still has to fetch would not fit in what
   * the watch has free (an estimate from their length and the download quality), rather than
   * filling the watch and then waiting for room.
   */
  private func checkFits(_ collection: DownloadCollection, summaries: [TrackSummary]) throws {
    let durations = Dictionary(summaries.map { ($0.id, $0.durationMs) }, uniquingKeysWith: { first, _ in first })
    let needed = collection.tracks
      .filter { index.file(trackId: $0.trackId, albumId: $0.albumId) == nil }
      .reduce(Int64(0)) { $0 + estimatedDownloadBytes(durationMs: durations[$1.trackId] ?? 0, quality: settings.downloadQuality) }
    guard needed > 0, let free = freeBytes, !downloadFits(bytes: needed, free: free, incoming: incomingBytes) else { return }
    throw DownloadWontFit(needed: needed, free: free)
  }

  /**
   * Downloads a collection the iPhone asked for. Unlike `add` it cannot fail: the request is kept
   * (and shows as waiting) until the watch can read the songs, offline now or woken briefly in
   * the background.
   */
  func request(_ kind: DownloadKind, _ id: String, title: String) {
    guard account != nil else { return }
    let key = DownloadCollection.id(kind, id)
    _ = revisions.begin(key)
    reading[key] = nil
    index.request(kind, id, title: title)
    listRetries[key] = nil
    changed(immediate: true)
    pump()
  }

  /// Waits until the song lists being read now are in, for at most `limit`.
  func listsRead(within limit: Duration) async {
    let deadline = ContinuousClock.now + limit
    while !reading.isEmpty, ContinuousClock.now < deadline { try? await Task.sleep(for: .milliseconds(200)) }
  }

  func remove(_ kind: DownloadKind, _ id: String) {
    let key = DownloadCollection.id(kind, id)
    _ = revisions.begin(key)
    reading[key] = nil
    listRetries[key] = nil
    artworkTasks.removeValue(forKey: key)?.cancel()
    let pinned = index.collection(kind, id)?.pinnedKeys ?? []
    let deleted = index.remove(kind, id)
    delete(deleted)
    cancelUnneeded()
    setPinned(pinned, false)
    discardArtwork()
    changed(immediate: true)
    pump()
  }

  func removeAll() {
    revisions.invalidateAll()
    reading = [:]
    listRetries = [:]
    cancelArtworkTasks()
    let pinned = index.orderedCollections.flatMap(\.pinnedKeys)
    delete(index.removeAll())
    cancelUnneeded()
    setPinned(pinned, false)
    discardArtwork()
    changed(immediate: true)
    pump()
  }

  /// Reads playlists, mixes and Liked Songs again and fetches what changed. `force` ignores when they were last read.
  func sync(force: Bool = false) async {
    guard account != nil, network.isOnline else { return }
    let collections = index.orderedCollections.filter { [.playlist, .mix, .liked].contains($0.kind) && !$0.isAwaitingList }
    let reads = collections.map { ($0, revisions.read($0.id)) }
    for (collection, planned) in reads {
      if !force, let syncedAt = collection.syncedAt, Date().timeIntervalSince(syncedAt) < 15 * 60 { continue }
      guard revisions.isCurrent(planned) else { continue }
      let revision = revisions.begin(collection.id)
      guard let read = try? await readCollection(collection.kind, collection.entityId, title: collection.title) else { continue }
      guard revisions.isCurrent(revision) else { continue }
      apply(read.0, summaries: read.1)
    }
  }

  func retryFailed() {
    storageNeeded = nil
    listRetries = [:]
    index.retryFailed()
    changed()
    pump()
  }

  private func readRequested() {
    let now = Date()
    for waiting in index.awaitingList where reading[waiting.id] == nil && (listRetries[waiting.id]?.at ?? .distantPast) <= now {
      let revision = revisions.begin(waiting.id)
      reading[waiting.id] = revision
      Task { [weak self] in await self?.readRequested(waiting, revision: revision) }
    }
  }

  private func readRequested(_ waiting: DownloadCollection, revision: DownloadRevisions.Read) async {
    defer { if reading[waiting.id] == revision { reading[waiting.id] = nil } }
    guard revisions.isCurrent(revision) else { return }
    do {
      let read = try await readCollection(waiting.kind, waiting.entityId, title: waiting.title)
      // Removed, or the account left, while it was read.
      guard revisions.isCurrent(revision) else { return }
      listRetries[waiting.id] = nil
      apply(read.0, summaries: read.1)
    } catch {
      guard revisions.isCurrent(revision) else { return }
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
      let album = try await cache.fetch(endpoint)
      let playable = album.tracks.filter { $0.availability == .server && !$0.blocked }
      return (DownloadCollection(kind: .album, entityId: id, title: album.title, subtitle: album.artistCredit, artwork: album.artwork, tracks: playable.map(TrackRef.init), syncedAt: Date(), pinnedKeys: [endpoint.cacheKey]), album.tracks)
    case .playlist:
      let endpoint = Endpoint<PlaylistDetail>.playlist(id)
      let playlist = try await cache.fetch(endpoint)
      let playable = playlist.tracks.filter { $0.availability == .server && !$0.blocked }
      return (DownloadCollection(kind: .playlist, entityId: id, title: playlist.summary.name, subtitle: playlist.summary.ownerName, artwork: playlist.summary.artworks.first, tracks: playable.map(TrackRef.init), syncedAt: Date(), pinnedKeys: [endpoint.cacheKey]), playlist.tracks)
    case .mix:
      let endpoint = Endpoint<MixDetail>.mix(id)
      let mix = try await cache.fetch(endpoint)
      let playable = mix.tracks.filter { $0.availability == .server && !$0.blocked }
      return (DownloadCollection(kind: .mix, entityId: id, title: mix.summary.name, subtitle: mix.summary.description, artwork: mix.summary.artworks.first, tracks: playable.map(TrackRef.init), syncedAt: Date(), pinnedKeys: [endpoint.cacheKey]), mix.tracks)
    case .liked:
      var all: [TrackSummary] = []
      var cursor: String?
      var keys: [String] = []
      repeat {
        let endpoint = Endpoint<Page<TrackSummary>>.likedTracks(limit: 200, cursor: cursor)
        let page = try await cache.fetch(endpoint)
        if cursor == nil { keys.append(endpoint.cacheKey) }
        all += page.items
        cursor = page.nextCursor
      } while cursor != nil && all.count < 10_000
      let playable = all.filter { $0.availability == .server && !$0.blocked }
      return (DownloadCollection(kind: .liked, entityId: likedSongsId, title: title ?? "Liked Songs", artwork: nil, tracks: playable.map(TrackRef.init), syncedAt: Date(), pinnedKeys: keys), all)
    case .track:
      let endpoint = Endpoint<TrackSummary>.track(id)
      let track = try await cache.fetch(endpoint)
      return (DownloadCollection(kind: .track, entityId: id, title: track.title, subtitle: track.artistCredit, artwork: track.album?.artwork, tracks: track.availability == .server && !track.blocked ? [TrackRef(track)] : [], syncedAt: Date(), pinnedKeys: [endpoint.cacheKey]), [track])
    }
  }

  private func apply(_ collection: DownloadCollection, summaries: [TrackSummary]) {
    let deleted = index.put(collection, summaries: summaries)
    delete(deleted)
    tracks?.prime(summaries)
    setPinned(collection.pinnedKeys, true)
    cancelUnneeded()
    changed(immediate: true)
    keepArtwork(collection, summaries: summaries)
    pump()
  }

  private func setPinned(_ keys: [String], _ pin: Bool) {
    guard let cache, !keys.isEmpty else { return }
    let previous = pinTask
    let revision = revisions.account
    pinTask = Task { [weak self] in
      await previous?.value
      guard self?.revisions.account == revision else { return }
      for key in keys { await cache.store.setPinned(key, pin) }
    }
  }

  private func keepArtwork(_ collection: DownloadCollection, summaries: [TrackSummary]) {
    guard let account else { return }
    let revision = revisions.read(collection.id)
    let base = account.serverURL
    var artworks = [collection.artwork].compactMap { $0 }
    var seen = Set(artworks.map(\.id))
    for summary in summaries { if let artwork = summary.album?.artwork, seen.insert(artwork.id).inserted { artworks.append(artwork) } }
    artworkTasks[collection.id]?.cancel()
    artworkTasks[collection.id] = Task { [weak self] in
      for artwork in artworks.prefix(200) {
        for pixels in [160, 300] {
          guard !Task.isCancelled, self?.revisions.isCurrent(revision) == true else { return }
          await ArtworkLoader.shared.keep(artwork, pixels: pixels, base: base)
        }
      }
      self?.measure()
    }
  }

  private func cancelArtworkTasks() {
    for task in artworkTasks.values { task.cancel() }
    artworkTasks = [:]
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
    guard !restoring else { return }
    let allowsCellular = settings.downloadOnCellular
    let obsolete = transfers.filter { ($0.value.allowsCellular ?? false) != allowsCellular }
    cancelTransfers(Set(obsolete.keys), requeue: true)
    let waiting = index.hasWork
    if let reason = networkPause {
      pausedReason = waiting ? reason : nil
      return
    }
    if let needed = storageNeeded, index.pending[needed.key] != nil, !canFit(needed.bytes) {
      pausedReason = .storage
      return
    }
    storageNeeded = nil
    pausedReason = nil
    let busy = Set(transfers.keys).union(resolving.keys)
    let next = index.nextToDownload(limit: concurrent - busy.count, inFlight: busy)
    for ref in next { start(ref, cache: cache) }
    scheduleRetry()
  }

  private func start(_ ref: TrackRef, cache: ResponseCache, renewals: Int = 0) {
    let requestId = UUID()
    resolving[ref.key] = requestId
    let query = PlaybackQuery.download(albumId: ref.albumId, quality: settings.downloadQuality)
    Task { [weak self] in
      do {
        let descriptor = try await cache.api.call(.playback(ref.trackId, query))
        guard let self, self.resolving[ref.key] == requestId else { return }
        self.fetchFile(ref, descriptor, renewals: renewals)
      } catch {
        let apiError = error.asAPIError
        guard let self, self.resolving[ref.key] == requestId else { return }
        self.resolving[ref.key] = nil
        self.index.failed(ref, message: apiError.userMessage, refusal: apiError.isRefusal && !apiError.isUnauthorized)
        self.changed()
        self.pump()
      }
    }
  }

  private func fetchFile(_ ref: TrackRef, _ descriptor: PlaybackDescriptor, renewals: Int) {
    resolving[ref.key] = nil
    guard let account, index.pending[ref.key] != nil else { return }
    guard networkPause == nil else { return pump() }
    guard let url = resolveStreamURL(base: account.serverURL, descriptor.url) else {
      index.failed(ref, message: "The server gave an invalid download address.", refusal: true)
      changed()
      return pump()
    }
    let bytes = Int64(descriptor.bytes ?? 0)
    guard canFit(bytes) else { return waitForSpace(ref, bytes: bytes) }
    var request = URLRequest(url: url)
    request.allowsCellularAccess = settings.downloadOnCellular
    request.allowsExpensiveNetworkAccess = settings.downloadOnCellular
    let task = session.downloadTask(with: request)
    task.taskDescription = ref.key
    if let bytes = descriptor.bytes { task.countOfBytesClientExpectsToReceive = Int64(bytes) }
    transfers[ref.key] = Transfer(ref: ref, descriptor: descriptor, taskId: task.taskIdentifier, renewals: renewals, allowsCellular: settings.downloadOnCellular)
    index.started(ref, expected: descriptor.bytes.map(Int64.init))
    changed(immediate: true)
    task.resume()
  }

  fileprivate func progressed(key: String, taskId: Int, received: Int64, expected: Int64) {
    guard let transfer = transfers[key], transfer.taskId == taskId else { return }
    index.progressed(transfer.ref, received: received, expected: expected > 0 ? expected : transfer.descriptor.bytes.map(Int64.init))
  }

  /// The file is in `temporary` (moved there by the delegate before the system deletes it).
  fileprivate func finished(key: String, taskId: Int, temporary: URL?, status: Int?, error: Error?) {
    guard let transfer = transfers[key], transfer.taskId == taskId else {
      if let temporary { try? FileManager.default.removeItem(at: temporary) }
      return
    }
    transfers[key] = nil
    defer {
      changed(immediate: true)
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
        try? FileManager.default.removeItem(at: temporary)
        if (error as NSError).code == NSFileWriteOutOfSpaceError {
          waitForSpace(transfer.ref, bytes: Int64(transfer.descriptor.bytes ?? 0))
        } else {
          index.failed(transfer.ref, message: "The watch couldn’t save the file.", refusal: false)
        }
      }
      return
    }
    if let temporary { try? FileManager.default.removeItem(at: temporary) }
    if let error, (error as NSError).domain == NSCocoaErrorDomain, (error as NSError).code == NSFileWriteOutOfSpaceError {
      return waitForSpace(transfer.ref, bytes: Int64(transfer.descriptor.bytes ?? 0))
    }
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
    resolving = resolving.filter { index.pending[$0.key] != nil }
    cancelTransfers(Set(transfers.keys.filter { index.pending[$0] == nil }), requeue: false)
  }

  private func cancelTransfers(_ keys: Set<String>, requeue: Bool) {
    let cancelled = keys.compactMap { transfers.removeValue(forKey: $0) }
    guard !cancelled.isEmpty else { return }
    if requeue { for transfer in cancelled { index.requeue(transfer.ref) } }
    let ids = Set(cancelled.map(\.taskId))
    session.getAllTasks { tasks in tasks.filter { ids.contains($0.taskIdentifier) }.forEach { $0.cancel() } }
    if requeue { changed(immediate: true) }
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
  private var manifestURL: URL { accountFolder!.appendingPathComponent("manifest.json") }

  private var networkPause: DownloadPauseReason? {
    #if DEBUG
      // `SQUIRMY_HOLD_DOWNLOADS=1`: songs wait as if for Wi-Fi, so a screen's download progress can be held on screen.
      if ProcessInfo.processInfo.environment["SQUIRMY_HOLD_DOWNLOADS"] == "1" { return .cellular }
    #endif
    return .network(online: network.isOnline, cellular: network.isCellular, allowsCellular: settings.downloadOnCellular)
  }

  /// What the watch has free for new files, if it says.
  var freeBytes: Int64? { DeviceStorage.freeBytes }

  /// What the transfers under way still have to receive.
  private var incomingBytes: [Int64] {
    transfers.values.map { transfer -> Int64 in
      if case .downloading(let received, let expected) = index.pending[transfer.ref.key] {
        return max(0, (expected ?? 0) - received)
      }
      return Int64(transfer.descriptor.bytes ?? 0)
    }
  }

  private func canFit(_ bytes: Int64) -> Bool {
    guard let free = freeBytes else { return true }
    return downloadFits(bytes: bytes, free: free, incoming: incomingBytes)
  }

  private func waitForSpace(_ ref: TrackRef, bytes: Int64) {
    index.requeue(ref)
    storageNeeded = (ref.key, bytes)
    pausedReason = .storage
    changed()
  }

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

  private func changed(immediate: Bool = false) {
    if immediate { writeManifest() } else { save() }
    onChange?()
  }

  /// Writes the index soon, once for a burst of changes.
  private func save() {
    saveTask?.cancel()
    saveTask = Task { [weak self] in
      try? await Task.sleep(for: .milliseconds(300))
      guard !Task.isCancelled else { return }
      self?.writeManifest()
    }
  }

  /// Write the index and task ids together, before the OS can finish a newly submitted task.
  private func writeManifest() {
    guard let folder = accountFolder else { return }
    try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    do {
      try JSONEncoder().encode(Manifest(index: index, transfers: transfers)).write(to: manifestURL, options: .atomic)
      try? FileManager.default.removeItem(at: indexURL)
      try? FileManager.default.removeItem(at: transfersURL)
    } catch {
      // Keep the previous atomic manifest when the filesystem is full.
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
    writeManifest()
    backgroundCompletion?()
    backgroundCompletion = nil
  }
}

/// URLSession's delegate, off the main actor: it moves each finished file out of the system's temporary location at once.
private final class DownloadDelegate: NSObject, URLSessionDownloadDelegate, @unchecked Sendable {
  weak var owner: DownloadService?

  func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64, totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
    guard let key = downloadTask.taskDescription else { return }
    let id = downloadTask.taskIdentifier
    Task { @MainActor [weak owner] in owner?.progressed(key: key, taskId: id, received: totalBytesWritten, expected: totalBytesExpectedToWrite) }
  }

  func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
    guard let key = downloadTask.taskDescription else { return }
    let status = (downloadTask.response as? HTTPURLResponse)?.statusCode
    // The system deletes `location` when this returns.
    let kept = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    let id = downloadTask.taskIdentifier
    do {
      try FileManager.default.moveItem(at: location, to: kept)
      Task { @MainActor [weak owner] in owner?.finished(key: key, taskId: id, temporary: kept, status: status, error: nil) }
    } catch {
      Task { @MainActor [weak owner] in owner?.finished(key: key, taskId: id, temporary: nil, status: status, error: error) }
    }
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    guard let error, let key = task.taskDescription else { return }
    let status = (task.response as? HTTPURLResponse)?.statusCode
    let id = task.taskIdentifier
    Task { @MainActor [weak owner] in owner?.finished(key: key, taskId: id, temporary: nil, status: status, error: error) }
  }

  func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
    Task { @MainActor [weak owner] in owner?.eventsFinished() }
  }
}
