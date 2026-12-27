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
}
