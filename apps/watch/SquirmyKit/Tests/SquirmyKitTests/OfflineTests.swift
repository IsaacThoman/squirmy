import Foundation
import Testing
@testable import SquirmyKit

private func ref(_ n: Int, album: String? = "al") -> TrackRef { TrackRef(trackId: "t\(n)", albumId: album) }

private func summary(_ n: Int) -> TrackSummary {
  TrackSummary(id: "t\(n)", title: "Song \(n)", artistCredit: "Artist", durationMs: 1000, album: AlbumRef(id: "al", title: "Album"))
}

private func descriptor(_ n: Int) -> PlaybackDescriptor {
  PlaybackDescriptor(trackId: "t\(n)", fileId: "f\(n)", url: "/api/v1/stream/f\(n)?sig=secret", expiresAt: "2026-12-05T12:00:00.000Z", mime: "audio/flac", codec: "flac", durationMs: 1000)
}

private func file(_ n: Int, bytes: Int64 = 100) -> DownloadedFile {
  DownloadedFile(ref: ref(n), fileName: "t\(n).flac", bytes: bytes, descriptor: descriptor(n))
}

private func album(_ id: String, _ tracks: [Int]) -> DownloadCollection {
  DownloadCollection(kind: .album, entityId: id, title: id, tracks: tracks.map { ref($0) })
}

@Suite("offline index")
struct OfflineIndexTests {
  @Test func queuesEverySongOnceInCollectionOrder() {
    var index = OfflineIndex()
    index.put(album("a", [1, 2, 2, 3]), summaries: [summary(1), summary(2), summary(9)])
    #expect(index.collection(.album, "a")?.tracks.count == 3)
    #expect(index.nextToDownload(limit: 10) == [ref(1), ref(2), ref(3)])
    #expect(index.nextToDownload(limit: 2, inFlight: [ref(1).key]) == [ref(2), ref(3)])
    // Only songs it needs keep a summary.
    #expect(index.summary(ref(1))?.title == "Song 1")
    #expect(index.summary(ref(9)) == nil)
    #expect(index.progress(of: "album:a")?.state == .queued)
  }

  @Test func estimatesOnlyTheSongsStillToFetchEachOnce() {
    var index = OfflineIndex()
    index.put(album("a", [1]))
    index.finished(file(1))
    // Song 1 is saved, song 2 is listed twice, song 3 is already downloading for another collection.
    let playlist = DownloadCollection(kind: .playlist, entityId: "p", title: "P", tracks: [ref(1), ref(2), ref(2), ref(3), ref(4)])
    let durations = ["t1": 60_000, "t2": 60_000, "t3": 60_000, "t4": 60_000]
    let oneSong = estimatedDownloadBytes(durationMs: 60_000, quality: .high)
    #expect(index.estimatedBytesToFetch(playlist, durationsMs: durations, quality: .high, inFlight: [ref(3).key]) == 2 * oneSong)
    #expect(index.estimatedBytesToFetch(playlist, durationsMs: durations, quality: .high, inFlight: []) == 3 * oneSong)
  }

  @Test func reservesSpaceForTheAlbumVersionTheDownloaderWillFetch() {
    var index = OfflineIndex()
    index.put(album("a", [1]))
    index.finished(file(1))
    let other = ref(1, album: "other")
    let playlist = DownloadCollection(kind: .playlist, entityId: "p", title: "P", tracks: [ref(1), other, other])
    let durations = ["t1": 60_000]
    let needed = index.estimatedBytesToFetch(playlist, durationsMs: durations, quality: .high, inFlight: [])
    #expect(needed == 1_920_000)
    #expect(!downloadFits(bytes: needed, free: 17_000_000, incoming: []))
    #expect(index.estimatedBytesToFetch(playlist, durationsMs: durations, quality: .high, inFlight: [other.key]) == 0)
    index.put(playlist)
    #expect(index.nextToDownload(limit: 5) == [other])
  }

