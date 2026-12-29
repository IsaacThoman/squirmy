import Foundation
import Synchronization
import Testing
@testable import SquirmyKit

// Ported from `packages/client-core/src/session/queue-ops.test.ts`. The watch only applies
// operations (the server diffs), so where the TypeScript gets them from `diffQueue`, these
// write out the operations it makes for the change by hand.

private func track(_ n: Int) -> String { "00000000-0000-4000-8000-" + String(format: "%012d", n) }
private func seed(_ n: Int, state: QueueEntryState? = nil) -> QueueSeed {
  QueueSeed(trackId: track(n), albumId: track(999), durationMs: 200_000, state: state)
}
private func seeds(_ count: Int, from: Int = 1) -> [QueueSeed] { (0..<count).map { seed(from + $0) } }

private let serial = Atomic<Int>(0)

private func run(_ session: Session, _ command: AnySessionCommand, _ now: Double = 1000) -> Session {
  let n = serial.add(1, ordering: .relaxed).newValue
  return reduceSession(session, SessionInput(command: command, now: now, commandId: "c\(n)", deviceId: "phone"))
}

private func run(_ session: Session, _ command: SessionCommand, _ now: Double = 1000) -> Session {
  run(session, .client(command), now)
}

private func run(_ session: Session, _ command: ServerSessionCommand, _ now: Double = 1000) -> Session {
  run(session, .server(command), now)
}

/// Sends the operations through JSON as the socket would, and applies them.
private func roundTrip(_ previous: Session, _ next: Session, _ ops: [QueueOp]) throws -> (applied: SessionQueue?, before: SessionQueue, after: SessionQueue) {
  let before = previous.queue
  let after = next.queue
  let message = SessionQueueOps(version: 2, queueVersion: 2, baseQueueVersion: 1, scope: .shared, lengths: after.lengths, ops: ops)
  let parsed = try JSONDecoder().decode(SessionQueueOps.self, from: JSONEncoder().encode(message))
  return (applyQueueOps(before, parsed.ops, lengths: parsed.lengths), before, after)
}

private func bytes(_ ops: [QueueOp]) throws -> Int { try JSONEncoder().encode(ops).count }

private func inserted(_ ops: [QueueOp]) -> [QueueOpItem] {
  ops.flatMap { op -> [QueueOpItem] in
    if case .splice(_, _, _, let insert) = op { return insert }
    return []
  }
}

@Suite("diffQueue and applyQueueOps")
struct QueueOpsTests {
  @Test("sends a track end on a full queue in a few hundred bytes")
  func trackEndOnFullQueue() throws {
    var session = run(.initial, .playTracks(tracks: seeds(5000), seed: 1), 0)
    session = run(session, .enqueue(tracks: seeds(4999, from: 5001), placement: .last))
    // Fill the history and the cycle to their caps, so they drop from the front as they grow.
    for _ in 0..<(historyLimit + 5) { session = run(session, .trackEnded(entryId: session.current!.id)) }
    let next = run(session, .trackEnded(entryId: session.current!.id))
    // The entry that played leaves `manual`; `history` drops its oldest and gains the entry that ended.
    let ops: [QueueOp] = [
      .splice(list: .manual, at: 0, remove: 1, insert: []),
      .splice(list: .history, at: 0, remove: 1, insert: []),
      .splice(list: .history, at: historyLimit - 1, remove: 0, insert: [.entry(session.current!)]),
    ]
    let (applied, _, after) = try roundTrip(session, next, ops)
    #expect(applied == after)
    #expect(try bytes(ops) < 600)
    #expect(try JSONEncoder().encode(next.queue).count > 1_000_000)
  }

