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
}
