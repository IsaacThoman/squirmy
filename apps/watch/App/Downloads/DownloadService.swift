import Foundation
import Observation
import OSLog

private let downloadLog = Logger(subsystem: "com.isaacthoman.squirmy.watch", category: "Downloads")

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

  private var activeBytes: [String: TrackDownloadState] = [:]
  @ObservationIgnored private var account: Account?
  @ObservationIgnored private var accountFolder: URL?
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
  @ObservationIgnored private var temporaryPins: [String: Int] = [:]
  @ObservationIgnored private var artworkTask: Task<Void, Never>?
  @ObservationIgnored private var artworkCollection: String?
  @ObservationIgnored private var pruneArtwork = false
  @ObservationIgnored private var pendingArtwork: Set<String> = []
  @ObservationIgnored private var artworkSetup: Task<Void, Never>?
  @ObservationIgnored private var keptBytes: Int64 = 0
  @ObservationIgnored private var trackIdsByName: [String: String] = [:]
  @ObservationIgnored private var diskTail: Task<Void, Never>?
  @ObservationIgnored private var restoreTask: Task<Void, Never>?
  @ObservationIgnored private var restoreWaiters: [UUID: CheckedContinuation<Void, Error>] = [:]
  @ObservationIgnored private var restoreError: Error?
  @ObservationIgnored private var deferredEdits: [() -> Void] = []
  @ObservationIgnored private var syncTask: Task<Void, Never>?
  @ObservationIgnored private var forceSyncRequested = false
  @ObservationIgnored private var requestedTasks: [UUID: Task<Void, Never>] = [:]
  @ObservationIgnored private var spaceCheck: Task<Void, Never>?
  @ObservationIgnored private var backgroundWaiters: [UUID: CheckedContinuation<Void, Never>] = [:]
  @ObservationIgnored private var deliveredBackgroundEvents = false
  @ObservationIgnored private var backgroundWaitExpired = false
  @ObservationIgnored private var batchNeedsCommit = false
  @ObservationIgnored private var latestWrite: UInt64 = 0
  @ObservationIgnored private var retryWriteAfter = 1
  @ObservationIgnored private var restoring = false
  @ObservationIgnored private var storageNeeded: (key: String, bytes: Int64)?
  @ObservationIgnored private lazy var session: URLSession = makeSession()
  @ObservationIgnored private let delegate = DownloadDelegate()
  /// Called whenever downloads change (the phone's status).
  @ObservationIgnored var onChange: (() -> Void)?
  @ObservationIgnored var onFilesChanged: (@MainActor (Set<String>) -> Void)?
  @ObservationIgnored var backgroundCompletion: (() -> Void)?

  static let sessionIdentifier = "com.isaacthoman.squirmy.watch.downloads"
  private let concurrent = 2

  /// A song being fetched: what the server said of it, for the saved file.
  private struct Transfer: Codable, Sendable {
    var ref: TrackRef
    var descriptor: PlaybackDescriptor
    var taskId: Int
    /// Fresh URLs asked for after expired ones, so an always-refused URL does not loop.
    var renewals: Int
    var allowsCellular: Bool?
  }

  private struct Manifest: Codable, Sendable {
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
    if self.account != nil { detach() }
    revisions.reset()
    let revision = revisions.account
    self.account = account
    self.cache = cache
    self.tracks = tracks
    let folder = Self.folder(for: account)
    accountFolder = folder
    let coverFolder = folder.appendingPathComponent("artwork", isDirectory: true)
    restoring = true
    configureArtwork(coverFolder, base: account.serverURL)
    tracks.fallback = { [weak self] trackId, albumId in
      guard let self, self.revisions.account == revision else { return nil }
      let index = self.index
      return index.summary(TrackRef(trackId: trackId, albumId: albumId)) ?? index.file(trackId: trackId, albumId: albumId).flatMap { index.summary($0.ref) }
    }
    restoreTask = Task {
      var delay = 1
      while !Task.isCancelled, revisions.account == revision {
        do {
          try await loadIndex(folder: folder, coverFolder: coverFolder, revision: revision)
          return
        } catch {
          guard !Task.isCancelled, revisions.account == revision else { return }
          // Playback can stream while protected storage is unavailable.
          restoreError = error
          finishRestoreWaiters(.failure(error))
          downloadLog.error("Could not restore downloads: \(error.localizedDescription, privacy: .public)")
          do { try await Task.sleep(for: .seconds(delay)) } catch { return }
          restoreError = nil
          delay = min(60, delay * 2)
        }
      }
    }
  }

  private static func folder(for account: Account) -> URL {
    URL.applicationSupportDirectory.appendingPathComponent("Downloads", isDirectory: true)
      .appendingPathComponent(account.folderName, isDirectory: true)
  }

  private func loadIndex(folder: URL, coverFolder: URL, revision: UInt64) async throws {
    guard revisions.account == revision else { return }
    let restored = try await disk { try Self.restore(from: folder) }.value
    await artworkSetup?.value
    let coverBytes = try await ArtworkLoader.shared.keptSize(in: coverFolder)
    try Task.checkCancellation()
    guard revisions.account == revision else { return }
    index = restored.manifest.index
    transfers = restored.manifest.transfers
    keptBytes = coverBytes
    trackIdsByName = restored.trackIdsByName
    updateStorage()
    onFilesChanged?(Set(trackIdsByName.values))
    pendingArtwork = Set(index.order)
    pruneArtwork = true
    restoreTask = nil
    finishRestoreWaiters(.success(()))
    let edits = deferredEdits
    deferredEdits.removeAll()
    for edit in edits { edit() }
    // Reconnect only once the persisted bindings are available to delegate callbacks.
    let tasks = await session.allTasks
    guard !Task.isCancelled, revisions.account == revision, restoring else { return }
    delegate.afterPendingEvents { self.reconcile(tasks, revision: revision) }
  }

  /// Account setup and offline playback can wait for the initial on-disk index.
  func waitForRestore() async { try? await awaitRestoredIndex() }

  private func awaitRestoredIndex() async throws {
    try Task.checkCancellation()
    guard restoreTask != nil else { return }
    if let restoreError { throw restoreError }
    let id = UUID()
    try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { restoreWaiters[id] = $0 }
    } onCancel: {
      Task { @MainActor in self.restoreWaiters.removeValue(forKey: id)?.resume(throwing: CancellationError()) }
    }
  }

  private func finishRestoreWaiters(_ result: Result<Void, Error>) {
    let waiters = restoreWaiters
    restoreWaiters.removeAll()
    for waiter in waiters.values { waiter.resume(with: result) }
  }

  private func cancelRestore() {
    restoreTask?.cancel()
    restoreTask = nil
    restoreError = nil
    restoring = false
    deferredEdits.removeAll()
    finishRestoreWaiters(.failure(CancellationError()))
  }

  private func reconcile(_ tasks: [URLSessionTask], revision: UInt64) {
    guard revisions.account == revision, restoring else { return }
    let running = Dictionary(uniqueKeysWithValues: tasks.map { ($0.taskIdentifier, $0.taskDescription ?? "") })
    for (key, transfer) in transfers where running[transfer.taskId] != key {
      transfers[key] = nil
      activeBytes[key] = nil
      index.requeue(transfer.ref)
    }
    for task in tasks {
      if task.taskDescription.flatMap({ transfers[$0] })?.taskId != task.taskIdentifier { task.cancel() }
      else if task.state == .suspended { task.resume() } // Crash after binding but before resume.
    }
    restoring = false
    pump()
    changed(immediate: batchNeedsCommit)
  }

  private func configureArtwork(_ directory: URL?, base: URL?) {
    let previous = artworkSetup
    artworkSetup = Task {
      await previous?.value
      await ArtworkLoader.shared.setKeptDirectory(directory, base: base)
    }
  }

  /// Stop transfers and optionally delete the signing-out account's files.
  func detach(wiping signingOut: Account? = nil) {
    saveTask?.cancel()
    if signingOut == nil, restoreTask == nil { writeManifest() }
    let pendingPins = Array(temporaryPins.keys)
    temporaryPins.removeAll()
    releaseUnusedPins(pendingPins)
    revisions.reset()
    cancelRestore()
    syncTask?.cancel()
    syncTask = nil
    forceSyncRequested = false
    for task in requestedTasks.values { task.cancel() }
    requestedTasks.removeAll()
    spaceCheck?.cancel()
    spaceCheck = nil
    cancelTransfers(Set(transfers.keys), requeue: false)
    activeBytes = [:]
    resolving = [:]
    reading = [:]
    storageNeeded = nil
    listRetries = [:]
    retryTimer?.cancel()
    cancelArtwork()
    pendingArtwork.removeAll()
    pruneArtwork = false
    configureArtwork(nil, base: nil)
    if let signingOut { removeFiles([Self.folder(for: signingOut)]) }
    account = nil
    accountFolder = nil
    cache = nil
    tracks = nil
    index = OfflineIndex()
    keptBytes = 0
    storageBytes = 0
    onFilesChanged?(Set(trackIdsByName.values))
    trackIdsByName.removeAll()
    pausedReason = nil
    retryWriteAfter = 1
    if batchNeedsCommit {
      let pending = diskTail
      Task {
        await pending?.value
        if batchNeedsCommit, account == nil { completeBackgroundBatch() }
      }
    }
  }

  // MARK: Asking

  func isDownloaded(_ kind: DownloadKind, _ id: String) -> Bool { index.isDownloaded(kind, id) }

  func progress(_ kind: DownloadKind, _ id: String) -> CollectionProgress? {
    progress(of: DownloadCollection.id(kind, id))
  }

  func progress(of collectionId: String) -> CollectionProgress? {
    let structural = index.progress(of: collectionId)
    guard structural?.state == .downloading else { return structural }
    return index.progress(of: collectionId, activeTransfers: activeBytes)
  }

  func state(of collectionId: String) -> CollectionDownloadState? { index.progress(of: collectionId)?.state }

  func state(of ref: TrackRef) -> TrackDownloadState? {
    guard case .downloading? = index.pending[ref.key] else { return index.pending[ref.key] }
    return activeBytes[ref.key] ?? index.pending[ref.key]
  }

  /// The saved file for a song, if there is one.
  func localFile(trackId: String, albumId: String?) -> (url: URL, file: DownloadedFile)? {
    guard let folder = filesFolder, let file = index.file(trackId: trackId, albumId: albumId) else { return nil }
    let url = folder.appendingPathComponent(file.fileName)
    return (url, file)
  }

  /**
   * Downloads a collection: reads its songs from the server (and pins its page for offline
   * browsing), then fetches every song not already saved. Throws when the list cannot be read.
   */
  func add(_ kind: DownloadKind, _ id: String, title: String? = nil) async throws {
    let generation = revisions.account
    try await awaitRestoredIndex()
    guard account != nil, generation == revisions.account, restoreTask == nil else { throw APIError.signedOut }
    let revision = revisions.begin(DownloadCollection.id(kind, id))
    try await readCollection(kind, id, title: title, revision: revision, checkSpace: true)
    Haptics.success()
  }

  /**
   * Says before the download starts that the songs it still has to fetch would not fit in what
   * the watch has free (an estimate from their length and the download quality), rather than
   * filling the watch and then waiting for room.
   */
  private func checkFits(_ collection: DownloadCollection, summaries: [TrackSummary], free: Int64?) throws {
    let durations = Dictionary(summaries.map { ($0.id, $0.durationMs) }, uniquingKeysWith: { first, _ in first })
    let needed = index.estimatedBytesToFetch(collection, durationsMs: durations, quality: settings.downloadQuality, inFlight: Set(transfers.keys))
    guard needed > 0, let free, !downloadFits(bytes: needed, free: free, incoming: incomingBytes) else { return }
    throw DownloadWontFit(needed: needed, free: free)
  }

  /// A phone receipt covers the durable plan, even when its song list must wait for the network.
  func request(_ kind: DownloadKind, _ id: String, title: String) async throws {
    let generation = revisions.account
    try await awaitRestoredIndex()
    try Task.checkCancellation()
    guard account != nil, generation == revisions.account else { throw APIError.signedOut }
    let key = DownloadCollection.id(kind, id)
    if reading[key] == nil, index.collections[key]?.isAwaitingList ?? true {
      _ = revisions.begin(key)
      index.request(kind, id, title: title)
      listRetries[key] = nil
    }
    // A retry of a failed write must also commit an already-present collection.
    try await commitPhoneEdit(generation: generation)
  }

  private func commitPhoneEdit(generation: UInt64) async throws {
    guard let commit = writeManifest() else { throw APIError.signedOut }
    onChange?()
    pump()
    try await commit.value
    try Task.checkCancellation()
    guard generation == revisions.account else { throw APIError.cancelled }
  }

  /// Waits until the song lists being read now are in, for at most `limit`.
  func listsRead(within limit: Duration) async {
    let deadline = ContinuousClock.now + limit
    while !Task.isCancelled, restoring || !reading.isEmpty, ContinuousClock.now < deadline {
      do { try await Task.sleep(for: .milliseconds(200)) } catch { return }
    }
  }

  func remove(_ kind: DownloadKind, _ id: String) {
    if restoreTask != nil { deferredEdits.append { self.remove(kind, id) }; return }
    removeFromIndex(kind, id)
    changed(immediate: true)
    pump()
  }

  func removeDurable(_ kind: DownloadKind, _ id: String) async throws {
    let generation = revisions.account
    try await awaitRestoredIndex()
    try Task.checkCancellation()
    guard account != nil, generation == revisions.account else { throw APIError.signedOut }
    removeFromIndex(kind, id)
    try await commitPhoneEdit(generation: generation)
  }

  private func removeFromIndex(_ kind: DownloadKind, _ id: String) {
    let key = DownloadCollection.id(kind, id)
    _ = revisions.begin(key)
    reading[key] = nil
    listRetries[key] = nil
    if artworkCollection == key { cancelArtwork() }
    pendingArtwork.remove(key)
    let pinned = index.collection(kind, id)?.pinnedKeys ?? []
    let deleted = index.remove(kind, id)
    delete(deleted)
    cancelUnneeded()
    releaseUnusedPins(pinned)
    discardArtwork()
  }

  func removeAll() {
    if restoring {
      // The on-disk index may still be unreadable. Reset its files as well as the visible index.
      cancelRestore()
      if let folder = accountFolder { removeFiles([folder]) }
      let generation = revisions.account
      Task {
        let tasks = await session.allTasks
        guard generation == revisions.account else { return }
        for task in tasks where task.taskDescription.flatMap({ transfers[$0]?.taskId }) != task.taskIdentifier {
          task.cancel()
        }
      }
      keptBytes = 0
      updateStorage()
    }
    revisions.invalidateAll()
    reading = [:]
    listRetries = [:]
    cancelArtwork()
    pendingArtwork.removeAll()
    let pinned = index.orderedCollections.flatMap(\.pinnedKeys)
    delete(index.removeAll())
    cancelUnneeded()
    releaseUnusedPins(pinned)
    discardArtwork()
    changed(immediate: true)
    pump()
  }

  /// Reads playlists, mixes and Liked Songs again and fetches what changed. `force` ignores when they were last read.
  func sync(force: Bool = false) async {
    let accountRevision = revisions.account
    await waitForRestore()
    guard restoreTask == nil, accountRevision == revisions.account, account != nil, network.isOnline, !Task.isCancelled else { return }
    if let syncTask {
      if force { forceSyncRequested = true }
      await syncTask.value
      return
    }
    forceSyncRequested = force
    let task = Task {
      // Capture revisions before suspending, so a removal or newer add always wins.
      let collections = index.orderedCollections.filter { [.playlist, .mix, .liked].contains($0.kind) && !$0.isAwaitingList }
      var skipped: [(DownloadCollection, DownloadRevisions.Read)] = []
      for (collection, planned) in collections.map({ ($0, revisions.read($0.id)) }) {
        if !forceSyncRequested, let at = collection.syncedAt, Date().timeIntervalSince(at) < 15 * 60 {
          skipped.append((collection, planned))
          continue
        }
        await syncCollection(collection, planned: planned)
      }
      if forceSyncRequested {
        for (collection, planned) in skipped { await syncCollection(collection, planned: planned) }
      }
      if revisions.account == accountRevision { syncTask = nil; pump() }
    }
    syncTask = task
    await task.value
  }

  private func syncCollection(_ collection: DownloadCollection, planned: DownloadRevisions.Read) async {
    while !Task.isCancelled, requestedTasks.count >= concurrent, let task = requestedTasks.values.first { await task.value }
    guard !Task.isCancelled, revisions.isCurrent(planned), network.isOnline else { return }
    let revision = revisions.begin(collection.id)
    try? await readCollection(collection.kind, collection.entityId, title: collection.title, revision: revision)
  }

  func retryFailed() {
    if restoreTask != nil { deferredEdits.append { self.retryFailed() }; return }
    storageNeeded = nil
    listRetries = [:]
    index.retryFailed()
    changed()
    pump()
  }

  private func readRequested() {
    let limit = concurrent - (syncTask == nil ? 0 : 1)
    guard requestedTasks.count < limit else { return }
    let now = Date()
    for waiting in index.awaitingList where reading[waiting.id] == nil && (listRetries[waiting.id]?.at ?? .distantPast) <= now {
      let revision = revisions.begin(waiting.id)
      reading[waiting.id] = revision
      let id = UUID()
      requestedTasks[id] = Task {
        await readRequested(waiting, revision: revision)
        requestedTasks[id] = nil
        if !Task.isCancelled, network.isOnline { readRequested() }
      }
      if requestedTasks.count >= limit { break }
    }
  }

  private func readRequested(_ waiting: DownloadCollection, revision: DownloadRevisions.Read) async {
    defer { if reading[waiting.id] == revision { reading[waiting.id] = nil } }
    guard revisions.isCurrent(revision) else { return }
    do {
      try await readCollection(waiting.kind, waiting.entityId, title: waiting.title, revision: revision)
      if revisions.isCurrent(revision) { listRetries[waiting.id] = nil }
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

  private func readCollection(_ kind: DownloadKind, _ id: String, title: String?, revision: DownloadRevisions.Read,
                              checkSpace: Bool = false) async throws {
    guard let cache else { throw APIError.signedOut }
    let generation = revisions.account
    var detailKey: String?
    func fetchDetail<T>(_ endpoint: Endpoint<T>) async throws -> T {
      let key = endpoint.cacheKey
      detailKey = key
      temporaryPins[key, default: 0] += 1
      if temporaryPins[key] == 1 { setPinned([key], true) }
      await pinTask?.value
      try Task.checkCancellation()
      guard revisions.isCurrent(revision) else { throw APIError.cancelled }
      return try await cache.fetch(endpoint)
    }
    defer {
      if generation == revisions.account, let key = detailKey, let count = temporaryPins[key] {
        temporaryPins[key] = count == 1 ? nil : count - 1
        if count == 1, index.collections[revision.collection]?.pinnedKeys.contains(key) != true {
          releaseUnusedPins([key])
        }
      }
    }
    let collection: DownloadCollection
    let summaries: [TrackSummary]
    switch kind {
    case .album:
      let endpoint = Endpoint<AlbumDetail>.album(id)
      let album = try await fetchDetail(endpoint)
      let playable = album.tracks.filter { $0.availability == .server && !$0.blocked }
      collection = DownloadCollection(kind: .album, entityId: id, title: album.title, subtitle: album.artistCredit, artwork: album.artwork, tracks: playable.map(TrackRef.init), syncedAt: Date(), pinnedKeys: [endpoint.cacheKey])
      summaries = album.tracks
    case .playlist:
      let endpoint = Endpoint<PlaylistDetail>.playlist(id)
      let playlist = try await fetchDetail(endpoint)
      let playable = playlist.tracks.filter { $0.availability == .server && !$0.blocked }
      collection = DownloadCollection(kind: .playlist, entityId: id, title: playlist.summary.name, subtitle: playlist.summary.ownerName, artwork: playlist.summary.artworks.first, tracks: playable.map(TrackRef.init), syncedAt: Date(), pinnedKeys: [endpoint.cacheKey])
      summaries = playlist.tracks
    case .mix:
      let endpoint = Endpoint<MixDetail>.mix(id)
      let mix = try await fetchDetail(endpoint)
      let playable = mix.tracks.filter { $0.availability == .server && !$0.blocked }
      collection = DownloadCollection(kind: .mix, entityId: id, title: mix.summary.name, subtitle: mix.summary.description, artwork: mix.summary.artworks.first, tracks: playable.map(TrackRef.init), syncedAt: Date(), pinnedKeys: [endpoint.cacheKey])
      summaries = mix.tracks
    case .liked:
      var all: [TrackSummary] = []
      var cursor: String?
      var keys: [String] = []
      var cursors = Set<String>()
      repeat {
        try Task.checkCancellation()
        let endpoint = Endpoint<Page<TrackSummary>>.likedTracks(limit: 200, cursor: cursor)
        let page: Page<TrackSummary>
        if cursor == nil {
          page = try await fetchDetail(endpoint)
          keys.append(endpoint.cacheKey)
        } else {
          page = try await cache.fetch(endpoint)
        }
        all += page.items
        cursor = page.nextCursor
      } while cursor.map({ cursors.insert($0).inserted }) == true && all.count < 10_000 && cursors.count < 10_000
      let playable = all.filter { $0.availability == .server && !$0.blocked }
      collection = DownloadCollection(kind: .liked, entityId: likedSongsId, title: title ?? "Liked Songs", artwork: nil, tracks: playable.map(TrackRef.init), syncedAt: Date(), pinnedKeys: keys)
      summaries = all
    case .track:
      let endpoint = Endpoint<TrackSummary>.track(id)
      let track = try await fetchDetail(endpoint)
      collection = DownloadCollection(kind: .track, entityId: id, title: track.title, subtitle: track.artistCredit, artwork: track.album?.artwork, tracks: track.availability == .server && !track.blocked ? [TrackRef(track)] : [], syncedAt: Date(), pinnedKeys: [endpoint.cacheKey])
      summaries = [track]
    }
    let free = checkSpace ? await Task.detached(priority: .utility) { DeviceStorage.freeBytes }.value : nil
    try Task.checkCancellation()
    guard revisions.isCurrent(revision) else { throw APIError.cancelled }
    if checkSpace { try checkFits(collection, summaries: summaries, free: free) }
    apply(collection, summaries: summaries)
  }

  private func apply(_ collection: DownloadCollection, summaries: [TrackSummary]) {
    let replacing = index.collections[collection.id] != nil
    let deleted = index.put(collection, summaries: summaries)
    if replacing { discardArtwork() }
    delete(deleted)
    tracks?.prime(summaries)
    cancelUnneeded()
    changed(immediate: true)
    if artworkCollection == collection.id { cancelArtwork() }
    pendingArtwork.insert(collection.id)
    pump()
  }

  private func releaseUnusedPins(_ keys: [String]) {
    guard !keys.isEmpty else { return }
    let retained = Set(index.collections.values.flatMap(\.pinnedKeys))
    setPinned(keys.filter { temporaryPins[$0] == nil && !retained.contains($0) }, false)
  }

  private func setPinned(_ keys: [String], _ pin: Bool) {
    guard let cache, !keys.isEmpty else { return }
    let previous = pinTask
    pinTask = Task {
      await previous?.value
      for key in keys { await cache.store.setPinned(key, pin) }
    }
  }

  /// One retention worker per account; queue collection ids while offline or waiting for Wi-Fi.
  private func pumpArtwork() {
    guard let account, let directory = artworkDirectory else { return }
    if networkPause != nil, artworkCollection != nil { cancelArtwork() }
    guard artworkTask == nil, pruneArtwork || (networkPause == nil && !pendingArtwork.isEmpty) else { return }
    let generation = revisions.account
    artworkTask = Task {
      await artworkSetup?.value
      while !Task.isCancelled, revisions.account == generation {
        if pruneArtwork {
          pruneArtwork = false
          let removed = await ArtworkLoader.shared.discardKept(in: index, base: account.serverURL, directory: directory)
          if revisions.account == generation { keptBytes -= removed; updateStorage() }
          continue
        }
        guard networkPause == nil, let key = pendingArtwork.popFirst() else { break }
        guard let collection = index.collections[key] else { continue }
        artworkCollection = key
        let revision = revisions.read(key)
        let covers = Self.covers(collection, index: index)
        for cover in covers {
          for pixels in [160, 300] {
            guard !Task.isCancelled, revisions.isCurrent(revision), networkPause == nil else { break }
            let added = await ArtworkLoader.shared.keep(cover, pixels: pixels, base: account.serverURL,
                                                       allowsCellular: settings.downloadOnCellular, directory: directory)
            if revisions.account == generation, added > 0 { keptBytes += added; updateStorage() }
          }
          if Task.isCancelled || !revisions.isCurrent(revision) || networkPause != nil { break }
        }
        if !Task.isCancelled { artworkCollection = nil }
      }
      if !Task.isCancelled, revisions.account == generation { artworkTask = nil }
    }
  }

  private static func covers(_ collection: DownloadCollection, index: OfflineIndex) -> [Artwork] {
    var covers = [collection.artwork].compactMap { $0 }
    var seen = Set(covers.map(\.id))
    for ref in collection.tracks {
      if let art = index.summary(ref)?.album?.artwork, seen.insert(art.id).inserted { covers.append(art) }
      if covers.count == 200 { break }
    }
    return covers
  }

  private func cancelArtwork() {
    if let key = artworkCollection { pendingArtwork.insert(key) }
    artworkTask?.cancel()
    artworkTask = nil
    artworkCollection = nil
  }

  private func discardArtwork() { pruneArtwork = true }

  // MARK: Fetching

  /// Starts as many songs as the policy and the concurrency allow.
  func pump() {
    guard account != nil, let cache else { return }
    // A song list is small: it is read on any connection, and the songs follow the download policy.
    guard !restoring else { return }
    if network.isOnline { readRequested() }
    pumpArtwork()
    let allowsCellular = settings.downloadOnCellular
    let obsolete = transfers.filter { ($0.value.allowsCellular ?? false) != allowsCellular }
    cancelTransfers(Set(obsolete.keys), requeue: true)
    if let reason = networkPause {
      pausedReason = index.hasWork ? reason : nil
      return
    }
    if let needed = storageNeeded, index.pending[needed.key] != nil {
      pausedReason = .storage
      if spaceCheck == nil {
        spaceCheck = Task {
          let free = await Task.detached(priority: .utility) { DeviceStorage.freeBytes }.value
          guard !Task.isCancelled else { return }
          spaceCheck = nil
          if storageNeeded?.key == needed.key, canFit(needed.bytes, free: free) {
            storageNeeded = nil
            pump()
          }
        }
      }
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
        let free = await Task.detached(priority: .utility) { DeviceStorage.freeBytes }.value
        guard self.resolving[ref.key] == requestId else { return }
        await self.fetchFile(ref, descriptor, renewals: renewals, free: free)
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

  private func fetchFile(_ ref: TrackRef, _ descriptor: PlaybackDescriptor, renewals: Int, free: Int64?) async {
    resolving[ref.key] = nil
    guard let account, index.pending[ref.key] != nil else { return }
    guard networkPause == nil else { return pump() }
    guard let url = resolveStreamURL(base: account.serverURL, descriptor.url) else {
      index.failed(ref, message: "The server gave an invalid download address.", refusal: true)
      changed()
      return pump()
    }
    let bytes = Int64(descriptor.bytes ?? 0)
    guard canFit(bytes, free: free) else { return waitForSpace(ref, bytes: bytes) }
    var request = URLRequest(url: url)
    request.allowsCellularAccess = settings.downloadOnCellular
    request.allowsExpensiveNetworkAccess = settings.downloadOnCellular
    let task = session.downloadTask(with: request)
    task.taskDescription = ref.key
    if let bytes = descriptor.bytes { task.countOfBytesClientExpectsToReceive = Int64(bytes) }
    transfers[ref.key] = Transfer(ref: ref, descriptor: descriptor, taskId: task.taskIdentifier, renewals: renewals, allowsCellular: settings.downloadOnCellular)
    index.started(ref, expected: descriptor.bytes.map(Int64.init))
    // This is a suspended task. A failed commit must never let it start without a binding.
    guard let commit = writeManifest() else { task.cancel(); return }
    do {
      try await commit.value
      guard transfers[ref.key]?.taskId == task.taskIdentifier else { task.cancel(); return }
      task.resume()
      onChange?()
    } catch {
      task.cancel()
      guard transfers[ref.key]?.taskId == task.taskIdentifier else { return }
      transfers[ref.key] = nil
      if Self.outOfSpace(error) { waitForSpace(ref, bytes: bytes) }
      else { index.failed(ref, message: "The watch couldn’t save the download list.", refusal: false); changed() }
      pump()
    }
  }

  fileprivate func progressed(key: String, taskId: Int, received: Int64, expected: Int64) {
    guard let transfer = transfers[key], transfer.taskId == taskId else { return }
    activeBytes[key] = .downloading(received: received, expected: expected > 0 ? expected : transfer.descriptor.bytes.map(Int64.init))
  }

  /// A delegate event completes only after the move and the resulting manifest commit.
  fileprivate func finished(key: String, taskId: Int, temporary: URL?, status: Int?, error: Error?) async {
    await restoreTask?.value
    guard let transfer = transfers[key], transfer.taskId == taskId else {
      if let temporary { removeFiles([temporary]) }
      return
    }
    if let temporary, let status, (200..<300).contains(status), let folder = filesFolder {
      // Unique names let an obsolete completion safely clean up after a remove followed by an add.
      let name = UUID().uuidString + "." + transfer.descriptor.fileExtension
      let destination = folder.appendingPathComponent(name)
      let install = disk {
        let bytes = try temporary.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try FileManager.default.moveItem(at: temporary, to: destination)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        var excluded = destination
        try? excluded.setResourceValues(values)
        return Int64(bytes)
      }
      do {
        let bytes = try await install.value
        guard transfers[key]?.taskId == taskId else { removeFiles([destination]); return }
        let file = DownloadedFile(ref: transfer.ref, fileName: name, bytes: bytes, descriptor: transfer.descriptor)
        if index.finished(file, summary: tracks?.peek(transfer.ref.trackId, transfer.ref.albumId)) {
          trackIdsByName[name] = transfer.ref.trackId
          updateStorage()
          onFilesChanged?([transfer.ref.trackId])
        } else { removeFiles([destination]) }
      } catch {
        removeFiles([temporary])
        guard transfers[key]?.taskId == taskId else { return }
        if Self.outOfSpace(error) { waitForSpace(transfer.ref, bytes: Int64(transfer.descriptor.bytes ?? 0)) }
        else { index.failed(transfer.ref, message: "The watch couldn’t save the file.", refusal: false) }
      }
    } else {
      if let temporary { removeFiles([temporary]) }
      failed(transfer, status: status, error: error)
    }
    transfers[key] = nil
    activeBytes[key] = nil
    let commit = writeManifest()
    onChange?()
    pump()
    _ = await commit?.result // Errors are logged by the writer and the next commit retries the full snapshot.
  }

  private static func outOfSpace(_ error: Error) -> Bool {
    let ns = error as NSError
    return ns.domain == NSCocoaErrorDomain && ns.code == NSFileWriteOutOfSpaceError
  }

  private func failed(_ transfer: Transfer, status: Int?, error: Error?) {
    if let error, Self.outOfSpace(error) { return waitForSpace(transfer.ref, bytes: Int64(transfer.descriptor.bytes ?? 0)) }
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
    for key in keys where activeBytes[key] != nil { activeBytes[key] = nil }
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

  private var filesFolder: URL? { accountFolder?.appendingPathComponent("files", isDirectory: true) }
  private var artworkDirectory: URL? { accountFolder?.appendingPathComponent("artwork", isDirectory: true) }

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
      if case .downloading(let received, let expected) = activeBytes[transfer.ref.key] ?? index.pending[transfer.ref.key] {
        return max(0, (expected ?? 0) - received)
      }
      return Int64(transfer.descriptor.bytes ?? 0)
    }
  }

  private func canFit(_ bytes: Int64, free: Int64?) -> Bool {
    guard let free else { return true }
    return downloadFits(bytes: bytes, free: free, incoming: incomingBytes)
  }

  private func waitForSpace(_ ref: TrackRef, bytes: Int64) {
    index.requeue(ref)
    storageNeeded = (ref.key, bytes)
    pausedReason = .storage
    changed()
  }

  private func delete(_ names: [String]) {
    guard !names.isEmpty, let folder = filesFolder else { return }
    let removed = Set(names.compactMap { trackIdsByName.removeValue(forKey: $0) })
    removeFiles(names.map { folder.appendingPathComponent($0) })
    updateStorage()
    onFilesChanged?(removed)
  }

  private func updateStorage() {
    let bytes = index.totalBytes + keptBytes
    if storageBytes != bytes { storageBytes = bytes }
  }

  /// Submit in main-actor order, including across account switches. Only the worker touches disk.
  private func disk<T: Sendable>(_ operation: @escaping @Sendable () throws -> T) -> Task<T, Error> {
    let previous = diskTail
    let next = Task.detached(priority: .utility) {
      await previous?.value
      return try operation()
    }
    diskTail = Task { _ = await next.result }
    return next
  }

  private nonisolated static func unlink(_ url: URL) {
    do { try FileManager.default.removeItem(at: url) }
    catch let error as NSError where error.domain == NSCocoaErrorDomain && error.code == NSFileNoSuchFileError { return }
    catch { downloadLog.error("Could not remove a download file: \(error.localizedDescription, privacy: .public)") }
  }

  private func removeFiles(_ urls: [URL]) {
    _ = disk { for url in urls { Self.unlink(url) } }
  }

  private nonisolated static func restore(from folder: URL) throws -> (manifest: Manifest, trackIdsByName: [String: String]) {
    func read<T: Decodable>(_ name: String, ifCorrupt empty: T) throws -> T? {
      let url = folder.appendingPathComponent(name)
      do { return try JSONDecoder().decode(T.self, from: Data(contentsOf: url)) }
      catch let error as NSError where error.domain == NSCocoaErrorDomain && error.code == NSFileReadNoSuchFileError { return nil }
      catch is DecodingError {
        let stem = url.deletingPathExtension()
        var backup = stem.appendingPathExtension("corrupt.json")
        if FileManager.default.fileExists(atPath: backup.path) {
          backup = stem.appendingPathExtension("corrupt-\(UUID().uuidString).json")
        }
        try FileManager.default.moveItem(at: url, to: backup)
        downloadLog.error("Saved malformed download metadata as \(backup.lastPathComponent, privacy: .public)")
        return empty
      }
    }
    var manifest: Manifest
    if let saved = try read("manifest.json", ifCorrupt: Manifest(index: .init(), transfers: [:])) {
      manifest = saved
      // The migrated manifest is readable. Retire the legacy files once at launch.
      unlink(folder.appendingPathComponent("index.json"))
      unlink(folder.appendingPathComponent("transfers.json"))
    } else {
      manifest = try Manifest(index: read("index.json", ifCorrupt: OfflineIndex()) ?? .init(),
                              transfers: read("transfers.json", ifCorrupt: [String: Transfer]()) ?? [:])
    }
    func contents(_ directory: String) throws -> [URL] {
      do {
        return try FileManager.default.contentsOfDirectory(at: folder.appendingPathComponent(directory), includingPropertiesForKeys: [.fileSizeKey])
      } catch let error as NSError where error.domain == NSCocoaErrorDomain && error.code == NSFileReadNoSuchFileError { return [] }
    }
    let songs = try contents("files")
    manifest.index.requeueMissingFiles(present: Set(songs.map(\.lastPathComponent)))
    let names = Dictionary(manifest.index.files.values.map { ($0.fileName, $0.ref.trackId) }, uniquingKeysWith: { first, _ in first })
    for file in songs where names[file.lastPathComponent] == nil { unlink(file) }
    manifest.index.requeueAll()
    manifest.transfers = manifest.transfers.filter { manifest.index.pending[$0.key] != nil }
    for transfer in manifest.transfers.values { manifest.index.started(transfer.ref, expected: transfer.descriptor.bytes.map(Int64.init)) }
    return (manifest, names)
  }

  private func changed(immediate: Bool = false) {
    if immediate { writeManifest() } else { save() }
    onChange?()
  }

  private func save(after delay: Duration = .milliseconds(300)) {
    saveTask?.cancel()
    saveTask = Task { [weak self] in
      do { try await Task.sleep(for: delay) } catch { return }
      self?.writeManifest()
    }
  }

  @discardableResult
  private func writeManifest() -> Task<Void, Error>? {
    guard restoreTask == nil, let folder = accountFolder else { return nil }
    saveTask?.cancel()
    let snapshot = Manifest(index: index, transfers: transfers)
    let generation = revisions.account
    latestWrite &+= 1
    let write = latestWrite
    let commit = disk {
      do {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try JSONEncoder().encode(snapshot).write(to: folder.appendingPathComponent("manifest.json"), options: .atomic)
      } catch {
        downloadLog.error("Could not commit the download manifest: \(error.localizedDescription, privacy: .public)")
        throw error
      }
    }
    Task {
      let result = await commit.result
      guard generation == revisions.account, write == latestWrite else { return }
      switch result {
      case .success:
        retryWriteAfter = 1
        if batchNeedsCommit, !restoring { completeBackgroundBatch() }
      case .failure:
        save(after: .seconds(retryWriteAfter))
        retryWriteAfter = min(60, retryWriteAfter * 2)
      }
    }
    return commit
  }

  private func makeSession() -> URLSession {
    let configuration: URLSessionConfiguration
    #if DEBUG
      // Simulator tests can opt in to in-process transfers.
      configuration = ProcessInfo.processInfo.environment["SQUIRMY_FOREGROUND_DOWNLOADS"] == "1"
        ? .default : .background(withIdentifier: Self.sessionIdentifier)
    #else
      configuration = .background(withIdentifier: Self.sessionIdentifier)
    #endif
    configuration.sessionSendsLaunchEvents = true
    configuration.isDiscretionary = false
    configuration.httpCookieStorage = nil
    configuration.urlCache = nil
    return URLSession(configuration: configuration, delegate: delegate, delegateQueue: delegate.queue)
  }

  /// SwiftUI's background task owns the execution time until the delegate drains its batch.
  func handleBackgroundEvents(for identifier: String) async {
    guard identifier == Self.sessionIdentifier else { return }
    if !restoring { _ = session }
    if deliveredBackgroundEvents { deliveredBackgroundEvents = false; return }
    let id = UUID()
    await withTaskCancellationHandler {
      await withCheckedContinuation { continuation in
        if Task.isCancelled { continuation.resume() }
        else { backgroundWaiters[id] = continuation }
      }
    } onCancel: {
      Task { @MainActor in
        if let waiter = self.backgroundWaiters.removeValue(forKey: id) {
          self.backgroundWaitExpired = self.backgroundWaiters.isEmpty
          waiter.resume()
        }
      }
    }
  }

  fileprivate func eventsFinished() async {
    await restoreTask?.value
    batchNeedsCommit = true
    if restoring { return } // Reconciliation will flush and deliver this batch.
    if let commit = writeManifest() {
      _ = await commit.result
    } else {
      // A signed-out launch can still receive the last cancelled task's temporary file.
      await diskTail?.value
      completeBackgroundBatch()
    }
  }

  private func completeBackgroundBatch() {
    batchNeedsCommit = false
    deliveredBackgroundEvents = backgroundWaiters.isEmpty && !backgroundWaitExpired
    backgroundWaitExpired = false
    for waiter in backgroundWaiters.values { waiter.resume() }
    backgroundWaiters.removeAll()
    backgroundCompletion?()
    backgroundCompletion = nil
  }
}

/// URLSession calls the delegate on its serial queue. The task chain preserves this order
/// across suspension points (especially an install/manifest write followed by the batch end).
private final class DownloadDelegate: NSObject, URLSessionDownloadDelegate, @unchecked Sendable {
  weak var owner: DownloadService?
  let queue: OperationQueue = {
    let queue = OperationQueue()
    queue.name = "squirmy.download.events"
    queue.maxConcurrentOperationCount = 1
    return queue
  }()

  private var tail: Task<Void, Never>?
  private var lastProgress: [Int: (at: ContinuousClock.Instant, received: Int64)] = [:]

  private func enqueue(_ action: @escaping @MainActor @Sendable () async -> Void) {
    let previous = tail
    tail = Task { @MainActor in
      await previous?.value
      await action()
    }
  }

  func afterPendingEvents(_ action: @escaping @MainActor @Sendable () -> Void) {
    queue.addOperation { self.enqueue(action) }
  }

  func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64, totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
    guard let key = downloadTask.taskDescription else { return }
    let id = downloadTask.taskIdentifier
    let now = ContinuousClock.now
    if let last = lastProgress[id], now - last.at < .milliseconds(350),
       totalBytesExpectedToWrite <= 0 || Double(totalBytesWritten - last.received) < 0.02 * Double(totalBytesExpectedToWrite) { return }
    lastProgress[id] = (now, totalBytesWritten)
    enqueue { [weak owner] in owner?.progressed(key: key, taskId: id, received: totalBytesWritten, expected: totalBytesExpectedToWrite) }
  }

  func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
    guard let key = downloadTask.taskDescription else { return }
    let status = (downloadTask.response as? HTTPURLResponse)?.statusCode
    // URLSession deletes this location on return. Claim it synchronously on the delegate queue.
    let kept = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    let id = downloadTask.taskIdentifier
    do {
      try FileManager.default.moveItem(at: location, to: kept)
      enqueue { [weak owner] in await owner?.finished(key: key, taskId: id, temporary: kept, status: status, error: nil) }
    } catch {
      enqueue { [weak owner] in await owner?.finished(key: key, taskId: id, temporary: nil, status: status, error: error) }
    }
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    let id = task.taskIdentifier
    lastProgress[id] = nil
    guard let error, let key = task.taskDescription else { return }
    let status = (task.response as? HTTPURLResponse)?.statusCode
    enqueue { [weak owner] in await owner?.finished(key: key, taskId: id, temporary: nil, status: status, error: error) }
  }

  func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
    enqueue { [weak owner] in await owner?.eventsFinished() }
  }
}
