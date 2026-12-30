import Foundation
import SquirmyKit
import Synchronization
import Testing
@testable import SquirmyRemote

@Suite("Guest Search edge cases")
struct JamSearchEdgeTests {
  private func makePage(_ scope: JamScope = .track) -> JamSearchPage {
    JamSearchPage(query: JamQuery(text: "blue", scope: scope, filter: JamFilter()), revision: 3)
  }

  private func makeResult(_ ids: [Int], _ status: CatalogStatus = .ready) throws -> JamResults {
    let tracks = ids.map { TrackSummary(id: String($0), title: "Track \($0)", artistCredit: "Test") }
    let response = SearchResponse(library: SearchResults(tracks: tracks), catalogStatus: status)
    return try JSONDecoder().decode(JamResults.self, from: JSONEncoder().encode(response))
  }

  @Test("a late catalog ranking keeps refreshed hearts and checks only new rows")
  func heartsDuringSearch() throws {
    var page = makePage()
    page.received(try makeResult([1], .pending), at: 0)
    var hearts = JamSearchHeartState<String>()
    let refreshed = TrackSummary(id: "1", title: "Earlier title", artistCredit: "Test", liked: true)
    page.items = JamSearchLikes.merging([.track(refreshed)], into: page.items)
    hearts.markChecked(page.items.map(\.id), target: "blue", revision: 4)

    // The request predates the host's edit. Its ranking and metadata are useful,
    // but the first song's heart has already been checked at the newer revision.
    page.received(try makeResult([2, 1]), at: 0, libraryRevision: 4)
    guard case .track(let first, _) = page.items.first else {
      Issue.record("Expected the pending song to stay first")
      return
    }
    #expect(first.id == "1")
    #expect(first.liked)
    #expect(first.title == "Track 1")
    let pending = hearts.pending(in: page.items, target: "blue", revision: 4, originalRevision: page.revision)
    #expect(pending.map(\.id) == ["track:2"])
  }

  @Test("paginated catalog failure classifies as .more so bottom retry recovers infinite scroll")
  func paginatedCatalogFailure() throws {
    var page = makePage(.track)
    page.received(try makeResult(Array(1...30), .ready), at: 0)
    #expect(page.failure == nil && page.next == 30)

    // Catalog fails on page 2 (offset > 0), with or without partial library rows.
    page.received(try makeResult([31], .failed), at: 30)
    #expect(page.failure == .more)
    #expect(page.offset == 30)
    #expect(page.next == nil)
    #expect(page.items.count == 31)

    // Retrying the same offset recovers cleanly and resumes pagination.
    page.received(try makeResult(Array(31...60), .ready), at: page.offset)
    #expect(page.failure == nil)
    #expect(page.next == 60)
    #expect(page.items.count == 60)
    #expect(page.items.last?.id == "track:60")

    // First-page catalog failure still classifies as .catalog and pauses paging.
    var firstPage = makePage(.track)
    firstPage.received(try makeResult(Array(1...30), .failed), at: 0)
    #expect(firstPage.failure == .catalog)
    #expect(firstPage.next == nil)
  }

  @Test("paginated results deduplicate cross-page catalog copies by searchIdentity")
  func crossPageSearchIdentityDedup() throws {
    let libraryTrack = TrackSummary(id: "lib-1", title: "La Mer", artistCredit: "Céline", durationMs: 182_000)
    let filler = (2...30).map { TrackSummary(id: "lib-\($0)", title: "Song \($0)", artistCredit: "Artist") }
    let page0 = try JSONDecoder().decode(
      JamResults.self,
      from: JSONEncoder().encode(SearchResponse(library: SearchResults(tracks: [libraryTrack] + filler), catalogStatus: .ready))
    )
    let catalogDuplicate = TrackSummary(id: "cat-1", title: "La Mer!", artistCredit: "Celine", durationMs: 181_900)
    let uniqueNext = TrackSummary(id: "cat-31", title: "Fresh Song", artistCredit: "Artist", durationMs: 200_000)
    let page1 = try JSONDecoder().decode(
      JamResults.self,
      from: JSONEncoder().encode(SearchResponse(library: SearchResults(), catalog: SearchResults(tracks: [catalogDuplicate, uniqueNext]), catalogStatus: .ready))
    )

    var page = makePage(.track)
    page.received(page0, at: 0)
    page.received(page1, at: 30)
    #expect(page.items.count == 31)
    #expect(page.items.contains { $0.id == "track:lib-1" })
    #expect(!page.items.contains { $0.id == "track:cat-1" })
    #expect(page.items.last?.id == "track:cat-31")
  }