  @Test("writes an entry another list already holds as a ref")
  func writesRef() throws {
    let session = run(.initial, .playTracks(tracks: seeds(10), seed: 1), 0)
    let id = session.upcoming[4].id
    let next = run(session, .playQueueEntry(entryId: session.upcoming[5].id))
    // The skipped entries move behind the current one by ref with a skipped delta; only the entry that was playing is written out.
    let ops: [QueueOp] = [
      .splice(list: .queue, at: 0, remove: 6, insert: []),
      .splice(list: .history, at: 0, remove: 0, insert: [.entry(session.current!)]),
      .splice(list: .playedInCycle, at: 0, remove: 0, insert: [.ref(session.current!.id)] + session.upcoming[..<5].map { .ref($0.id, skipped: true) }),
    ]
    let (applied, _, after) = try roundTrip(session, next, ops)
    #expect(applied == after)
    let json = try String(decoding: JSONEncoder().encode(ops), as: UTF8.self)
    #expect(json.contains("\"ref\":\"\(id)\"") && json.contains("\"skipped\":true"))
    #expect(inserted(ops).filter { if case .entry = $0 { true } else { false } }.count == 1)

    // Rewinding back across skipped entries clears `skipped` via `.ref(id, skipped: false)`.
    let rewound = run(next, .playQueueEntry(entryId: next.playedInCycle[1].id))
    let backOps: [QueueOp] = [
      .splice(list: .queue, at: 0, remove: 0, insert: next.playedInCycle[2...].map { .ref($0.id, skipped: false) } + [.entry(next.current!)]),
      .splice(list: .playedInCycle, at: 1, remove: 5, insert: []),
    ]
    let back = try roundTrip(next, rewound, backOps)
    #expect(back.applied == back.after)
    #expect(back.applied?.queue.allSatisfy { $0.skipped == nil } == true)

    // In-place patch with a skipped ref delta and decoding plain refs without skipped (old server -> new Swift client).
    let patchOps: [QueueOp] = [.patch(list: .playedInCycle, at: 1, entry: .ref(next.playedInCycle[1].id, skipped: false))]
    let patched = try roundTrip(next, {
      var modified = next
      modified.playedInCycle[1].skipped = nil
      return modified
    }(), patchOps)
    #expect(patched.applied == patched.after)
    #expect(patched.applied?.playedInCycle[1].skipped == nil)

    let plainRefJSON = Data("""
      {"version":2,"queueVersion":2,"baseQueueVersion":1,"scope":{"type":"shared"},"lengths":{"manual":0,"queue":1,"history":0,"autoplayQueue":0,"playOrder":0,"playedInCycle":0},"ops":[{"op":"splice","list":"queue","at":0,"remove":0,"insert":[{"ref":"\(session.current!.id)"}]}]}
      """.utf8)
    let decodedPlain = try JSONDecoder().decode(SessionQueueOps.self, from: plainRefJSON)
    let plainApplied = applyQueueOps(SessionQueue(playedInCycle: [session.current!]), decodedPlain.ops, lengths: nil)
    #expect(plainApplied?.queue.first?.id == session.current!.id)
    #expect(plainApplied?.queue.first?.skipped == nil)
  }

  @Test("carries the songs queued by hand as their own list")
  func manualOwnList() throws {
    let session = run(.initial, .playTracks(tracks: seeds(10), seed: 1), 0)
    let added = run(session, .enqueue(tracks: seeds(2, from: 50), placement: .last))
    let first = try roundTrip(session, added, [.splice(list: .manual, at: 0, remove: 0, insert: added.manual.map { .entry($0) })])
    #expect(first.applied == first.after)
    let played = run(added, .next)
    let second = try roundTrip(added, played, [
      .splice(list: .manual, at: 0, remove: 1, insert: []),
      .splice(list: .history, at: 0, remove: 0, insert: [.entry(added.current!)]),
      .splice(list: .playedInCycle, at: 0, remove: 0, insert: [.ref(added.current!.id)]),
    ])
    #expect(second.applied == second.after)
    #expect(second.applied!.queue == second.before.queue)
    #expect(second.after.lengths.manual == 1)
    #expect(second.after.lengths.queue == 9)
  }

  @Test("moves one entry with two small splices, however far")
  func movesOneEntry() throws {
    let session = run(.initial, .playTracks(tracks: seeds(3000), seed: 1), 0)
    let moved = session.upcoming[0]
    let next = run(session, .moveInQueue(entryId: moved.id, toIndex: 2900))
    let ops: [QueueOp] = [
      .splice(list: .queue, at: 0, remove: 1, insert: []),
      .splice(list: .queue, at: 2900, remove: 0, insert: [.ref(moved.id)]),
    ]
    let (applied, _, after) = try roundTrip(session, next, ops)
    #expect(applied == after)
    #expect(ops.count == 2)
    #expect(try bytes(ops) < 200)
  }

  @Test("patches the entries of a track whose state changed")
  func patchesStateChange() throws {
    var session = run(.initial, .playTracks(tracks: [seed(1), seed(2, state: .preparing), seed(3)], seed: 1), 0)
    session = run(session, .enqueue(tracks: [seed(2, state: .preparing)], placement: .last))
    let next = run(session, .setEntryState(trackId: track(2), state: .ready))
    let ops: [QueueOp] = [
      .patch(list: .manual, at: 0, entry: .entry(next.manual[0])),
      .patch(list: .queue, at: 0, entry: .entry(next.upcoming[0])),
    ]
    let (applied, _, after) = try roundTrip(session, next, ops)
    #expect(applied == after)
  }

