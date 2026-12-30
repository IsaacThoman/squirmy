import Foundation
import SquirmyKit
import Testing
@testable import SquirmyRemote

@Suite("Live guest playlist reordering")
@MainActor
struct JamPlaylistEditsTests {
  // Every occurrence refers to the same recording. IDs belong to playlist items.
  private func items(_ ids: String) throws -> [PlaylistItem] {
    try ids.map { id in
      let json = #"{"itemId":"\#(id)","track":{"id":"song","title":"Song","artists":[]}}"#
      return try JSONDecoder().decode(PlaylistItem.self, from: Data(json.utf8))
    }
  }

  @MainActor private final class Room {
    var rows: [PlaylistItem]
    var allowed = true
    var writes = [JamPlaylistMove]()
    var reads = 0
    var stale = 0
    var refuse: Int?
    var onWrite: ((Int) -> Void)?
    var onRead: (() -> Void)?

    init(_ rows: [PlaylistItem]) { self.rows = rows }

    var host: JamPlaylistEdits.Host {
      JamPlaylistEdits.Host(allowed: { self.allowed }, write: { move in
        self.writes.append(move)
        let index = self.writes.count
        self.onWrite?(index)
        guard self.refuse != index, move.apply(to: &self.rows) else { return nil }
        return index
      }, read: {
        self.reads += 1
        self.onRead?()
        return self.rows
      }, stale: { self.stale += 1 })
    }
  }

  @Test("Done keeps every live drop, including another drag while the first is saving")
  func done() async throws {
    let room = try Room(items("abcd"))
    let edits = JamPlaylistEdits()
    edits.begin(room.rows, revision: 0)
    room.onWrite = { index in
      if index == 1 {
        #expect(edits.editing)
        #expect(edits.drop("d", after: nil, host: room.host))
        #expect(edits.draft?.rows.map(\.itemId) == ["d", "b", "c", "a"])
        // An older page cannot flicker back to the first drop.
        edits.refresh(room.rows, revision: 0)
        #expect(edits.draft?.rows.map(\.itemId) == ["d", "b", "c", "a"])
        edits.done()
        #expect(!edits.editing)
      }
    }
    #expect(edits.drop("a", after: "c", host: room.host))
    #expect(edits.draft?.rows.map(\.itemId) == ["b", "c", "a", "d"])
    await edits.worker?.value
    room.onWrite = nil
    #expect(room.writes.map(\.itemId) == ["a", "d"])
    #expect(room.rows.map(\.itemId) == ["d", "b", "c", "a"])
    #expect(room.reads == 0)
    edits.refresh(try items("bcad"), revision: 1)
    #expect(edits.draft?.rows == room.rows)
    edits.refresh(room.rows, revision: 2)
    #expect(edits.draft == nil)
  }

  @Test("Cancel waits for both drops of the same item and uses one anchored undo")
  func cancelInFlight() async throws {
    let room = try Room(items("abcd"))
    let edits = JamPlaylistEdits()
    edits.begin(room.rows, revision: 0)
    #expect(edits.drop("a", after: "b", host: room.host))
    #expect(edits.drop("a", after: "d", host: room.host))
    edits.cancel(host: room.host)
    #expect(!edits.editing)
    #expect(room.reads == 0)
    await edits.worker?.value
    #expect(room.rows.map(\.itemId) == ["a", "b", "c", "d"])
    #expect(room.writes.map(\.itemId) == ["a", "a", "a"])
    #expect(room.writes.last?.anchor == .init(itemId: "b", side: "before"))
    #expect(room.reads == 1)
  }

  @Test("A concurrent reload at the acknowledgement revision cannot flash the old order after Done")
  func unsettledPage() async throws {
    let room = try Room(items("abcd"))
    let edits = JamPlaylistEdits()
    edits.begin(room.rows, revision: 0)
    room.onWrite = { _ in edits.refresh(room.rows, revision: 1) }
    edits.drop("a", after: "c", host: room.host)
    edits.done()
    await edits.worker?.value
    room.onWrite = nil
    #expect(edits.draft?.rows == room.rows)
    edits.refresh(room.rows, revision: 2)
    #expect(edits.draft == nil)
  }

  @Test("An anchor removed during an earlier drop stops the queued move before sending it")
  func missingDestination() async throws {
    let room = try Room(items("abcde"))
    let edits = JamPlaylistEdits()
    edits.begin(room.rows, revision: 0)
    room.onWrite = { _ in
      room.rows.removeAll { $0.itemId == "c" }
      edits.refresh(room.rows, revision: 1)
    }
    edits.drop("a", after: "e", host: room.host)
    edits.drop("b", after: "c", host: room.host)
    await edits.worker?.value
    room.onWrite = nil
    #expect(room.writes.map(\.itemId) == ["a"])
    #expect(edits.draft?.rows == room.rows)
    #expect(room.stale == 1)
    #expect(edits.editing)
  }