  @Test func countsProgressAndBytes() {
    var index = OfflineIndex()
    index.put(album("a", [1, 2]))
    index.started(ref(1), expected: 200)
    index.progressed(ref(1), received: 100, expected: 200)
    var progress = index.progress(of: "album:a")!
    #expect(progress.state == .downloading)
    #expect(progress.fraction == 0.25)
    let first = index.finished(file(1, bytes: 200))
    let second = index.finished(file(2, bytes: 300))
    #expect(first && second)
    progress = index.progress(of: "album:a")!
    #expect(progress.done == 2)
    #expect(progress.bytes == 500)
    #expect(progress.state == .done)
    #expect(index.totalBytes == 500)
    #expect(!index.hasWork)
  }

  @Test func keepsASharedSongUntilNoCollectionNeedsIt() {
    var index = OfflineIndex()
    index.put(album("a", [1, 2]))
    index.put(DownloadCollection(kind: .playlist, entityId: "p", title: "P", tracks: [ref(2), ref(3)]))
    index.finished(file(1))
    index.finished(file(2))
    index.finished(file(3))
    let removedAlbum = index.remove(.album, "a")
    #expect(removedAlbum == ["t1.flac"])
    #expect(index.file(trackId: "t2", albumId: "al") != nil)
    let removedPlaylist = index.remove(.playlist, "p")
    #expect(removedPlaylist == ["t2.flac", "t3.flac"])
    #expect(index.files.isEmpty)
    #expect(index.orderedCollections.isEmpty)
  }

  @Test func restoresLikedSongsInLikeOrderBeyondThePinnedPage() throws {
    var index = OfflineIndex()
    index.put(album("other", [1, 999]), summaries: [summary(1), summary(999)])
    index.finished(file(999))
    index.finished(file(1))
    #expect(index.downloadedLikedSongs == nil)
    let ids = (1...250).reversed()
    let liked = DownloadCollection(kind: .liked, entityId: likedSongsId, title: "Liked Songs", tracks: ids.map { ref($0) })
    index.put(liked, summaries: ids.map(summary))
    index.finished(file(250))
    let restored = try JSONDecoder().decode(OfflineIndex.self, from: JSONEncoder().encode(index))
    #expect(restored.downloadedLikedSongs?.map(\.id) == ["t250", "t1"])
  }

  @Test func restores550DownloadedLikedSongsInLikeOrderFor500SongPlaybackSelection() throws {
    var index = OfflineIndex()
    let ids = Array((1...550).reversed())
    let liked = DownloadCollection(kind: .liked, entityId: likedSongsId, title: "Liked Songs", tracks: ids.map { ref($0) })
    index.put(liked, summaries: ids.map(summary))
    for id in ids { index.finished(file(id)) }
    let restored = try JSONDecoder().decode(OfflineIndex.self, from: JSONEncoder().encode(index))
    let songs = try #require(restored.downloadedLikedSongs)
    #expect(songs.count == 550)
    #expect(Array(songs.prefix(ResponseCache.likedSongsPlaybackLimit)).map(\.id) == ids.prefix(500).map { "t\($0)" })
  }

  @Test func syncDropsSongsLeftOutAndQueuesNewOnes() {
    var index = OfflineIndex()
    index.put(DownloadCollection(kind: .liked, entityId: likedSongsId, title: "Liked Songs", tracks: [ref(1), ref(2)]))
    index.finished(file(1))
    index.finished(file(2))
    let deleted = index.put(DownloadCollection(kind: .liked, entityId: likedSongsId, title: "Liked Songs", tracks: [ref(2), ref(4)]))
    #expect(deleted == ["t1.flac"])
    #expect(index.nextToDownload(limit: 5) == [ref(4)])
    #expect(index.orderedCollections.count == 1)
  }

  @Test func finishingASongNoLongerNeededSaysSo() {
    var index = OfflineIndex()
    index.put(album("a", [1]))
    index.started(ref(1))
    index.remove(.album, "a")
    let kept = index.finished(file(1))
    #expect(!kept)
    #expect(index.files.isEmpty)
  }

