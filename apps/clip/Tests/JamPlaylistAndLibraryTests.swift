import Foundation
import SquirmyKit
import Testing
@testable import SquirmyRemote

@Suite("Playlist removals, feedback, cursor cycles and punctuation search")
struct JamPlaylistAndLibraryTests {
  private struct Row: Identifiable, Codable, Sendable, Equatable {
    let id: String
  }

  private func playlistItem(_ id: String, durationMs: Int = 180_000) throws -> PlaylistItem {
    let json = #"{"itemId":"\#(id)","track":{"id":"track-\#(id)","title":"Song \#(id)","artists":[],"durationMs":\#(durationMs)}}"#
    return try JSONDecoder().decode(PlaylistItem.self, from: Data(json.utf8))
  }

  @Test("Optimistic playlist song removal does not snap back across concurrent libraryRevision bumps")
  func optimisticRemovalNoSnapback() throws {
    let a = try playlistItem("a", durationMs: 100_000)
    let b = try playlistItem("b", durationMs: 200_000)
    let c = try playlistItem("c", durationMs: 300_000)
    let d = try playlistItem("d", durationMs: 150_000)
    let initial = [a, b, c]
    let baseSummary = PlaylistSummary(id: "p1", name: "Road", trackCount: 3, durationMs: 600_000)

    var removals = JamPlaylistRemovals()
    let token = removals.start("b")
    #expect(removals.isRemoving)
    #expect(removals.filter(initial).map(\.itemId) == ["a", "c"])
    let duringSummary = removals.summary(from: baseSummary, items: initial)
    #expect(duringSummary.trackCount == 2 && duringSummary.durationMs == 400_000)

    // A concurrent libraryRevision bump arrives with a newly added song d while b is still present.
    let concurrentRev = [a, b, c, d]
    let concurrentSummary = PlaylistSummary(id: "p1", name: "Road", trackCount: 4, durationMs: 750_000)
    removals.reconcile(with: concurrentRev)
    #expect(removals.filter(concurrentRev).map(\.itemId) == ["a", "c", "d"])

    // DELETE succeeds, but editLibrary skips bumping libraryRevision so the view still has concurrentRev.
    removals.finish(token, succeeded: true, currentItems: concurrentRev)
    #expect(!removals.isRemoving)
    #expect(removals.confirmed == ["b"])
    #expect(removals.filter(concurrentRev).map(\.itemId) == ["a", "c", "d"])
    let postAckSummary = removals.summary(from: concurrentSummary, items: concurrentRev)
    #expect(postAckSummary.trackCount == 3 && postAckSummary.durationMs == 550_000)

    // Once the server snapshot without b arrives, confirmed clears cleanly.
    let finalRev = [a, c, d]
    removals.reconcile(with: finalRev)
    #expect(removals.confirmed.isEmpty)
    #expect(removals.filter(finalRev).map(\.itemId) == ["a", "c", "d"])
  }

  @Test("Failed removal restores the item immediately without leaving stale confirmed IDs")
  func failedRemovalRestoresItem() throws {
    let a = try playlistItem("a")
    let b = try playlistItem("b")
    let rows = [a, b]
    var removals = JamPlaylistRemovals()
    let token = removals.start("b")
    #expect(removals.filter(rows).map(\.itemId) == ["a"])
    removals.finish(token, succeeded: false, currentItems: rows)
    #expect(!removals.isRemoving)
    #expect(removals.confirmed.isEmpty)
    #expect(removals.filter(rows).map(\.itemId) == ["a", "b"])
  }

