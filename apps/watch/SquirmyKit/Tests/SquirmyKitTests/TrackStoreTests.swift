import Foundation
import Testing
@testable import SquirmyKit

@MainActor
private final class Hydration {
  var calls: [[TrackRef]] = []
  var answers: [CheckedContinuation<TrackSummariesResponse, Error>] = []
  var peak = 0
  func fetch(_ keys: [(id: String, albumId: String?)]) async throws -> TrackSummariesResponse {
    calls.append(keys.map { TrackRef(trackId: $0.id, albumId: $0.albumId) })
    return try await withCheckedThrowingContinuation {
      answers.append($0)
      peak = max(peak, answers.count)
    }
  }

  func respond(_ tracks: [TrackSummary], ids: [String] = []) {
    answers.removeFirst().resume(returning: TrackSummariesResponse(tracks: tracks, requestedIds: ids))
  }

  func waitForCalls(_ count: Int) async throws {
    let end = ContinuousClock.now + .seconds(3)
    while calls.count < count {
      if ContinuousClock.now >= end { throw URLError(.timedOut) }
      try await Task.sleep(for: .milliseconds(1))
    }
  }
}

private func track(_ id: String, album: String) -> TrackSummary {
  TrackSummary(id: id, title: id, artistCredit: "Artist", album: AlbumRef(id: album, title: album, artwork: Artwork(id: "cover-\(album)")))
}

@MainActor
@Suite("track hydration")
struct TrackStoreTests {
  @Test func preservesRequestedAlbumContextsAndIndexesBothSidesOfARedirect() async throws {
    let http = Hydration()
    let clock = ManualScheduler()
    let store = TrackStore(scheduler: clock, fetch: http.fetch)
    for album in ["a", "b", "unknown"] { _ = store.summary("old", album) }
    clock.advance(10)
    try await http.waitForCalls(1)
    http.respond([track("canonical", album: "a"), track("canonical", album: "b"), track("canonical", album: "default")],
                 ids: ["old", "old", "old"])
    await flushTasks()
    #expect(store.peek("old", "a")?.album?.artwork?.id == "cover-a")
    #expect(store.peek("old", "b")?.album?.artwork?.id == "cover-b")
    #expect(store.peek("old", "unknown")?.album?.id == "default")
    #expect(store.revision == 1)
    let change = try SquirmyJSON.decoder().decode(EntityChanges.self, from: Data(#"{"changes":[{"kind":"availability","tracks":[{"id":"canonical","availability":"none"}],"albums":[]}]}"#.utf8))
    store.apply(change)
    #expect(store.summaries.values.allSatisfy { $0.availability == TrackAvailability.none })
    store.refreshInvalidated([[.string("track"), .string("canonical")]])
    clock.advance(10)
    try await http.waitForCalls(2)
    #expect(Set(http.calls[0]) == Set(http.calls[1]))
    http.respond([])
  }

  @Test func consumesEachAlbumRowOnceInServerOrder() async throws {
    let http = Hydration()
    let clock = ManualScheduler()
    let store = TrackStore(scheduler: clock, fetch: http.fetch)
    for album in ["compilation", nil, "omitted"] { _ = store.summary("original", album) }
    clock.advance(10)
    try await http.waitForCalls(1)
    http.respond([track("canonical", album: "compilation"), track("canonical", album: "default")], ids: ["original", "original"])
    await flushTasks()
    #expect(store.peek("original", "compilation")?.album?.id == "compilation")
    #expect(store.peek("original", nil)?.album?.id == "default")
    #expect(store.peek("original", "omitted") == nil)
    #expect(store.isConfirmedMissing("original", "omitted"))
  }

  @Test func transportBackoffExpiresBeforeAnOlderConfirmedMiss() async throws {
    let http = Hydration()
    let clock = ManualScheduler()
    let store = TrackStore(scheduler: clock, fetch: http.fetch)
    _ = store.summary("missing", nil)
    clock.advance(10)
    try await http.waitForCalls(1)
    http.respond([])
    await flushTasks()
    _ = store.summary("retry", nil)
    clock.advance(10)
    try await http.waitForCalls(2)
    http.answers.removeFirst().resume(throwing: URLError(.networkConnectionLost))
    await flushTasks()
    #expect(store.isConfirmedMissing("missing", nil))
    #expect(!store.isConfirmedMissing("retry", nil))

    clock.advance(5_000)
    _ = store.summary("missing", nil)
    _ = store.summary("retry", nil)
    clock.advance(10)
    try await http.waitForCalls(3)
    #expect(http.calls.last == [TrackRef(trackId: "retry", albumId: nil)])
    http.respond([track("retry", album: "default")])
    await flushTasks()
    #expect(store.peek("retry", nil)?.album?.id == "default")
  }

  @Test func throttlesHTTPFailuresExpiresMissesAndCapsNegativeEntries() async throws {
    let http = Hydration()
    let clock = ManualScheduler()
    let store = TrackStore(scheduler: clock, limit: 2, fetch: http.fetch)
    _ = store.summary("a", nil)
    clock.advance(10)
    try await http.waitForCalls(1)
    http.answers.removeFirst().resume(throwing: URLError(.timedOut))
    await flushTasks()
    _ = store.summary("a", nil)
    clock.advance(1000)
    #expect(http.calls.count == 1)
    clock.advance(60_000)
    _ = store.summary("a", nil)
    clock.advance(10)
    try await http.waitForCalls(2)
    http.respond([])
    await flushTasks()
    for id in ["b", "c"] { _ = store.summary(id, nil) }
    clock.advance(10)
    try await http.waitForCalls(3)
    http.respond([])
    await flushTasks()
    _ = store.summary("a", nil)
    _ = store.summary("c", nil)
    clock.advance(10)
    try await http.waitForCalls(4)
    #expect(http.calls.last?.map(\.trackId) == ["a"])
    http.respond([])
  }

  @Test func limitsConcurrentBatchesAndPreservesFIFOAcrossEvictionAndClear() async throws {
    let http = Hydration()
    let clock = ManualScheduler()
    let store = TrackStore(scheduler: clock, limit: 3, fetch: http.fetch)
    for i in 0..<1500 { _ = store.summary("t\(i)", "a") }
    clock.advance(10)
    try await http.waitForCalls(2)
    #expect(http.calls.map(\.count) == [500, 500])
    http.respond([])
    try await http.waitForCalls(3)
    #expect(http.peak == 2)
    store.clear()
    while !http.answers.isEmpty { http.respond([track("t1499", album: "a")]) }
    await flushTasks()
    #expect(store.summaries.isEmpty)
    store.prime((0..<100).map { track("t\($0)", album: "a") })
    #expect(store.saved().map(\.id) == ["t97", "t98", "t99"])
    store.refreshInvalidated([[.string("track"), .string("t5")], [.string("track"), .string("t98")]])
    clock.advance(10)
    try await http.waitForCalls(4)
    #expect(http.calls.last?.map(\.trackId) == ["t98"])
    http.respond([])
  }
}