  @Test("JamSearchLikes.merging preserves distinct lyric and credit notes on duplicate track IDs")
  func mergingPreservesDuplicateTrackNotes() {
    let unliked = TrackSummary(id: "t1", title: "Sunrise", artistCredit: "June", liked: false)
    var liked = unliked
    liked.liked = true
    let album = AlbumSummary(id: "a1", title: "Day", artistCredit: "June", liked: true)
    var unlikedAlbum = album
    unlikedAlbum.liked = false
    let untouched = TrackSummary(id: "t2", title: "Earlier Page", artistCredit: "June", liked: true)
    let playlist = LibraryItem.playlist(.init(id: "p1", name: "Renamed", trackCount: 2), playedAt: nil, pinned: false)

    let current: [JamResult] = [
      .track(untouched),
      .track(unliked, "waiting for sunrise"),
      .album(album),
      .collection(playlist),
      .track(unliked, "Composer · June"),
      .track(unliked),
    ]
    let fullResponse: [JamResult] = [
      .track(liked, "waiting for sunrise"),
      .album(unlikedAlbum),
      .track(liked, "Composer · June"),
    ]

    let merged = JamSearchLikes.merging(fullResponse, into: current)
    #expect(merged == [
      .track(untouched),
      .track(liked, "waiting for sunrise"),
      .album(unlikedAlbum),
      .collection(playlist),
      .track(liked, "Composer · June"),
      .track(liked),
    ])

    // Even a deduplicated single-entry response updates every copy without clobbering notes.
    let singleResponse: [JamResult] = [.track(liked)]
    let mergedSingle = JamSearchLikes.merging(singleResponse, into: [
      .track(unliked, "waiting for sunrise"),
      .track(unliked, "Performer · June · Piano"),
    ])
    #expect(mergedSingle == [
      .track(liked, "waiting for sunrise"),
      .track(liked, "Performer · June · Piano"),
    ])
  }

  @Test("JamResults decodes lyrics and credits lossily and preserves instrument metadata")
  func lossyLyricsCreditsAndInstrument() throws {
    let json = #"""
      {
        "library": {
          "artists": [],
          "albums": [],
          "tracks": [],
          "ranked": [],
          "lyrics": [
            {"bad": true},
            {"track": {"id": "l1", "title": "Lantern", "artists": []}, "snippet": "a lantern in the harbor"}
          ],
          "credits": [
            "malformed",
            {
              "track": {"id": "c1", "title": "Woodwind Sketch", "artists": []},
              "matched": [
                {"broken": 123},
                {"artist": {"id": "a1", "name": "Nora Moss"}, "role": "performer", "instrument": "Viola da gamba"},
                {"artist": {"id": "a2", "name": "Harbor Hale"}, "role": "composer", "instrument": ""}
              ]
            }
          ]
        },
        "catalogStatus": "ready"
      }
      """#
    let results = try JSONDecoder().decode(JamResults.self, from: Data(json.utf8))
    #expect(results.items.map(\.id) == ["track:l1", "track:c1"])
    guard case .track(_, let lyricNote) = results.items[0],
          case .track(_, let creditNote) = results.items[1] else {
      Issue.record("Expected track results")
      return
    }
    #expect(lyricNote == "a lantern in the harbor")
    #expect(creditNote == "Performer · Nora Moss · Viola da gamba / Composer · Harbor Hale")
  }

  @Test("JamResults preserves lyric and credit excerpts when tracks also appear in library.tracks and deduplicates by searchIdentity")
  func excerptsAndSearchIdentityPreserved() throws {
    let json = #"""
      {
        "library": {
          "artists": [],
          "albums": [],
          "tracks": [
            {"id": "t1", "title": "Amber", "artistCredit": "Harbor Hale", "artists": [], "durationMs": 182000, "availability": "server"},
            {"id": "t2", "title": "Dusk", "artistCredit": "June", "artists": [], "durationMs": 200000, "availability": "server"}
          ],
          "ranked": [
            {"id": "t1", "type": "track", "score": 0.9},
            {"id": "t2", "type": "track", "score": 0.7}
          ],
          "lyrics": [
            {"track": {"id": "t1", "title": "Amber", "artistCredit": "Harbor Hale", "artists": [], "durationMs": 182000, "availability": "server"},
             "snippet": "glowing amber light"},
            {"track": {"id": "l-only", "title": "Blue Harbor", "artistCredit": "Mira", "artists": [], "durationMs": 150000, "availability": "server"},
             "snippet": "across the blue harbor"}
          ],
          "credits": [
            {"track": {"id": "t1-alt", "title": "Amber!", "artistCredit": "Harbor Hale", "artists": [], "durationMs": 181900, "availability": "server"},
             "matched": [{"artist": {"id": "a1", "name": "Harbor Hale"}, "role": "producer"}]},
            {"track": {"id": "t2", "title": "Dusk", "artistCredit": "June", "artists": [], "durationMs": 200000, "availability": "server"},
             "matched": [{"artist": {"id": "a2", "name": "Bo"}, "role": "performer", "instrument": "Drums"}]}
          ]
        },
        "catalog": {
          "artists": [],
          "albums": [],
          "tracks": [
            {"id": "cat-dup", "title": "Blue Harbor", "artistCredit": "Mira", "artists": [], "durationMs": 150100, "availability": "none"}
          ],
          "ranked": []
        },
        "catalogStatus": "ready"
      }
      """#
    let results = try JSONDecoder().decode(JamResults.self, from: Data(json.utf8))
    #expect(results.items.map(\.id) == ["track:t1", "track:t2", "track:l-only"])
    guard case .track(let first, let firstNote) = results.items[0],
          case .track(_, let secondNote) = results.items[1],
          case .track(let lyricOnly, let lyricOnlyNote) = results.items[2] else {
      Issue.record("Expected three track results")
      return
    }
    #expect(first.id == "t1")
    #expect(firstNote == "glowing amber light · Producer · Harbor Hale")
    #expect(secondNote == "Performer · Bo · Drums")
    #expect(lyricOnly.availability == .server)
    #expect(lyricOnlyNote == "across the blue harbor")
  }

  @Test("JamSearchLibrary matches mix.name, mix.coverName, and mix.description")
  func mixFieldMatching() {
    let daily = LibraryItem.mix(
      .init(id: "daily", name: "Mix 3 · Indie Folk", description: "Warm acoustic tracks for rainy mornings"),
      playedAt: nil, pinned: false
    )
    let titled = LibraryItem.mix(
      .init(id: "titled", name: "Acoustic Sessions", description: "Live studio cuts", custom: true),
      playedAt: nil, pinned: false
    )
    let index = JamSearchLibrary(revision: 4, items: [daily, titled])

    // Raw mix.name ("Mix 3 · Indie Folk") matches even though coverName is "Indie Folk Mix".
    #expect(index.matches("mix 3", scope: .mixes) == [.collection(daily)])
    // coverName ("Indie Folk Mix") still matches.
    #expect(index.matches("indie folk", scope: .mixes) == [.collection(daily)])
    // mix.description matches in both Mixes and Everything scopes.
    #expect(index.matches("rainy", scope: .mixes) == [.collection(daily)])
    #expect(index.matches("rainy", scope: .catalog(.all)) == [.collection(daily)])
    // Title match outranks a description-only match for the same query.
    #expect(index.matches("acoustic", scope: .mixes) == [.collection(titled), .collection(daily)])
  }

  @Test("JamSearchHeartState fetches paginated hearts incrementally without re-checking prior pages")
  func incrementalHeartRefreshState() {
    let t1 = JamResult.track(.init(id: "1", title: "One", artistCredit: "A"))
    let t2 = JamResult.track(.init(id: "2", title: "Two", artistCredit: "A"))
    let t3 = JamResult.track(.init(id: "3", title: "Three", artistCredit: "A"))
    let playlist = JamResult.collection(.playlist(.init(id: "p", name: "List"), playedAt: nil, pinned: false))

    var state = JamSearchHeartState<String>()
    // Empty list or matching revision produces no work.
    #expect(state.pending(in: [], target: "recents", revision: 5, originalRevision: nil).isEmpty)
    #expect(state.pending(in: [t1], target: "q1", revision: 5, originalRevision: 5).isEmpty)

    // Page 0 at revision 6 checks page 0 catalog items only (skipping collections and duplicate IDs).
    let page0 = [playlist, t1, t2, .track(.init(id: "1", title: "One", artistCredit: "A"), "lyric")]
    let firstPending = state.pending(in: page0, target: "q1", revision: 6, originalRevision: 5)
    #expect(firstPending.map(\.id) == ["track:1", "track:2"])
    state.markChecked(firstPending.map(\.id), target: "q1", revision: 6)

    // Appending page 1 only checks newly appended items.
    let page1 = page0 + [t3]
    let secondPending = state.pending(in: page1, target: "q1", revision: 6, originalRevision: 5)
    #expect(secondPending.map(\.id) == ["track:3"])
    state.markChecked(secondPending.map(\.id), target: "q1", revision: 6)
    #expect(state.pending(in: page1, target: "q1", revision: 6, originalRevision: 5).isEmpty)

    // A new library revision or a different target resets checked IDs.
    #expect(state.pending(in: page1, target: "q1", revision: 7, originalRevision: 5).map(\.id) == ["track:1", "track:2", "track:3"])
    #expect(state.pending(in: [t1], target: "recents", revision: 6, originalRevision: nil).map(\.id) == ["track:1"])
  }

  @Test("keyboardBottomInset clears a docked keyboard and ignores hidden or floating keyboards")
  func keyboardBottomInset() {
    let phone = CGRect(x: 0, y: 0, width: 393, height: 852)
    let docked = CGRect(x: 0, y: 516, width: 393, height: 336)
    #expect(JamTabRow.keyboardBottomInset(content: 155, window: phone, keyboard: docked) == 352)

    let hidden = CGRect(x: 0, y: 852, width: 393, height: 336)
    #expect(JamTabRow.keyboardBottomInset(content: 155, window: phone, keyboard: hidden) == 155)

    let pad = CGRect(x: 0, y: 0, width: 1024, height: 1366)
    let floating = CGRect(x: 600, y: 700, width: 320, height: 260)
    #expect(JamTabRow.keyboardBottomInset(content: 100, window: pad, keyboard: floating) == 100)

    let shortcutBar = CGRect(x: 0, y: 1311, width: 1024, height: 55)
    #expect(JamTabRow.keyboardBottomInset(content: 100, window: pad, keyboard: shortcutBar) == 100)
  }

  @Test("JamSearchLibrary.load fetches playlists and mixes concurrently and preserves item order")
  func concurrentLibraryLoad() async throws {
    let configuration = JamAPI.configuration()
    configuration.protocolClasses = [ConcurrentLibraryProtocol.self]
    let session = URLSession(configuration: configuration)
    defer { session.invalidateAndCancel() }

    ConcurrentLibraryProtocol.reset()
    let invitation = try #require(JamInvitation(
      URL(string: "https://music.example.test/jam/abcdefghijklmnopqrstuvwx-012345_"),
      domains: ["music.example.test"]
    ))
    let api = JamAPI(invitation, token: "guest", session: session)
    let library = try await JamSearchLibrary.load(api, revision: 11)
    #expect(library.revision == 11)
    #expect(library.items.map(\.id) == ["liked", "playlist:p1", "mix:m1"])
    #expect(ConcurrentLibraryProtocol.maxInFlight.withLock { $0 } >= 2)
  }
}

private final class ConcurrentLibraryProtocol: URLProtocol, @unchecked Sendable {
  private struct Pending: @unchecked Sendable {
    let proto: ConcurrentLibraryProtocol
    let path: String
    let url: URL
  }

  private static let pending = Mutex<[Pending]>([])
  static let maxInFlight = Mutex(0)

  static func reset() {
    pending.withLock { $0.removeAll() }
    maxInFlight.withLock { $0 = 0 }
  }

  override class func canInit(with request: URLRequest) -> Bool { true }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
  override func stopLoading() {}

  override func startLoading() {
    guard let url = request.url else { return }
    let entry = Pending(proto: self, path: url.path, url: url)
    let ready: [Pending] = Self.pending.withLock { list in
      list.append(entry)
      Self.maxInFlight.withLock { $0 = max($0, list.count) }
      guard list.count >= 2 else { return [] }
      let all = list
      list.removeAll()
      return all
    }
    if !ready.isEmpty {
      for item in ready { Self.finish(item) }
    } else {
      // Fall back if a serial regression only ever sends one request at a time.
      DispatchQueue.global().asyncAfter(deadline: .now() + .milliseconds(300)) {
        let stale: [Pending] = Self.pending.withLock { list in
          guard !list.isEmpty else { return [] }
          let all = list
          list.removeAll()
          return all
        }
        for item in stale { Self.finish(item) }
      }
    }
  }

  private static func finish(_ item: Pending) {
    let json: String
    if item.path.hasSuffix("/library/playlists") {
      json = #"{"items":[{"id":"p1","name":"Road Trip","artworks":[],"trackCount":3,"durationMs":30000,"editable":true}],"nextCursor":null}"#
    } else {
      json = #"{"items":[{"id":"m1","name":"Mix 1 · Chill","description":"Late night synths","artworks":[],"trackCount":2,"durationMs":20000,"custom":false,"liked":true}],"nextCursor":null}"#
    }
    let response = HTTPURLResponse(url: item.url, statusCode: 200, httpVersion: nil, headerFields: nil)!
    item.proto.client?.urlProtocol(item.proto, didReceive: response, cacheStoragePolicy: .notAllowed)
    item.proto.client?.urlProtocol(item.proto, didLoad: Data(json.utf8))
    item.proto.client?.urlProtocolDidFinishLoading(item.proto)
  }
}