  @Test("A refresh keeps the editor open and Cancel respects additions, removals and other viewers' reorders")
  func sharedEdits() async throws {
    let room = try Room(items("abcdef"))
    let edits = JamPlaylistEdits()
    edits.begin(room.rows, revision: 0)
    #expect(edits.drop("a", after: "f", host: room.host))
    await edits.worker?.value
    room.rows = try items("xbdeyfa")
    edits.refresh(room.rows, revision: 2)
    #expect(edits.editing)
    #expect(edits.draft?.rows == room.rows)
    // A second viewer swaps d and e just before ✕. No page update arrived yet.
    room.rows = try items("xbedyfa")
    edits.cancel(host: room.host)
    await edits.worker?.value
    #expect(room.rows.map(\.itemId) == ["x", "a", "b", "e", "d", "y", "f"])
    #expect(room.writes.map(\.itemId) == ["a", "a"])
  }

  @Test("A newer move of the same item wins over Cancel")
  func interveningMove() async throws {
    let room = try Room(items("abcde"))
    let edits = JamPlaylistEdits()
    edits.begin(room.rows, revision: 0)
    edits.drop("a", after: "e", host: room.host)
    await edits.worker?.value
    room.rows = try items("bacde")
    edits.cancel(host: room.host)
    await edits.worker?.value
    #expect(room.rows.map(\.itemId) == ["b", "a", "c", "d", "e"])
    #expect(room.writes.count == 1)
  }

  @Test("a second listener moves the same item after the undo read but before its write")
  func movedDuringUndo() async throws {
    let room = try Room(items("abcde"))
    let edits = JamPlaylistEdits()
    edits.begin(room.rows, revision: 0)
    edits.drop("a", after: "e", host: room.host)
    await edits.worker?.value
    let newer = try items("bacde")
    room.onWrite = { if $0 == 2 { room.rows = newer } }
    edits.cancel(host: room.host)
    await edits.worker?.value
    room.onWrite = nil
    #expect(room.rows == newer)
    #expect(room.writes.count == 2)
    #expect(room.writes.first?.expectedSource == nil)
    let source = try #require(room.writes.last?.expectedSource)
    #expect(source.previousId == "e" && source.nextId == nil)
    edits.refresh(newer, revision: 2)
    #expect(!edits.editing && edits.draft == nil)
  }