  @Test("removes scattered ids by id")
  func removesScatteredIds() {
    let before = SessionQueue(playOrder: ["a", "b", "c", "d", "e", "f"])
    var after = before
    after.playOrder = ["a", "c", "e", "f"]
    let ops: [QueueOp] = [.removeIds(list: .playOrder, ids: ["b", "d"])]
    #expect(applyQueueOps(before, ops, lengths: after.lengths) == after)
  }

  @Test("applies successive patches without changing the base or what a base ref resolves to")
  func successivePatches() {
    let session = run(.initial, .playTracks(tracks: seeds(5), seed: 1))
    let before = session.queue
    let first = before.queue[0]
    let second = before.queue[1]
    var preparing = first
    preparing.state = .preparing
    var failed = second
    failed.state = .failed
    let ops: [QueueOp] = [
      .patch(list: .queue, at: 0, entry: .entry(preparing)),
      .patch(list: .queue, at: 1, entry: .entry(failed)),
      .patch(list: .queue, at: 0, entry: .ref(first.id)),
    ]
    let applied = applyQueueOps(before, ops)
    // An earlier inline entry takes precedence over the base when a ref names it.
    #expect(applied?.queue[0].state == .preparing)
    #expect(applied?.queue[1].state == .failed)
    #expect(before.queue[0] == first)
    #expect(before.queue[1] == second)
    #expect(applyQueueOps(before, ops + [.patch(list: .queue, at: 99, entry: .entry(first))]) == nil)
  }

  @Test("reorders with a permutation, and goes whole past the limits")
  func reordersWithPermutation() throws {
    let small = run(.initial, .playTracks(tracks: seeds(40), seed: 1), 0)
    let shuffledSmall = run(small, .setShuffle(true, seed: 7))
    let index = Dictionary(uniqueKeysWithValues: small.upcoming.enumerated().map { ($0.element.id, $0.offset) })
    let ops: [QueueOp] = [
      .permute(list: .queue, at: 0, from: shuffledSmall.upcoming.map { index[$0.id]! }),
      .splice(list: .playOrder, at: 0, remove: 0, insert: shuffledSmall.playOrder.map { .id($0) }),
    ]
    let (applied, _, after) = try roundTrip(small, shuffledSmall, ops)
    #expect(applied == after)
    // Going whole past the limits is `diffQueue`'s choice, which only the server makes.
  }

  @Test func appliesManyPatchesToOneListAndRejectsOverflowAtomically() throws {
    let rows = (0..<5000).map { QueueEntry(id: "e\($0)", trackId: "t\($0)", durationMs: 1000) }
    let base = SessionQueue(queue: rows)
    let patches = stride(from: 0, to: rows.count, by: 2).map { i -> QueueOp in
      var row = rows[i]
      row.state = .preparing
      return .patch(list: .queue, at: i, entry: .entry(row))
    }
    let result = try #require(applyQueueOps(base, patches, lengths: base.lengths))
    #expect(result.queue.filter { $0.state == .preparing }.count == 2500)
    #expect(applyQueueOps(base, patches + [.splice(list: .queue, at: 1, remove: Int.max, insert: [])]) == nil)
    #expect(applyQueueOps(base, [.permute(list: .queue, at: Int.max, from: [0])]) == nil)
    #expect(base.queue.allSatisfy { $0.state == .ready })
  }

  @Test("refuses operations that do not fit the queue held")
  func refusesOpsThatDoNotFit() {
    let session = run(.initial, .playTracks(tracks: seeds(5), seed: 1), 0)
    let queue = session.queue
    let lengths = queue.lengths
    #expect(applyQueueOps(queue, [.splice(list: .queue, at: 3, remove: 5, insert: [])]) == nil)
    #expect(applyQueueOps(queue, [.splice(list: .queue, at: 0, remove: 0, insert: [.ref("unknown")])]) == nil)
    #expect(applyQueueOps(queue, [.splice(list: .playOrder, at: 0, remove: 0, insert: [.entry(queue.queue[0])])]) == nil)
    #expect(applyQueueOps(queue, [.splice(list: .queue, at: 0, remove: 0, insert: [.id("an-id")])]) == nil)
    #expect(applyQueueOps(queue, [.patch(list: .queue, at: 0, entry: .entry(queue.queue[1]))]) == nil)
    #expect(applyQueueOps(queue, [.permute(list: .queue, at: 0, from: [0, 0])]) == nil)
    #expect(applyQueueOps(queue, [.splice(list: .queue, at: 0, remove: 1, insert: [])], lengths: lengths) == nil)
    #expect(applyQueueOps(queue, [], lengths: lengths) == queue)
  }
}
