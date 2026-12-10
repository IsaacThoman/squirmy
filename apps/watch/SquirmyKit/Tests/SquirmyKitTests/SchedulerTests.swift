import Foundation
import Testing
@testable import SquirmyKit

@Suite("system scheduler") @MainActor
struct SchedulerTests {
  @Test func aOneShotTimerFiresWhenItsHandleIsDropped() async throws {
    var fired = false
    SystemScheduler.shared.after(5) { fired = true }
    try await waitUntil { fired }
  }

  @Test func aCancelledTimerDoesNotFire() async throws {
    var fired = false
    let timer = SystemScheduler.shared.after(20) { fired = true }
    timer.cancel()
    try await Task.sleep(for: .milliseconds(100))
    #expect(!fired)
  }

  @Test func aRepeatingTimerStopsWithItsHandle() async throws {
    var count = 0
    var timer: Cancellable? = SystemScheduler.shared.every(5) { count += 1 }
    try await waitUntil { count > 0 }
    _ = timer
    timer = nil
    let stopped = count
    try await Task.sleep(for: .milliseconds(60))
    #expect(count <= stopped + 1)
  }

  @Test func theTrackStoreFetchesWithTheRealScheduler() async throws {
    let calls = Calls()
    let store = TrackStore { keys in
      if keys.contains(where: { $0.id == "t1" }) { calls.add() }
      return TrackSummariesResponse(tracks: [], requestedIds: [])
    }
    #expect(store.summary("t1", "a1") == nil)
    try await waitUntil { store.isConfirmedMissing("t1", "a1") }
    #expect(calls.count == 1)
    // Answered with nothing: known missing, not asked again.
    #expect(store.summary("t1", "a1") == nil)
    // A new miss flushes the next batch, including any accidental repeat of t1.
    #expect(store.summary("t2", "a1") == nil)
    try await waitUntil { store.isConfirmedMissing("t2", "a1") }
    #expect(calls.count == 1)
  }
}

private final class Calls: @unchecked Sendable {
  private let lock = NSLock()
  private var value = 0
  var count: Int { lock.withLock { value } }
  func add() { lock.withLock { value += 1 } }
}