  @Test("an insert elsewhere does not block Cancel or move another copy of a song")
  func insertedDuringUndo() throws {
    let move = try #require(JamPlaylistDraft.restoreMoves(original: ["a", "b", "c", "d"],
                                                         current: ["b", "c", "d", "a"]).first)
    var rows = try items("xbcda")
    #expect(move.apply(to: &rows))
    #expect(rows.map(\.itemId) == ["x", "a", "b", "c", "d"])
  }

  @Test("An intervening reorder between restore requests invalidates the old restore plan")
  func changedDuringRestore() async throws {
    let room = try Room(items("abcdef"))
    let edits = JamPlaylistEdits()
    edits.begin(room.rows, revision: 0)
    edits.drop("f", after: nil, host: room.host)
    edits.drop("a", after: "e", host: room.host)
    let otherOrder = try items("abcfde")
    room.onRead = {
      if room.reads == 2 {
        room.rows = otherOrder
        edits.refresh(room.rows, revision: 4)
      }
    }
    edits.cancel(host: room.host)
    await edits.worker?.value
    room.onRead = nil
    #expect(room.rows == otherOrder)
    #expect(room.writes.map(\.itemId) == ["f", "a", "a"])
    #expect(room.reads == 2)
  }

  @Test("A refusal stops pending and restore moves at the last successful order")
  func refused() async throws {
    for refused in [1, 2, 3] {
      let room = try Room(items("abcdef"))
      let edits = JamPlaylistEdits()
      edits.begin(room.rows, revision: 0)
      room.refuse = refused
      edits.drop("f", after: nil, host: room.host)
      edits.drop("a", after: "e", host: room.host)
      edits.cancel(host: room.host)
      await edits.worker?.value
      #expect(room.writes.count == refused)
      #expect(!edits.editing)
      #expect(edits.worker == nil)
      if refused == 1 { #expect(edits.draft == nil) }
      else { #expect(edits.draft?.rows == room.rows) }
    }
  }

  @Test("Revoked permission or a cancelled worker cannot replay queued moves")
  func revoked() async throws {
    for cancelled in [false, true] {
      let room = try Room(items("abcd"))
      let edits = JamPlaylistEdits()
      edits.begin(room.rows, revision: 0)
      room.onWrite = { _ in
        if cancelled { edits.stop() } else { room.allowed = false }
      }
      edits.drop("a", after: "d", host: room.host)
      edits.drop("b", after: "d", host: room.host)
      edits.cancel(host: room.host)
      await edits.worker?.value
      room.onWrite = nil
      #expect(room.writes.count == 1)
      #expect(room.reads == 0)
      #expect(edits.draft == nil)
      #expect(!edits.editing)
      #expect(edits.worker == nil)
    }
  }

  @Test("A cancelled save finishing during the next edit cannot hide a peer reorder", arguments: [false, true])
  func cancelledSave(duringRead: Bool) async throws {
    let edits = JamPlaylistEdits()
    let room = try Room(items("abcd"))
    let peerOrder = try items("bcda")
    edits.begin(room.rows, revision: 0)

    // Hold the old worker in either the move request or the follow-up order check.
    let resume: CheckedContinuation<Void, Never> = await withCheckedContinuation { waiting in
      func hold() async {
        await withCheckedContinuation { waiting.resume(returning: $0) }
      }
      let old = JamPlaylistEdits.Host(allowed: { true }, write: { _ in
        if duringRead { edits.refresh(room.rows, revision: 1) } else { await hold() }
        return 1
      }, read: {
        await hold()
        return nil
      })
      edits.drop("a", after: "d", host: old)
    }
    let cancelled = try #require(edits.worker)
    edits.stop()
    edits.begin(room.rows, revision: 2)
    let host = JamPlaylistEdits.Host(allowed: { true }, write: { move in
      resume.resume()
      await cancelled.value
      #expect(move.apply(to: &room.rows))
      // A peer moves D after C before our acknowledgement returns.
      room.rows = peerOrder
      edits.refresh(peerOrder, revision: 3)
      return 3
    }, read: room.host.read)
    #expect(edits.drop("a", after: "c", host: host))
    edits.done()
    await edits.worker?.value
    #expect(room.reads == 1)
    #expect(edits.draft == nil)
  }

  @Test("Re-entering reorder during a restore read stops later undo moves")
  func restarted() async throws {
    let room = try Room(items("abcd"))
    let edits = JamPlaylistEdits()
    edits.begin(room.rows, revision: 0)
    edits.drop("a", after: "d", host: room.host)
    room.onRead = { edits.begin(room.rows, revision: 1) }
    edits.cancel(host: room.host)
    await edits.worker?.value
    room.onRead = nil
    #expect(edits.editing)
    #expect(edits.draft?.rows == room.rows)
    #expect(room.writes.count == 1)
  }

  @Test("A missing destination, removed row or unchanged drop never guesses an index")
  func stale() async throws {
    let room = try Room(items("abcd"))
    let edits = JamPlaylistEdits()
    edits.begin(room.rows, revision: 0)
    room.rows = try items("bac")
    edits.refresh(room.rows, revision: 1)
    #expect(!edits.drop("a", after: "d", host: room.host))
    #expect(!edits.drop("d", after: nil, host: room.host))
    #expect(!edits.drop("a", after: "b", host: room.host))
    #expect(!edits.drop("a", after: "a", host: room.host))
    edits.cancel(host: room.host)
    await edits.worker?.value
    #expect(room.writes.isEmpty)
    #expect(room.reads == 0)
  }

  @Test("Preserves the longest ordered subsequence and resolves each anchor against the previous move")
  func minimumMoves() throws {
    for (before, current, expected, count) in [
      ("abcdef", "abcdef", "abcdef", 0), ("abcd", "bcad", "abcd", 1),
      ("abcdefgh", "hbcdefga", "abcdefgh", 2), ("abcdef", "fcaeb", "abcef", 3),
      ("abcdef", "fedcba", "abcdef", 5), ("abcd", "xbaycd", "xabycd", 1)
    ] {
      var rows = try items(current)
      let moves = JamPlaylistDraft.restoreMoves(original: before.map(String.init), current: rows.map(\.itemId))
      #expect(moves.count == count)
      for move in moves {
        let applied = move.apply(to: &rows)
        #expect(applied)
        #expect(rows[move.toIndex].itemId == move.itemId)
      }
      #expect(rows.map(\.itemId) == expected.map(String.init))
    }
  }

  @Test("A concurrent post-move refresh with a peer edit during write ack does not corrupt confirmed or wedge draft")
  func concurrentPostMoveRefreshAndPeerEdit() async throws {
    let room = try Room(items("abcd"))
    let edits = JamPlaylistEdits()
    edits.begin(room.rows, revision: 0)
    // Simulate: move (a after c) commits on server -> bcad, then a peer moves d after c -> bcda,
    // and /session delivers refresh(bcda, rev: 1) before our POST /move HTTP response returns.
    let host = JamPlaylistEdits.Host(allowed: { room.allowed }, write: { move in
      room.writes.append(move)
      #expect(move.apply(to: &room.rows))
      room.rows = try! self.items("bcda")
      edits.refresh(room.rows, revision: 1)
      return 1
    }, read: {
      room.reads += 1
      return room.rows
    }, stale: { room.stale += 1 })
    #expect(edits.drop("a", after: "c", host: host))
    edits.done()
    await edits.worker?.value
    #expect(room.reads == 1)
    // Draft must settle and release instead of staying permanently wedged at bcad.
    #expect(edits.draft == nil)
    #expect(!edits.editing)
  }

  @Test("A concurrent post-move refresh that already satisfies the move settles without an extra read")
  func concurrentPostMoveRefreshAlreadySatisfied() async throws {
    let room = try Room(items("abcd"))
    let edits = JamPlaylistEdits()
    edits.begin(room.rows, revision: 0)
    let host = JamPlaylistEdits.Host(allowed: { room.allowed }, write: { move in
      room.writes.append(move)
      #expect(move.apply(to: &room.rows))
      edits.refresh(room.rows, revision: 1)
      return 1
    }, read: {
      room.reads += 1
      return room.rows
    }, stale: { room.stale += 1 })
    #expect(edits.drop("a", after: "c", host: host))
    edits.done()
    await edits.worker?.value
    #expect(room.reads == 0)
    #expect(edits.draft == nil)
  }

  @Test("A concurrent pre-move insert during write ack reconciles confirmed so chained moves stay accurate")
  func concurrentPreMoveInsertChainedMoves() async throws {
    let room = try Room(items("abcd"))
    let edits = JamPlaylistEdits()
    edits.begin(room.rows, revision: 0)
    room.onWrite = { index in
      if index == 1 {
        // Peer inserts x at the front and refreshes before our move1 commits on server.
        let inserted = try! self.items("xabcd")
        room.rows = inserted
        edits.refresh(inserted, revision: 1)
      }
    }
    #expect(edits.drop("a", after: "c", host: room.host))
    #expect(edits.drop("d", after: "b", host: room.host))
    edits.done()
    await edits.worker?.value
    room.onWrite = nil
    // Server order after x inserted, a after c (xbcad), then d after b (xbdca).
    #expect(room.rows.map(\.itemId) == ["x", "b", "d", "c", "a"])
    #expect(edits.draft?.rows == room.rows)
    edits.refresh(room.rows, revision: 2)
    #expect(edits.draft == nil)
  }

  @Test("A concurrent refresh followed by a refused write reverts to the refreshed server order")
  func concurrentRefreshThenRefusal() async throws {
    let room = try Room(items("abcd"))
    let edits = JamPlaylistEdits()
    edits.begin(room.rows, revision: 0)
    room.refuse = 1
    room.onWrite = { _ in
      let reduced = try! self.items("abd")
      room.rows = reduced
      edits.refresh(reduced, revision: 1)
    }
    #expect(edits.drop("a", after: "c", host: room.host))
    await edits.worker?.value
    room.onWrite = nil
    #expect(!edits.editing)
    // Reverted to abd which matches displayedOrder -> released cleanly.
    #expect(edits.draft == nil)
  }

  @Test("Auto-exits reorder mode when remote edits drop the playlist to one or zero songs")
  func autoExitReorderOnSingleSong() async throws {
    let room = try Room(items("abc"))
    let edits = JamPlaylistEdits()
    // Cannot enter reorder mode with 0 or 1 song.
    edits.begin(try items("a"), revision: 0)
    #expect(!edits.editing && edits.draft == nil)
    edits.begin([], revision: 0)
    #expect(!edits.editing && edits.draft == nil)

    // Enter reorder mode with 3 songs, then remote edit drops it to 1 song.
    edits.begin(room.rows, revision: 0)
    #expect(edits.editing)
    edits.refresh(try items("a"), revision: 1)
    #expect(!edits.editing)
    #expect(edits.draft == nil)

    // Also auto-exits when dropping to 0 songs while a write is in flight.
    edits.begin(room.rows, revision: 2)
    #expect(edits.editing)
    let host = JamPlaylistEdits.Host(allowed: { true }, write: { _ in
      room.rows = []
      edits.refresh([], revision: 3)
      return 3
    }, read: {
      room.rows
    })
    #expect(edits.drop("a", after: "c", host: host))
    await edits.worker?.value
    #expect(!edits.editing)
    #expect(edits.draft == nil)
  }
}