  @Test func backsOffFailuresAndGivesUpOnRefusals() {
    var index = OfflineIndex()
    let now = Date(timeIntervalSince1970: 1_000_000)
    index.put(album("a", [1, 2]))
    index.failed(ref(1), message: "timeout", refusal: false, now: now)
    index.failed(ref(2), message: "gone", refusal: true, now: now)
    #expect(index.nextToDownload(now: now, limit: 5).isEmpty)
    #expect(index.nextRetry == now.addingTimeInterval(30))
    #expect(index.nextToDownload(now: now.addingTimeInterval(31), limit: 5) == [ref(1)])
    index.failed(ref(1), message: "timeout", refusal: false, now: now)
    #expect(index.nextRetry == now.addingTimeInterval(60))
    #expect(index.progress(of: "album:a")?.unavailable == 1)
    #expect(index.progress(of: "album:a")?.state == .failed)
    for _ in 0..<OfflineIndex.maxAttempts { index.failed(ref(1), message: "timeout", refusal: false, now: now) }
    #expect(!index.hasWork)
    index.retryFailed()
    #expect(index.nextToDownload(now: now, limit: 5) == [ref(1), ref(2)])
  }

  @Test func requeuesTransfersOnLaunch() {
    var index = OfflineIndex()
    index.put(album("a", [1]))
    index.started(ref(1))
    #expect(index.nextToDownload(limit: 5).isEmpty)
    index.requeueAll()
    #expect(index.nextToDownload(limit: 5) == [ref(1)])
  }

  @Test func resumesKnownTasksAndRequeuesMissingOnesFromTheSavedIndex() throws {
    var index = OfflineIndex()
    index.put(album("a", [1, 2, 3]))
    index.started(ref(1))
    index.started(ref(2))
    index.finished(file(3))
    var restored = try JSONDecoder().decode(OfflineIndex.self, from: JSONEncoder().encode(index))
    restored.requeueAll()
    restored.started(ref(1)) // The OS still has this task.
    #expect(restored.nextToDownload(limit: 5) == [ref(2)])
    #expect(restored.file(trackId: "t3", albumId: "al")?.fileName == "t3.flac")
    restored.requeueMissingFiles(present: [])
    #expect(restored.nextToDownload(limit: 5) == [ref(2), ref(3)])
  }

  @Test func keepsTheRetryCountAcrossAManifestRoundTripAndANewTransfer() throws {
    var index = OfflineIndex()
    index.put(album("a", [1]))
    let now = Date(timeIntervalSince1970: 1_000_000)
    index.failed(ref(1), message: "timeout", refusal: false, now: now)
    index.started(ref(1))
    var restored = try JSONDecoder().decode(OfflineIndex.self, from: JSONEncoder().encode(index))
    restored.requeueAll()
    restored.started(ref(1))
    restored.failed(ref(1), message: "timeout", refusal: false, now: now)
    #expect(restored.nextRetry == now.addingTimeInterval(60))
  }

  @Test func waitsThroughNetworkChangesUntilTheConnectionIsAllowed() {
    #expect(DownloadPauseReason.network(online: false, cellular: false, allowsCellular: true) == .offline)
    #expect(DownloadPauseReason.network(online: true, cellular: true, allowsCellular: false) == .cellular)
    #expect(DownloadPauseReason.network(online: true, cellular: false, allowsCellular: false) == nil)
    #expect(DownloadPauseReason.network(online: true, cellular: true, allowsCellular: true) == nil)
  }

  @Test func keepsARequestUntilItsSongListIsRead() throws {
    var index = OfflineIndex()
    index.request(.album, "a", title: "A")
    #expect(index.isDownloaded(.album, "a"))
    #expect(index.progress(of: "album:a")?.state == .queued)
    #expect(index.progress(of: "album:a")?.fraction == 0)
    #expect(index.awaitingList.map(\.id) == ["album:a"])
    #expect(index.hasWork)
    let restored = try JSONDecoder().decode(OfflineIndex.self, from: JSONEncoder().encode(index))
    #expect(restored.awaitingList.map(\.id) == ["album:a"])
    index.put(DownloadCollection(kind: .album, entityId: "a", title: "A", tracks: [ref(1)], syncedAt: Date()))
    #expect(index.awaitingList.isEmpty)
    #expect(index.nextToDownload(limit: 5) == [ref(1)])
    // Asking again for one already held leaves it as it is.
    index.request(.album, "a", title: "Other")
    #expect(index.collection(.album, "a")?.title == "A")
    #expect(index.collection(.album, "a")?.tracks == [ref(1)])
  }

