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

  @Test("Backspacing and switching scopes reuse only matching, current Search answers")
  func recentAnswers() throws {
    let now = ContinuousClock.now
    var cache = JamBrowseCache<JamQuery, JamSearchPage>()
    var songs = page()
    songs.received(try result(Array(1...30)), at: 0)
    cache.store(songs, for: songs.query, revision: 3, now: now)
    let filtered = JamQuery(text: "blue", scope: .track, filter: JamFilter(quality: "lossless"))
    #expect(cache.value(for: filtered, revision: 3, now: now) == nil)
    #expect(cache.value(for: page(.album).query, revision: 3, now: now) == nil)
    #expect(cache.value(for: songs.query, revision: 4, now: now) == nil)
    #expect(cache.value(for: songs.query, revision: 3, now: now + .seconds(60)) == nil)
    let first = try #require(cache.value(for: songs.query, revision: 3, now: now + .seconds(59)))
    #expect(first.items == songs.items && first.next == 30)
    songs.received(try result([31]), at: 30)
    cache.store(songs, for: songs.query, revision: 3, now: now)
    #expect(cache.value(for: songs.query, revision: 3, now: now)?.items.last?.id == "track:31")
    for count in 1...6 {
      let query = JamQuery(text: "blue \(count)", scope: .all, filter: JamFilter())
      cache.store(JamSearchPage(query: query, revision: 3), for: query, revision: 3, now: now)
    }
    #expect(cache.value(for: songs.query, revision: 3, now: now) == nil)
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
    let library = JamSearchLibrary(revision: 1, items: (1...7).map { index in
      .playlist(.init(id: "list-\(index)", name: "Evening \(index)"), playedAt: nil, pinned: false)
    })
    let lists = library.items.map(JamResult.collection)
    let first = JamSearchPreview.mixed([], scores: [:], library: library, previous: nil, query: "eve", revision: 1, pending: true)
    #expect(first == Array(lists.prefix(5)))
    let previous = JamSearchPreview(text: "eve", scope: .catalog(.all), items: first, revision: 1)
    func mixed(_ query: String, revision: Int = 1, pending: Bool = false) -> [JamResult] {
      JamSearchPreview.mixed([song], scores: [song.id: 0.88], library: library, previous: previous,
                             query: query, revision: revision, pending: pending)
    }
    #expect(mixed("eve", pending: true) == first)
    #expect(mixed("eve") == first + [song] + lists.suffix(2))
    #expect(mixed("evening") == [song] + lists)
    #expect(mixed("eve", revision: 2) == [song])
  }

  @Test("later-word playlists wait for the catalog and share its weighted ranking")
  func blue() throws {
    let library = JamSearchLibrary(revision: 3, items: [
      .playlist(.init(id: "song", name: "Similar to Blue in the Dark · 24"), playedAt: nil, pinned: false),
      .playlist(.init(id: "album", name: "Similar to Blue Hour"), playedAt: nil, pinned: false),
      .playlist(.init(id: "unrelated", name: "JetBlue"), playedAt: nil, pinned: false),
    ])
    let json = #"""
      {
        "library": {
          "artists": [], "albums": [{"id":"a","title":"Blue Hour","artists":[]}],
          "tracks": [{"id":"t","title":"Blue in the Dark","artists":[],"availability":"server"},
                     {"id":"u","title":"Blue Sky","artists":[],"availability":"none"}],
          "ranked": [{"id":"a","type":"album","score":0.62},{"id":"t","type":"track","score":0.61},
                     {"id":"u","type":"track","score":0.65}]
        },
        "catalogStatus": "ready"
      }
      """#
    var found = page(.all)
    func rows(_ answer: JamSearchPage, pending: Bool) -> [String] {
      JamSearchPreview.mixed(answer.items, scores: answer.scores, library: library, previous: nil,
                             query: "blue", revision: 3, pending: pending).map(\.id)
    }
    #expect(rows(found, pending: true).isEmpty)
    found.received(try JSONDecoder().decode(JamResults.self, from: Data(json.utf8)), at: 0)
    #expect(rows(found, pending: false) == ["album:a", "track:t", "playlist:song", "playlist:album", "track:u"])
    #expect(library.matches("blue", scope: .playlists).map(\.id) == ["playlist:song", "playlist:album"])
  }

  @Test("the same normalized name comparison ranks exact, article, compact, prefix and later words")
  func collectionScores() {
    let names = ["Songs by Rock & Roll", "Rock & Rollers", "Rock & Roll Songs", "The Röck & Roll", "Rockandroll", "Rock and Roll"]
    let library = JamSearchLibrary(revision: 1, items: names.enumerated().map { index, name in
      .playlist(.init(id: String(index), name: name), playedAt: nil, pinned: false)
    })
    let ids = library.matches("ROCK & roll", scope: .playlists).map(\.id)
    #expect(ids == [5, 3, 4, 2, 1, 0].map { "playlist:\($0)" })
    let song = JamResult.track(.init(id: "song", title: "Rock and Roll Song", artistCredit: "Mira Vale"))
    let rows = JamSearchPreview.mixed([song], scores: [song.id: 0.76], library: library, previous: nil,
                                     query: "rock and roll", revision: 1, pending: true)
    #expect(rows.map(\.id) == ["playlist:5", "track:song", "playlist:3", "playlist:4", "playlist:2"])
    #expect(JamSearchKey.normalized("Café’s '80s — R&B") == "cafes 80s r and b")
  }

  @Test("a single scalar keeps the landing page and symbol-only queries never match every playlist")
  func shortQueries() {
    for input in ["", "b", "日", "🎵", "!"] { #expect(!JamSearchKey.active(input)) }
    for input in ["b!", "!!!", "🎵🎵", "日本", "e\u{301}"] { #expect(JamSearchKey.active(input)) }
    let index = JamSearchLibrary(revision: 1, items: [
      .playlist(.init(id: "blue", name: "Blue"), playedAt: nil, pinned: false),
    ])
    #expect(index.matches("b", scope: .playlists).isEmpty)
    #expect(index.matches("b!", scope: .catalog(.all)).isEmpty)
    #expect(index.matches("b!", scope: .playlists).map(\.id) == ["playlist:blue"])
    #expect(index.matches("!!!", scope: .catalog(.all)).isEmpty)
    #expect(index.matches("!!!", scope: .playlists).isEmpty)
  }

  @Test("Everything limits each kind after ranking and dedicated scopes keep all results")
  func mixedLimits() {
    let lists: [LibraryItem] = (0..<25).map {
      .playlist(.init(id: "list-\($0)", name: "Similar to Blue \($0)"), playedAt: nil, pinned: false)
    }
    let exact = LibraryItem.playlist(.init(id: "exact", name: "Blue"), playedAt: nil, pinned: false)
    let mixes: [LibraryItem] = (0..<12).map {
      .mix(.init(id: "mix-\($0)", name: "Blue Mix \($0)"), playedAt: nil, pinned: false)
    }
    let index = JamSearchLibrary(revision: 1, items: lists + [exact] + mixes)
    let results = index.matches("blue", scope: .catalog(.all))
    #expect(results.first == .collection(exact))
    #expect(results.count == 28)
    #expect(results.filter { $0.id.hasPrefix("mix:") }.count == 8)
    #expect(index.matches("blue", scope: .playlists).count == 26)
    #expect(index.matches("blue", scope: .mixes).count == 12)
  }

  @Test("a late refresh keeps a visible row in place and replaces its old title and contents")
  func refreshedOrder() {
    let old = JamResult.collection(.playlist(.init(id: "list", name: "Blue"), playedAt: nil, pinned: false))
    let deleted = JamResult.collection(.playlist(.init(id: "old", name: "Blues"), playedAt: nil, pinned: false))
    let new = LibraryItem.playlist(.init(id: "list", name: "Blue Sky", trackCount: 2), playedAt: nil, pinned: false)
    let index = JamSearchLibrary(revision: 2, items: [new])
    let song = JamResult.track(.init(id: "song", title: "Blue", artistCredit: "Mira Vale"))
    func refreshed(_ previous: JamSearchPreview) -> [JamResult] {
      JamSearchPreview.mixed([song], scores: [song.id: 0.95], library: index, previous: previous,
                             query: "blue", revision: 2, pending: false)
    }
    let shown = JamSearchPreview(text: "blue", scope: .catalog(.all), items: [deleted, old], revision: 2)
    #expect(refreshed(shown) == [.collection(new), song])
    let stale = JamSearchPreview(text: "blue", scope: .catalog(.all), items: [deleted, old], revision: 1)
    #expect(refreshed(stale) == [song, .collection(new)])
  }

  @Test("the same release and recording from two providers only appear once")
  func deduplicate() throws {
    let album = AlbumSummary(id: "a", title: "La Mer", artistCredit: "Céline", year: 2023)
    let duplicate = AlbumSummary(id: "b", title: "La Mer!", artistCredit: "Celine", year: 2023)
    var other = duplicate
    other.id = "c"
    other.year = 2024
    let song = TrackSummary(id: "t", title: "La Mer", artistCredit: "Céline", durationMs: 182_000)
    let copy = TrackSummary(id: "u", title: "La Mer", artistCredit: "Celine", durationMs: 181_900)
    let response = SearchResponse(library: SearchResults(albums: [album], tracks: [song]),
                                  catalog: SearchResults(albums: [duplicate, other], tracks: [copy]))
    let answer = try JSONDecoder().decode(JamResults.self, from: JSONEncoder().encode(response))
    #expect(answer.items.map(\.id) == ["track:t", "album:a", "album:c"])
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
    #expect(mixed.rows(for: "Blü", scope: .catalog(.track), revision: 1) == [song])
    #expect(mixed.rows(for: "Blue", scope: .catalog(.all), revision: 1, shared: false) == [song])
    #expect(mixed.rows(for: "Blue", scope: .catalog(.all), revision: 1, filter: JamFilter(decade: 1990)).isEmpty)
    #expect(mixed.rows(for: "B", scope: .catalog(.all), revision: 1).isEmpty)
    #expect(mixed.rows(for: "!!!", scope: .catalog(.track), revision: 1).isEmpty)
  }
}
