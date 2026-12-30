import Foundation
import SquirmyKit
import Testing
@testable import SquirmyRemote

@Suite("Guest song and collection playback")
struct JamListPlaybackTests {
  private func songs(_ range: Range<Int>) -> [TrackSummary] {
    range.map { TrackSummary(id: "t\($0)", title: "Song \($0)", artistCredit: "Band") }
  }

  @Test("Pending pages throttle immediate answers, back off on failure and cap the last long poll")
  func detailWait() {
    let start = ContinuousClock.now
    let album = JamDetailWait(artist: false, now: start)
    let artist = JamDetailWait(artist: true, now: start)
    #expect(album.milliseconds(at: start) == 15_000)
    #expect(album.next(after: start, failed: false) == start + .seconds(1))
    #expect(album.next(after: start, failed: true) == start + .seconds(5))
    #expect(album.next(after: start + .seconds(58), failed: true) == album.deadline)
    #expect(album.milliseconds(at: start + .milliseconds(59_750)) == 250)
    #expect(album.milliseconds(at: start + .seconds(60)) == 0)
    #expect(artist.milliseconds(at: start + .seconds(60)) == 15_000)
    #expect(artist.milliseconds(at: start + .seconds(120)) == 0)
  }

  @Test("Library starts at the tapped row with 300 songs ahead across page boundaries")
  func libraryWindow() async throws {
    let source = JamSongPages(cursor: "second", list: .library(.title))
    let visible = JamSelection(tracks: songs(0..<200), context: .jamSongs, windowed: true)
    #expect(source.needsMore(visible, from: 198))
    var requests = [String]()
    let full = try await source.load(visible, from: 198) { cursor in
      let key = try #require(cursor)
      requests.append(key)
      return key == "second"
        ? Page(items: songs(199..<399), nextCursor: "third")
        : Page(items: songs(399..<599), nextCursor: "fourth")
    }
    #expect(requests == ["second", "third"])
    #expect(!source.needsMore(full, from: 198))
    #expect(full.windowed)
    guard case .continueFrom(let seeds, let index, _, let context) = full.playRow(198, continuing: true) else {
      Issue.record("Expected Continue from Here")
      return
    }
    #expect(index == 198)
    #expect(seeds[index].trackId == "t198")
    #expect(seeds.last?.trackId == "t497")
    #expect(context == .jamSongs)
  }