  @Test func showsARequestTheServerRefusedAsFailedUntilRetried() {
    var index = OfflineIndex()
    index.request(.mix, "m", title: "Mix")
    index.refusedList("mix:m", message: "Gone")
    #expect(index.progress(of: "mix:m")?.state == .failed)
    #expect(index.awaitingList.isEmpty)
    #expect(!index.hasWork)
    index.retryFailed()
    #expect(index.awaitingList.map(\.id) == ["mix:m"])
    index.remove(.mix, "m")
    #expect(index.orderedCollections.isEmpty)
  }

  @Test func batchesALargeManifestInOrderAndOverlaysOnlyActiveTransfers() throws {
    var index = OfflineIndex()
    let count = 5000
    index.put(album("large", Array(0..<count)))
    index.put(album("shared", [1, 33, 33]))
    let first = ref(0)
    index.failed(first, message: "retry later", refusal: false, now: .now)
    let source = descriptor(1)
    for start in stride(from: 1, to: 4993, by: 32) {
      let batch = index.nextToDownload(now: .distantPast, limit: 32)
      #expect(batch == (start..<start + 32).map { ref($0) })
      for track in batch { index.finished(DownloadedFile(ref: track, fileName: track.key, bytes: 10, descriptor: source)) }
    }
    #expect(index.progress(of: "album:shared")?.bytes == 20)
    #expect(index.nextToDownload(now: .distantFuture, limit: 2, inFlight: [ref(4993).key]) == [first, ref(4994)])
    index.started(first, expected: 10)
    let serialized = try JSONEncoder().encode(index)
    let restored = try JSONDecoder().decode(OfflineIndex.self, from: serialized)
    #expect(restored == index)
    let overlay = [first.key: TrackDownloadState.downloading(received: 5, expected: 10)]
    let active = try #require(restored.progress(of: "album:large", activeTransfers: overlay))
    #expect(active.done == 4992)
    #expect(active.fraction == 4992.5 / 5000)
    #expect(restored.progress(of: "album:large")?.fraction == 4992.0 / 5000)
    #expect(restored.progress(of: "album:shared", activeTransfers: overlay)?.fraction == 1)
  }

  @Test func keepsEditionLookupAndTotalsInSyncAcrossReplacementAndRemoval() throws {
    var index = OfflineIndex()
    let a = ref(1), b = ref(1, album: "second")
    index.put(DownloadCollection(kind: .album, entityId: "a", title: "A", tracks: [a, b]))
    index.put(DownloadCollection(kind: .playlist, entityId: "p", title: "P", tracks: [b]))
    index.finished(file(1))
    index.finished(DownloadedFile(ref: b, fileName: "second", bytes: 200, descriptor: descriptor(1)))
    index.finished(DownloadedFile(ref: b, fileName: "second", bytes: 300, descriptor: descriptor(1)))
    #expect(index.progress(of: "album:a")?.bytes == 400)
    #expect(index.progress(of: "playlist:p")?.bytes == 300)
    index = try JSONDecoder().decode(OfflineIndex.self, from: JSONEncoder().encode(index))
    index.requeueMissingFiles(present: ["second"])
    #expect(index.file(trackId: a.trackId, albumId: a.albumId)?.fileName == "second")
    #expect(index.progress(of: "album:a")?.done == 1)
    #expect(index.totalBytes == 300)
    index.remove(.album, "a")
    #expect(index.file(trackId: a.trackId, albumId: nil)?.ref == b)
    #expect(index.remove(.playlist, "p") == ["second"])
    #expect(index.file(trackId: a.trackId, albumId: nil) == nil)
    #expect(index.totalBytes == 0)
  }