  @Test("JamLibraryPages stops on 2-step and 3-step cursor cycles across single and incremental loads")
  func cursorCycleDetection() async throws {
    // 2-step cycle in a single pageCount: .max load: nil -> "A" -> "B" -> "A"
    var seenTwoStep = [String?]()
    let twoStep = try await JamLibraryPages<Row>().loaded(revision: 1, pageCount: .max) { cursor in
      seenTwoStep.append(cursor)
      switch cursor {
      case nil: return Page(items: [Row(id: "1")], nextCursor: "A")
      case "A": return Page(items: [Row(id: "2")], nextCursor: "B")
      case "B": return Page(items: [Row(id: "3")], nextCursor: "A")
      default: Issue.record("Unexpected cursor \(String(describing: cursor))"); return Page(items: [], nextCursor: nil)
      }
    }
    #expect(seenTwoStep == [nil, "A", "B"])
    #expect(twoStep.rows.map(\.id) == ["1", "2", "3"])
    #expect(twoStep.cursor == nil)

    // 3-step cycle across incremental page loads at the same revision: nil -> "A" -> "B" -> "C" -> "A"
    var pages = JamLibraryPages<Row>()
    let fetchThreeStep: (String?) async throws -> Page<Row> = { cursor in
      switch cursor {
      case nil: return Page(items: [Row(id: "1")], nextCursor: "A")
      case "A": return Page(items: [Row(id: "2")], nextCursor: "B")
      case "B": return Page(items: [Row(id: "3")], nextCursor: "C")
      case "C": return Page(items: [Row(id: "4")], nextCursor: "A")
      default: Issue.record("Unexpected cursor \(String(describing: cursor))"); return Page(items: [], nextCursor: nil)
      }
    }
    pages = try await pages.loaded(revision: 5, pageCount: 1, fetch: fetchThreeStep)
    #expect(pages.cursor == "A")
    pages = try await pages.loaded(revision: 5, pageCount: 2, fetch: fetchThreeStep)
    #expect(pages.cursor == "B")
    pages = try await pages.loaded(revision: 5, pageCount: 3, fetch: fetchThreeStep)
    #expect(pages.cursor == "C")
    pages = try await pages.loaded(revision: 5, pageCount: 4, fetch: fetchThreeStep)
    #expect(pages.cursor == nil)
    #expect(pages.rows.map(\.id) == ["1", "2", "3", "4"])

    // A new revision resets visited cursors so "A" is valid again.
    let fresh = try await pages.loaded(revision: 6, pageCount: 2) { cursor in
      cursor == nil ? Page(items: [Row(id: "10")], nextCursor: "A") : Page(items: [Row(id: "11")], nextCursor: nil)
    }
    #expect(fresh.rows.map(\.id) == ["10", "11"])
  }

  @Test("Punctuation-only queries like !!! stay local instead of hitting ranked server search")
  func punctuationQueriesStayLocal() {
    let bang = JamLibraryQuery("!!!")
    #expect(!bang.empty)
    #expect(!bang.ranked)
    #expect(bang.pagesOnScroll(in: .items))
    #expect(bang.pagesOnScroll(in: .artists))
    let band = ArtistSummary(id: "chk", name: "!!!")
    let other = ArtistSummary(id: "other", name: "Maré")
    let items: [LibraryItem] = [.artist(band, playedAt: nil, pinned: false), .artist(other, playedAt: nil, pinned: false)]
    #expect(bang.collections(items).map(\.id) == ["artist:chk"])

    // Queries with only 1 alphanumeric char also stay local (server matchKey is too short).
    #expect(!JamLibraryQuery("a!").ranked)
    #expect(!JamLibraryQuery("---").ranked)
    #expect(!JamLibraryQuery("🎵🎵").ranked)

    // Queries with 2+ alphanumeric scalars still use ranked server search.
    #expect(JamLibraryQuery("ab").ranked)
    #expect(JamLibraryQuery("a-b").ranked)
    #expect(JamLibraryQuery("日本").ranked)
    #expect(!JamLibraryQuery("&").ranked)
  }