  @Test("Liked songs stop at the last page and reject a repeated cursor")
  func likes() async throws {
    let source = JamSongPages(cursor: "a", list: .liked)
    let visible = JamSelection(tracks: songs(0..<2), context: .liked)
    let full = try await source.load(visible, from: 1) { _ in Page(items: songs(2..<4), nextCursor: nil) }
    #expect(full.tracks == songs(0..<4))
    #expect(full.context == .liked)
    await #expect(throws: URLError.self) {
      try await source.load(visible) { cursor in Page(items: [], nextCursor: cursor) }
    }
  }

  @Test("Add to Queue counts playable songs and surfaces an overflow instead of truncating")
  func overLimit() async throws {
    let source = JamSongPages(cursor: "last", list: .artistLikes("band"))
    var tracks = songs(0..<commandTrackLimit + 1)
    tracks[1].availability = .none
    let visible = JamSelection(tracks: tracks, context: .init(type: .artist, id: "band"))
    let full = try await source.load(visible, enqueue: true) { _ in
      Page(items: songs(commandTrackLimit + 1..<commandTrackLimit + 5), nextCursor: "unused")
    }
    #expect(full.tracks.count == commandTrackLimit + 1)
    #expect(full.tracks.allSatisfy { $0.playableInJam })
    #expect(full.seeds.count == commandTrackLimit + 1)
    #expect(!SessionCommand.enqueue(tracks: full.seeds, placement: .next).isValid)
    guard case .playTracks(let seeds, _, _, _, _, _, _) = full.play() else {
      Issue.record("Expected a bounded play command")
      return
    }
    #expect(seeds.count == commandTrackLimit)
  }

  @Test("A newer choice cancels a slow start, coalesces repeated taps and keeps independent additions")
  @MainActor func choices() async {
    let starts = JamListPlayback()
    let list = JamSelection(tracks: songs(0..<2), context: .liked)
    let newest = JamListPlayback.Request.row(.liked, JamTrackKey(list.tracks[1]), index: 1, continuing: false)
    var replies = [String]()
    let first = AsyncStream.makeStream(of: Void.self)
    let resume = AsyncStream.makeStream(of: Void.self)
    let old = starts.start(.collection("old", shuffle: true)) {
      first.continuation.finish()
      for await _ in resume.stream { break }
      return list
    } completion: { _ in Issue.record("An older start took playback back") }
    for await _ in first.stream {}
    let queue = starts.start(.enqueue("album", .last), load: { list }) { _ in replies.append("queue") }
    let row = starts.start(newest, load: { list }) { _ in replies.append("row") }
    let duplicate = starts.start(newest, load: { list }) { _ in Issue.record("A repeated tap ran twice") }
    resume.continuation.finish()
    for task in [old, queue, row, duplicate] { await task.value }
    #expect(old.isCancelled)
    #expect(row == duplicate)
    #expect(replies.sorted() == ["queue", "row"])
  }

  @Test("A full queue rejects a menu play before it can advance to the wrong song")
  @MainActor func capacity() throws {
    let row = QueueEntry(id: "row", trackId: "current", durationMs: 45_000)
    var snapshot = JamSnapshot(version: 1, queueVersion: 1, serverTime: 0, hostName: "Host", members: [],
                               deviceName: "Room", volume: 1, state: SessionState(current: row),
                               queue: SessionQueue(manual: [row], queue: Array(repeating: row, count: queueLimit - 1)))
    let client = JamClient(invite())
    try client.accept(snapshot, received: Date())
    #expect(!client.canEnqueue(1))
    client.replay(songs(0..<1)[0])
    #expect(client.live?.state.current?.id == "row")
    #expect(client.notice?.contains("room in the queue") == true)
    snapshot = JamSnapshot(version: 2, queueVersion: 2, serverTime: 0, hostName: "Host", members: [],
                           deviceName: "Room", volume: 1, state: SessionState(current: row),
                           queue: SessionQueue(autoplayQueue: Array(repeating: row, count: queueLimit)))
    try client.accept(snapshot, received: Date())
    #expect(client.canEnqueue(commandTrackLimit))
    #expect(!client.canEnqueue(commandTrackLimit + 1))
  }

  @Test("Row taps on a large Liked Songs list bound upfront pagination instead of walking 25 pages")
  func likedRowBoundedPagination() async throws {
    let source = JamSongPages(cursor: "p1", list: .liked)
    let loaded = JamSelection(tracks: songs(0..<100), context: .liked)
    #expect(source.needsMore(loaded, from: 0))
    var requests = [String]()
    let full = try await source.load(loaded, from: 0) { cursor in
      let key = try #require(cursor)
      requests.append(key)
      let page = requests.count
      let start = page * 200 - 100
      return Page(items: songs(start..<start + 200), nextCursor: page < 25 ? "p\(page + 1)" : nil)
    }
    // 100 loaded + 1 bulk page of 200 fills the 300-song row window in one round-trip.
    #expect(requests == ["p1"])
    #expect(!source.needsMore(full, from: 0))
    guard case .playTracks(let seeds, let start, let shuffle, _, let context, _, _) = full.playRow(0) else {
      Issue.record("Expected playTracks")
      return
    }
    #expect(start == 0 && shuffle == nil && context == .liked)
    #expect(seeds.count == JamSongPages.rowWindow)
    #expect(seeds.first?.trackId == "t0" && seeds.last?.trackId == "t299")

    // When enough playable songs are already loaded ahead of the tapped row, no extra page is needed.
    let plenty = JamSelection(tracks: songs(0..<400), context: .liked)
    #expect(!source.needsMore(plenty, from: 50))
  }

  @Test("Unavailable runs do not starve lookahead, shift row indices, or loop forever on a row tap")
  func unavailableLookahead() async throws {
    // 400 loaded rows where only row 1 is playable (row 0 and rows 2..<400 are unavailable).
    var initial = songs(0..<400)
    initial[0].blocked = true
    for i in 2..<400 { initial[i].availability = .none }
    let visible = JamSelection(tracks: initial, context: .liked)
    let source = JamSongPages(cursor: "u1", list: .liked)
    #expect(source.needsMore(visible, from: 1))

    var requests = [String]()
    let full = try await source.load(visible, from: 1) { cursor in
      let key = try #require(cursor)
      requests.append(key)
      switch key {
      case "u1":
        var unavail = songs(400..<600)
        for i in unavail.indices { unavail[i].availability = .none }
        return Page(items: unavail, nextCursor: "p2")
      case "p2":
        return Page(items: songs(600..<800), nextCursor: "p3")
      default:
        return Page(items: songs(800..<1000), nextCursor: "p4")
      }
    }
    #expect(requests == ["u1", "p2", "p3"])
    #expect(!source.needsMore(full, from: 1))
    guard case .playTracks(let seeds, let start, let shuffle, _, _, _, _) = full.playRow(1) else {
      Issue.record("Expected playTracks")
      return
    }
    #expect(start == 0 && shuffle == nil)
    #expect(seeds.count == JamSongPages.rowWindow)
    #expect(seeds.first?.trackId == "t1")
    #expect(seeds.last?.trackId == "t898")

    // Endless runs of unavailable pages hit the safety page cap instead of stalling indefinitely.
    var endlessCount = 0
    let capped = try await source.load(visible, from: 1) { _ in
      endlessCount += 1
      var unavail = songs((endlessCount * 200)..<(endlessCount * 200 + 200))
      for i in unavail.indices { unavail[i].availability = .none }
      return Page(items: unavail, nextCursor: "next-\(endlessCount)")
    }
    #expect(endlessCount == JamSongPages.maxRowPages)
    guard case .playTracks(let cappedSeeds, let cappedStart, _, _, _, _, _) = capped.playRow(1) else {
      Issue.record("Expected playable tapped track even after capping unavailable pages")
      return
    }
    #expect(cappedStart == 0 && cappedSeeds.map(\.trackId) == ["t1"])
  }

  @Test("Collection Play filters unavailable tracks before counting toward commandTrackLimit")
  func collectionPlayFiltersUnavailable() async throws {
    let source = JamSongPages(cursor: "p1", list: .liked)
    var initial = songs(0..<commandTrackLimit)
    for i in 10..<20 { initial[i].availability = .none }
    let visible = JamSelection(tracks: initial, context: .liked)
    let full = try await source.load(visible) { _ in
      Page(items: songs(commandTrackLimit..<commandTrackLimit + 20), nextCursor: "unused")
    }
    guard case .playTracks(let seeds, _, let shuffle, _, _, _, _) = full.play(shuffle: true) else {
      Issue.record("Expected playTracks")
      return
    }
    #expect(shuffle == true)
    #expect(seeds.count == commandTrackLimit)
    #expect(seeds.last?.trackId == "t\(commandTrackLimit + 9)")
  }

  @Test("releasing the list cancels its shared load even when callers keep their task handles")
  @MainActor func releasingList() async throws {
    var owner: JamListPlayback? = JamListPlayback()
    let selection = JamSelection(tracks: songs(0..<2), context: .liked)
    let key = JamListPlayback.Request.collection("liked", shuffle: false)
    let started = AsyncStream.makeStream(of: Void.self)
    let gate = AsyncStream.makeStream(of: Void.self)
    let pending = owner?.start(key, load: {
      started.continuation.finish()
      for await _ in gate.stream { break }
      return selection
    }, completion: { _ in Issue.record("A released list must not start playback") })
    let task = try #require(pending)
    for await _ in started.stream {}
    let duplicate = owner?.start(key, load: { selection }, completion: { _ in Issue.record("Duplicate load") })
    #expect(duplicate == task)
    owner = nil
    #expect(task.isCancelled)
    gate.continuation.finish()
    await task.value
  }

  @Test("Externally cancelled tasks clean up immediately and never block subsequent taps")
  @MainActor func externalCancellation() async {
    let starts = JamListPlayback()
    let list = JamSelection(tracks: songs(0..<2), context: .liked)
    let key = JamListPlayback.Request.row(.liked, JamTrackKey(list.tracks[0]), index: 0, continuing: false)

    // Case 1: cancel, await task completion, then tap the same key again.
    let started1 = AsyncStream.makeStream(of: Void.self)
    let gate1 = AsyncStream.makeStream(of: Void.self)
    let task1 = starts.start(key, load: {
      started1.continuation.finish()
      for await _ in gate1.stream { break }
      return list
    }, completion: { _ in Issue.record("Cancelled load must not complete") })
    for await _ in started1.stream {}
    task1.cancel()
    gate1.continuation.finish()
    await task1.value

    var completed = 0
    let task2 = starts.start(key, load: { list }, completion: { _ in completed += 1 })
    await task2.value
    #expect(task1 != task2)
    #expect(completed == 1)

    // Case 2: cancel and immediately re-tap before the cancelled task's defer runs.
    let started3 = AsyncStream.makeStream(of: Void.self)
    let gate3 = AsyncStream.makeStream(of: Void.self)
    let task3 = starts.start(key, load: {
      started3.continuation.finish()
      for await _ in gate3.stream { break }
      return list
    }, completion: { _ in Issue.record("Cancelled load must not complete") })
    for await _ in started3.stream {}
    task3.cancel()

    let gate4 = AsyncStream.makeStream(of: Void.self)
    let task4 = starts.start(key, load: {
      for await _ in gate4.stream { break }
      return list
    }, completion: { _ in completed += 1 })
    #expect(task4 != task3)
    // Let the cancelled task unwind first; its defer must not evict task4.
    gate3.continuation.finish()
    await task3.value
    let coalesced = starts.start(key, load: { list }, completion: { _ in Issue.record("Should coalesce with task4") })
    #expect(coalesced == task4)
    gate4.continuation.finish()
    await task4.value
    #expect(completed == 2)
  }

  @Test("cancel() stops all in-flight playback, queue and playlist loads")
  @MainActor func cancelAllViaCancel() async {
    let starts = JamListPlayback()
    let list = JamSelection(tracks: songs(0..<2), context: .liked)
    let gate = AsyncStream.makeStream(of: Void.self)
    let rowKey = JamListPlayback.Request.row(.liked, JamTrackKey(list.tracks[0]), index: 0, continuing: false)
    let enqueueKey = JamListPlayback.Request.enqueue("liked", .last)
    let playlistKey = JamListPlayback.Request.playlist("p1")

    let t1 = starts.start(rowKey, load: { for await _ in gate.stream { break }; return list },
                          completion: { _ in Issue.record("Cancelled row load completed") })
    let t2 = starts.start(enqueueKey, load: { for await _ in gate.stream { break }; return list },
                          completion: { _ in Issue.record("Cancelled enqueue load completed") })
    let t3 = starts.start(playlistKey, load: { for await _ in gate.stream { break }; return list },
                          completion: { _ in Issue.record("Cancelled playlist load completed") })

    starts.cancel()
    gate.continuation.finish()
    for task in [t1, t2, t3] { await task.value }
    #expect(t1.isCancelled && t2.isCancelled && t3.isCancelled)

    // Subsequent loads for the same keys succeed cleanly.
    var replies = [String]()
    let r1 = starts.start(rowKey, load: { list }, completion: { _ in replies.append("row") })
    let r2 = starts.start(enqueueKey, load: { list }, completion: { _ in replies.append("enqueue") })
    let r3 = starts.start(playlistKey, load: { list }, completion: { _ in replies.append("playlist") })
    for task in [r1, r2, r3] { await task.value }
    #expect(replies.sorted() == ["enqueue", "playlist", "row"])
  }
}