  @Test func playsAFileWithoutItsSignedURL() throws {
    let saved = file(1)
    #expect(saved.source.url == "")
    let local = saved.descriptor(fileURL: URL(fileURLWithPath: "/tmp/t1.flac"))
    #expect(local.url == "file:///tmp/t1.flac")
    #expect(local.expiresAtMs > Date().timeIntervalSince1970 * 1000)
    // Any copy of the recording plays when the album is not known.
    var index = OfflineIndex()
    index.put(album("a", [1]))
    index.finished(saved)
    #expect(index.file(trackId: "t1", albumId: nil)?.fileName == "t1.flac")
    let data = try JSONEncoder().encode(index)
    #expect(try JSONDecoder().decode(OfflineIndex.self, from: data) == index)
  }
}

@Suite("response store")
struct ResponseStoreTests {
  private func directory() -> URL {
    FileManager.default.temporaryDirectory.appendingPathComponent("squirmy-cache-\(UUID().uuidString)")
  }

  @Test func keepsAnswersAcrossInstancesAndInvalidatesByPrefix() async {
    let dir = directory()
    defer { try? FileManager.default.removeItem(at: dir) }
    let store = ResponseStore(directory: dir)
    await store.put("/albums/a", Data("{\"a\":1}".utf8))
    await store.put("/albums/b", Data("{\"b\":1}".utf8), pin: true)
    await store.put("/home?tz=UTC", Data("{}".utf8))
    let again = ResponseStore(directory: dir)
    #expect(await again.get("/albums/a")?.data == Data("{\"a\":1}".utf8))
    #expect(await again.isPinned("/albums/b"))
    await again.invalidate(prefixes: ["/albums/"])
    #expect(await again.get("/albums/a")?.savedAt == .distantPast)
    let home = await again.get("/home?tz=UTC")
    #expect(home.map { Date().timeIntervalSince($0.savedAt) < 60 } == true)
  }

  @Test(arguments: [false, true])
  func clearingCachedPagesKeepsDownloadedDetails(cold: Bool) async {
    let dir = directory()
    defer { try? FileManager.default.removeItem(at: dir) }
    let writer = ResponseStore(directory: dir)
    let album = Endpoint<AlbumDetail>.album("a").cacheKey
    let data = Data("saved album".utf8)
    await writer.put(album, data, pin: true)
    let keptBytes = await writer.size()
    await writer.put("/home", Data("browsing".utf8))

    let store = cold ? ResponseStore(directory: dir) : writer
    await store.clearUnpinned()
    #expect(await store.size() == keptBytes)
    for checked in [store, ResponseStore(directory: dir)] {
      #expect(await checked.isPinned(album))
      #expect(await checked.get(album)?.data == data)
      #expect(await checked.get("/home") == nil)
    }

    // Forgetting the entire account still removes its downloads' details.
    await store.clear()
    let cleared = ResponseStore(directory: dir)
    #expect(await cleared.get(album) == nil)
    #expect(await !cleared.isPinned(album))
  }

  @Test func prunesTheOldestUnpinnedAnswers() async {
    let dir = directory()
    defer { try? FileManager.default.removeItem(at: dir) }
    let store = ResponseStore(directory: dir, diskLimit: 2500)
    let big = Data(repeating: 0x20, count: 1000)
    await store.put("/pinned", big, pin: true)
    await store.put("/old", big)
    await store.invalidate(prefixes: ["/old"])
    await store.put("/new", big)
    await store.prune()
    #expect(await store.get("/pinned") != nil)
    #expect(await store.get("/new") != nil)
    let fresh = ResponseStore(directory: dir)
    #expect(await fresh.get("/old") == nil)
  }