  @Test("PlaylistSheet feedback covers specific error codes, disconnect lifecycle, duplicate skips and new playlists")
  func playlistSheetHelpers() {
    // New playlists must never skip duplicates so compilation duplicates survive.
    #expect(!JamPlaylistPicker.skipDuplicatesOnNewPlaylist)

    // Momentary disconnect keeps open drafts; View Only or session end dismisses.
    #expect(JamPlaylistFeedback.shouldKeepOpen(ended: false, allowLibraryEdits: true))
    #expect(!JamPlaylistFeedback.shouldKeepOpen(ended: false, allowLibraryEdits: false))
    #expect(!JamPlaylistFeedback.shouldKeepOpen(ended: false, allowLibraryEdits: nil))
    #expect(!JamPlaylistFeedback.shouldKeepOpen(ended: true, allowLibraryEdits: true))

    // Server error codes produce accurate messages instead of generic fallback copy.
    #expect(JamPlaylistFeedback.createFailure(JamFailure(code: "too_many_playlists", message: "limit"))
      == "This library has reached its playlist limit.")
    #expect(JamPlaylistFeedback.createFailure(JamFailure(code: "rate_limited", message: "slow down"))
      == "Too many requests. Try again in a moment.")
    #expect(JamPlaylistFeedback.createFailure(nil) == "Check your connection and try again.")

    #expect(JamPlaylistFeedback.addFailure(JamFailure(code: "playlist_full", message: "full"), playlist: "Road")
      == "“Road” is full and can’t hold more songs.")
    #expect(JamPlaylistFeedback.addFailure(JamFailure(code: "playlist_full", message: "full"), trackCount: 2)
      == "This playlist is full and can’t hold more songs.")
    #expect(JamPlaylistFeedback.addFailure(JamFailure(code: "rate_limited", message: "slow"), playlist: "Road")
      == "Too many requests. Try again in a moment.")
    #expect(JamPlaylistFeedback.addFailure(JamFailure(code: "too_many_playlists", message: "limit"))
      == "This library has reached its playlist limit.")
    #expect(JamPlaylistFeedback.addFailure(nil, playlist: "Road") == "Couldn’t add to “Road”. Try again.")
    #expect(JamPlaylistFeedback.addFailure(nil, trackCount: 1) == "Couldn’t add the song to it. Try again.")
    #expect(JamPlaylistFeedback.addFailure(nil, trackCount: 3) == "Couldn’t add the songs to it. Try again.")

    // Concurrent multi-track duplicate skip notices.
    #expect(JamPlaylistFeedback.skippedDuplicates(playlists: []) == nil)
    #expect(JamPlaylistFeedback.skippedDuplicates(playlists: ["Road"]) == "Songs already in “Road” were skipped.")
    #expect(JamPlaylistFeedback.skippedDuplicates(playlists: ["Road", "Chill"])
      == "Songs already in “Road” and “Chill” were skipped.")
    #expect(JamPlaylistFeedback.skippedDuplicates(playlists: ["Road", "Chill", "Night"])
      == "Songs already in “Road”, “Chill” and “Night” were skipped.")
  }

  @Test("Collection preview never collapses skeleton rows to zero when trackCount is zero")
  func previewSkeletonRowsNonZero() {
    let emptyAlbum = LibraryItem.album(AlbumSummary(id: "a", title: "A", artistCredit: "B", trackCount: 0), playedAt: nil, pinned: false)
    let knownAlbum = LibraryItem.album(AlbumSummary(id: "a2", title: "A2", artistCredit: "B", trackCount: 12), playedAt: nil, pinned: false)
    let emptyPlaylist = LibraryItem.playlist(PlaylistSummary(id: "p", name: "P", trackCount: 0), playedAt: nil, pinned: false)
    let emptyMix = LibraryItem.mix(MixSummary(id: "m", name: "Mix 3 · Indie Folk", trackCount: 0), playedAt: nil, pinned: false)
    #expect(emptyAlbum.previewSkeletonRows == 8)
    #expect(knownAlbum.previewSkeletonRows == 12)
    #expect(emptyPlaylist.previewSkeletonRows == 8)
    #expect(emptyMix.previewSkeletonRows == 8)
    #expect(emptyMix.jamTitle == "Indie Folk Mix")
  }
}
