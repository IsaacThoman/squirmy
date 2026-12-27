import Foundation
import SquirmyKit
import Testing
@testable import SquirmyRemote

@Suite("Guest Search results")
struct JamSearchTests {
  private func page(_ scope: JamScope = .track) -> JamSearchPage {
    JamSearchPage(query: JamQuery(text: "blue", scope: scope, filter: JamFilter()), revision: 3)
  }

  private func result(_ ids: [Int], _ status: CatalogStatus = .ready) throws -> JamResults {
    let tracks = ids.map { TrackSummary(id: String($0), title: "Track \($0)", artistCredit: "Test") }
    let response = SearchResponse(library: SearchResults(tracks: tracks), catalogStatus: status)
    return try JSONDecoder().decode(JamResults.self, from: JSONEncoder().encode(response))
  }

  @Test("Browse by Genre shows the six largest genres and resolves ties by name")
  func genreOrder() {
    let library = ["Folk", "Alternative", "Jazz", "Indie", "Pop", "Classical", "Electronic", "Rock"]
    let genres = zip(library, [5, 5, 1, 4, 11, 1, 10, 6]).map { JamGenre(name: $0, albumCount: $1) }
    #expect(JamGenre.searchLanding(genres).map(\.name) == ["Pop", "Electronic", "Rock", "Alternative", "Folk", "Indie"])
    #expect(JamGenre.searchLanding([]).isEmpty)
  }

  @Test("Recently Viewed refreshes only shared lists and keeps opened artists and albums")
  func openedCollection() {
    let artist = ArtistSummary(id: "artist", name: "Mira Vale")
    let album = AlbumSummary(id: "album", title: "Blue Hour", artistCredit: artist.name)
    let list = LibraryItem.playlist(.init(id: "list", name: "Evening"), playedAt: nil, pinned: false)
    let recent = [JamResult(opening: .artist(artist, playedAt: nil, pinned: false)),
                  JamResult(opening: .album(album, playedAt: nil, pinned: false)), JamResult(opening: list)]
    #expect(recent == [.artist(artist), .album(album), .collection(list)])
    #expect(JamSearchIndex.pending.visible(recent, at: 4, shared: true) == [.artist(artist), .album(album)])
  }

  @Test("the fast batch is capped and stays in place when the final ranking changes")
  func preview() throws {
    var found = page(.all)
    #expect(found.query.limit == 20)
    found.received(try result(Array(1...20), .pending), at: 0)
    #expect(found.items.map(\.id) == (1...5).map { "track:\($0)" })
    #expect(found.next == nil)
    found.received(try result([99, 3, 2, 4, 5, 1] + Array(6...22)), at: 0)
    #expect(found.items.prefix(6).map(\.id) == ["track:1", "track:2", "track:3", "track:4", "track:5", "track:99"])
    #expect(found.items.count == 23)
    #expect(found.next == nil)
  }

  @Test("a fast playlist match stays under the user's finger when the catalog arrives")
  func mixed() throws {
    let song = JamResult.track(.init(id: "song", title: "Evening", artistCredit: "Mira Vale"))
    let lists = (1...7).map { index in
      JamResult.collection(.playlist(.init(id: "list-\(index)", name: "Evening \(index)"), playedAt: nil, pinned: false))
    }
    let first = JamSearchPreview.mixed([], collections: lists, previous: nil, query: "eve", revision: 1, pending: true)
    #expect(first == Array(lists.prefix(5)))
    let previous = JamSearchPreview(text: "eve", scope: .catalog(.all), items: first, revision: 1)
    func mixed(_ query: String, revision: Int = 1, pending: Bool = false) -> [JamResult] {
      JamSearchPreview.mixed([song], collections: lists, previous: previous, query: query, revision: revision, pending: pending)
    }
    #expect(mixed("eve", pending: true) == first)
    #expect(mixed("eve") == first + [song] + lists.suffix(2))
    #expect(mixed("evening") == [song] + lists)
    #expect(mixed("eve", revision: 2) == [song] + lists)
  }

  @Test("a failed next page retries the same offset and overlapping pages never repeat a song")
  func paging() throws {
    var found = page()
    #expect(found.query.limit == 30)
    found.received(try result(Array(1...30)), at: 0)
    #expect(found.next == 30)
    found.failed(at: 30)
    #expect(found.failure == .more && found.offset == 30 && found.next == nil)
    #expect(found.items.count == 30)
    found.received(try result(Array(28...57), .pending), at: found.offset)
    #expect(found.items.count == 35 && found.next == nil)
    found.received(try result(Array(28...57)), at: 30)
    #expect(found.items.count == 57 && found.next == 60)
    #expect(found.failure == nil)
    found.received(try result(Array(55...58)), at: 60)
    #expect(found.items.map(\.id) == (1...58).map { "track:\($0)" })
    #expect(found.next == nil)
  }

  @Test("a page made up entirely of duplicates still advances until the server's last allowed offset")
  func limit() throws {
    var found = page()
    let overlap = try result(Array(1...30))
    for offset in stride(from: 0, through: 450, by: 30) {
      found.received(overlap, at: offset)
      #expect(found.next == (offset < 450 ? offset + 30 : nil))
      #expect(found.items.count == 30)
    }
  }

  @Test("retry distinguishes initial connection failure from a pending catalog losing its connection")
  func failures() throws {
    var found = page()
    found.failed(at: 0)
    #expect(found.failure == .search)
    found.received(try result([1, 2], .pending), at: 0)
    found.failed(at: 0)
    #expect(found.failure == .catalog && found.items.count == 2)
    found.received(try result([3, 2, 1]), at: 0)
    #expect(found.failure == nil && found.items.map(\.id) == ["track:1", "track:2", "track:3"])
  }

  @Test("Everything lends only matching kinds to a narrowed search, excluding revoked collections")
  func scopes() {
    let song = JamResult.track(.init(id: "song", title: "Blue", artistCredit: "Blue"))
    let list = JamResult.collection(.playlist(.init(id: "playlist", name: "Blues"), playedAt: nil, pinned: false))
    let mix = JamResult.collection(.mix(.init(id: "mix", name: "Blue Mix"), playedAt: nil, pinned: false))
    let mixed = JamSearchPreview(text: "Blue", scope: .catalog(.all), items: [list, song, mix], revision: 1)
    #expect(mixed.rows(for: "Blue", scope: .catalog(.track), revision: 1) == [song])
    #expect(mixed.rows(for: "blu", scope: .mixes, revision: 1) == [mix])
    #expect(mixed.rows(for: "blues", scope: .playlists, revision: 1) == [list])
    #expect(mixed.rows(for: "Blue", scope: .catalog(.lyrics), revision: 1).isEmpty)
    #expect(mixed.rows(for: "Other", scope: .catalog(.track), revision: 1).isEmpty)
    #expect(mixed.rows(for: "Other", scope: .catalog(.all), revision: 1) == [list, song, mix])
    #expect(mixed.rows(for: "Blue", scope: .catalog(.all), revision: 2) == [song])
    #expect(mixed.rows(for: "Blue", scope: .mixes, revision: 2).isEmpty)
  }
}