  @Test func mapsServerQueryKeysToCachePaths() {
    #expect(cachePrefixes(forQueryKey: [.string("album"), .string("x")]) == ["/albums/x"])
    #expect(cachePrefixes(forQueryKey: [.string("library"), .string("items")]) == ["/library/items"])
    #expect(cachePrefixes(forQueryKey: [.string("home"), .string("mix"), .string("m")]) == ["/mixes/m"])
    #expect(cachePrefixes(forQueryKey: [.string("playlists"), .string("p")]) == ["/playlists/p"])
    #expect(cachePrefixes(forQueryKey: [.string("likes")]) == ["/me/likes/"])
    #expect(Endpoint<AlbumDetail>.album("x").cacheKey.hasPrefix(cachePrefixes(forQueryKey: [.string("album"), .string("x")])[0]))
  }
}

@Suite("download manifest")
struct DownloadManifestTests {
  @Test(arguments: ["manifest.json", "index.json", "transfers.json"])
  func unreadableMetadataPreservesDownloadsAndRecoveryFiles(_ damaged: String) throws {
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let files = folder.appendingPathComponent("files")
    try FileManager.default.createDirectory(at: files, withIntermediateDirectories: true)
    let song = files.appendingPathComponent("song.flac")
    try Data([1, 2]).write(to: song)
    let index = folder.appendingPathComponent("index.json")
    let transfers = folder.appendingPathComponent("transfers.json")
    try JSONEncoder().encode(OfflineIndex()).write(to: index)
    try Data("{}".utf8).write(to: transfers)
    let broken = folder.appendingPathComponent(damaged)
    try Data("{".utf8).write(to: broken)

    for _ in 0..<2 {
      #expect(throws: DecodingError.self) {
        _ = try DownloadManifest.restore(from: folder) { try? FileManager.default.removeItem(at: $0) }
      }
      #expect(try Data(contentsOf: song) == Data([1, 2]))
      #expect(try Data(contentsOf: broken) == Data("{".utf8))
      #expect(FileManager.default.fileExists(atPath: index.path))
      #expect(FileManager.default.fileExists(atPath: transfers.path))
    }
  }

  @Test func missingIndexIsOnlySafeForAnEmptyLibrary() throws {
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let fresh = try DownloadManifest.restore(from: folder) { _ in Issue.record("Unexpected cleanup") }
    #expect(fresh.manifest.index == OfflineIndex())
    let files = folder.appendingPathComponent("files")
    try FileManager.default.createDirectory(at: files, withIntermediateDirectories: true)
    try Data([1]).write(to: files.appendingPathComponent("song.flac"))
    #expect(throws: CocoaError.self) {
      _ = try DownloadManifest.restore(from: folder) { _ in Issue.record("Unexpected cleanup") }
    }
  }

  @Test func validManifestRetiresLegacyMetadataAndKeepsIndexedFiles() throws {
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let files = folder.appendingPathComponent("files")
    try FileManager.default.createDirectory(at: files, withIntermediateDirectories: true)
    var index = OfflineIndex()
    index.put(album("a", [1]))
    index.finished(file(1))
    let song = files.appendingPathComponent(file(1).fileName)
    try Data([1]).write(to: song)
    let orphan = files.appendingPathComponent("orphan.flac")
    try Data([2]).write(to: orphan)
    let legacy = folder.appendingPathComponent("index.json")
    try JSONEncoder().encode(index).write(to: legacy)
    let migrated = try DownloadManifest.restore(from: folder) { try? FileManager.default.removeItem(at: $0) }
    #expect(FileManager.default.fileExists(atPath: legacy.path))
    #expect(migrated.manifest.index == index)
    try JSONEncoder().encode(migrated.manifest).write(to: folder.appendingPathComponent("manifest.json"))
    let restored = try DownloadManifest.restore(from: folder) { try? FileManager.default.removeItem(at: $0) }
    #expect(restored.trackIdsByName == [file(1).fileName: "t1"])
    #expect(FileManager.default.fileExists(atPath: song.path))
    #expect(!FileManager.default.fileExists(atPath: orphan.path))
    #expect(!FileManager.default.fileExists(atPath: legacy.path))
  }
}
