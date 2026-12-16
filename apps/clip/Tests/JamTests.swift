import Foundation
import SquirmyKit
import Testing
@testable import SquirmyRemote

private let code = "abcdefghijklmnopqrstuvwx-012345_"
private let link = "https://music.example.test/jam/\(code)"

func invite(_ text: String = link) -> JamInvitation {
  JamInvitation(URL(string: text), domains: ["music.example.test", "second.example.test"])!
}

@Suite("Listen Together invocation")
struct InvocationTests {
  @Test("only associated HTTPS origins and one exact URL-safe code")
  func urls() {
    let target = invite("https://Music.Example.Test:443/jam/\(code)?ref=ignored#name")
    #expect(target.url.absoluteString == link)
    #expect(target.token == code)
    #expect(target.origin.absoluteString == "https://music.example.test")
    #expect(invite("\(link)/") == target)
    for url in [
      "http://music.example.test/jam/\(code)", "https://music.example.test:8443/jam/\(code)",
      "https://user@music.example.test/jam/\(code)", "https://music.example.test.other/jam/\(code)",
      "https://music.example.test/jam/\(code)/extra", "https://music.example.test/jam/\(code.dropLast())!",
      "https://music.example.test/jam/%2F\(code.dropLast(3))", "https://music.example.test/share/\(code)",
      "https://music.example.test/jam/\(code.dropLast())", "\(link)//",
    ] {
      #expect(JamInvitation(URL(string: url), domains: ["music.example.test"]) == nil)
    }
    #expect(JamInvitation(URL(string: link), domains: []) == nil)
  }

  @Test("revocation survives a rescan, but a closed Clip never resumes another room by accident")
  func memory() {
    let suite = UUID().uuidString
    let defaults = UserDefaults(suiteName: suite)!
    defer { defaults.removePersistentDomain(forName: suite) }
    let memory = JamMemory(defaults)
    let first = invite()
    let second = invite("https://second.example.test/jam/\(code)")
    memory.remember(first, token: "one")
    memory.remember(second, token: "two")
    #expect(memory.token(for: first) == "one")
    #expect(memory.lastURL == second.url)
    memory.finish(second, removed: true)
    #expect(memory.token(for: second) == "two")
    #expect(memory.lastURL == nil)
    memory.finish(first, removed: false)
    #expect(memory.token(for: first) == nil)
  }

  @Test("the remote does not use the account’s cookies, HTTP credentials or caches")
  func isolated() {
    let configuration = JamAPI.configuration()
    #expect(!configuration.httpShouldSetCookies)
    #expect(configuration.httpCookieStorage == nil)
    #expect(configuration.urlCredentialStorage == nil)
    #expect(configuration.urlCache == nil)
    #expect(configuration.timeoutIntervalForRequest > 15)
  }
}

@Suite("Listen Together playback and catalog")
struct CatalogTests {
  @Test("a query, scope or filter change gives the result view fresh paging and debounce state")
  func searchIdentity() {
    let query = JamQuery(text: "foo", scope: .all, filter: JamFilter())
    let changed = JamQuery(text: "foob", scope: .all, filter: JamFilter())
    let narrowed = JamQuery(text: "foo", scope: .artist, filter: JamFilter())
    let filtered = JamQuery(text: "foo", scope: .all, filter: JamFilter(quality: "lossless"))
    #expect(Set([query, changed, narrowed, filtered]).count == 4)
  }

  @Test("the current summary follows a catalog merge or album change under the same entry id")
  func merged() {
    var entry = QueueEntry(id: "row", trackId: "song", albumId: "album", durationMs: 10_000)
    let original = JamTrackKey(entry)
    entry.trackId = "merged"
    let merged = JamTrackKey(entry)
    entry.albumId = "reissue"
    #expect(merged != original)
    #expect(merged != JamTrackKey(entry))
  }

  @Test("queued autoplay suggestions stay hidden and uncounted when autoplay is off")
  func suggestions() {
    let row = QueueEntry(id: "row", trackId: "song", durationMs: 10_000)
    func snapshot(autoplay: Bool) -> JamSnapshot {
      JamSnapshot(version: 1, queueVersion: 1, serverTime: 0, hostName: "Host", members: [],
                  deviceName: "Room", volume: 1, state: SessionState(autoplay: autoplay),
                  queue: SessionQueue(autoplayQueue: [row]))
    }
    #expect(snapshot(autoplay: false).visibleCount == 0)
    #expect(!snapshot(autoplay: false).visibleLists.contains(.autoplayQueue))
    #expect(snapshot(autoplay: true).visibleCount == 1)
    #expect(!snapshot(autoplay: false).canPlayQueue)
    #expect(snapshot(autoplay: true).canPlayQueue)
    var waiting = snapshot(autoplay: false)
    var failed = row
    failed.state = .failed
    waiting.queue?.manual = [failed]
    #expect(!waiting.canPlayQueue)
    waiting.queue?.queue = [row]
    #expect(waiting.canPlayQueue)
  }

  @Test("on-demand plays when allowed, unavailable and blocked rows stay out, duplicate ids keep their place")
  func selection() throws {
    let song = TrackSummary(id: "repeat", title: "Opening", artistCredit: "Artist", durationMs: 200_000,
                            album: AlbumRef(id: "album", title: "Release"))
    let selected = JamSelection(tracks: [
      song, TrackSummary(id: "unavailable", title: "", artistCredit: "", availability: .none),
      TrackSummary(id: "suppressed", title: "", artistCredit: "", blocked: true),
      TrackSummary(id: "request", title: "", artistCredit: "", availability: .onDemand),
      song,
    ], context: PlaybackContext(type: .album, id: "album", title: "Release"))
    #expect(selected.play(1) == nil)
    #expect(selected.play(2) == nil)
    #expect(selected.play(5) == nil)
    let command = try #require(selected.play(4))
    guard case .playTracks(let seeds, let start, _, _, let context, let source, let output) = command else {
      Issue.record("Expected a playTracks command")
      return
    }
    #expect(seeds.map(\.trackId) == ["repeat", "request", "repeat"])
    #expect(seeds[0].albumId == "album")
    #expect(seeds[1].state == .preparing)
    #expect(start == 2)
    #expect(context == selected.context)
    #expect(source == .song)
    #expect(!output)
    if case .continueFrom(_, let index, _, _) = selected.play(4, continuing: true) {
      #expect(index == 2)
    } else { Issue.record("Expected continueFrom") }
    let data = try JSONEncoder().encode(command)
    #expect(!String(decoding: data, as: UTF8.self).contains("playHere"))
  }

  @Test("catalog rankings merge with the collection and retain credits and lyric excerpts")
  func results() throws {
    let json = #"""
      {
        "library": {
          "artists": [{"id":"a","name":"Artist"}], "albums": [],
          "tracks": [{"id":"t","title":"One","artists":[],"availability":"server"}],
          "ranked": [{"id":"t","type":"track","score":0.2},{"id":"a","type":"artist","score":0.6}],
          "lyrics": [{"track":{"id":"l","title":"Lyric","artists":[]},"snippet":"matched words"}],
          "credits": [{"track":{"id":"c","title":"Credit","artists":[]},
                       "matched":[{"artist":{"id":"a","name":"Artist"},"role":"composer"}]}]
        },
        "catalog": {
          "artists": [], "albums": [],
          "tracks": [{"id":"t","title":"One","artists":[],"availability":"none"}],
          "ranked": [{"id":"t","type":"track","score":0.8}]
        },
        "catalogStatus": "pending"
      }
      """#
    let results = try JSONDecoder().decode(JamResults.self, from: Data(json.utf8))
    #expect(results.status == .pending)
    #expect(results.items.map(\.id) == ["track:t", "artist:a", "track:l", "track:c"])
    let rows = results.items.compactMap { item -> String? in
      if case .track(_, let detail) = item { return detail }
      return nil
    }
    #expect(rows == ["matched words", "Artist · Composer"])
    #expect(!results.hasMore)
  }

  @Test("a guest can start a song beyond the first command-sized page of a host playlist")
  func longPlaylist() throws {
    let count = commandTrackLimit + 40
    var songs = (0..<count).map { TrackSummary(id: String($0), title: "Song", artistCredit: "Artist") }
    songs[7].availability = .none
    let context = PlaybackContext(type: .playlist, id: "list", title: "Every Song")
    let list = JamSelection(tracks: songs, context: context)
    let command = try #require(list.play(count - 2))
    guard case .playTracks(let tracks, let index, _, _, let source, _, _) = command else {
      Issue.record("Expected playTracks")
      return
    }
    #expect(source == context && tracks.count == commandTrackLimit)
    let selected = try #require(index)
    #expect(tracks[selected].trackId == String(count - 2))
    #expect(tracks.last?.trackId == String(count - 1))
  }

  @Test("mixed results preserve ranked ties and weight unavailable songs like iOS")
  func rankedTies() throws {
    let json = #"""
      {
        "library": {
          "artists": [{"id":"a","name":"Artist"}], "albums": [],
          "tracks": [{"id":"t","title":"Ready","artists":[],"availability":"server"},
                     {"id":"u","title":"Unavailable","artists":[],"availability":"none"}],
          "ranked": [{"id":"u","type":"track","score":0.9},{"id":"a","type":"artist","score":0.7},
                     {"id":"t","type":"track","score":0.7}]
        },
        "catalogStatus": "ready"
      }
      """#
    let results = try JSONDecoder().decode(JamResults.self, from: Data(json.utf8))
    #expect(results.items.map(\.id) == ["artist:a", "track:t", "track:u"])
  }

  @MainActor
  @Test("versioned snapshots retain the right queue, reject old replies and follow the host clock")
  func snapshots() throws {
    let row = QueueEntry(id: "row", trackId: "song", durationMs: 10_000)
    let state = SessionState(current: row, playing: true, positionMs: 1_000, anchorAt: 5_000, rate: 1.5)
    func snapshot(_ version: Int, _ queueVersion: Int, queue: SessionQueue? = nil) -> JamSnapshot {
      JamSnapshot(version: version, queueVersion: queueVersion, serverTime: 5_000, hostName: "Host", members: [],
                  deviceName: "Living Room", volume: 0.5, state: state, queue: queue)
    }
    let received = Date(timeIntervalSince1970: 1_234)
    let client = JamClient(invite())
    try client.accept(snapshot(4, 1, queue: SessionQueue(manual: [row])), received: received)
    #expect(!client.canEditLibrary)
    try client.accept(snapshot(5, 1), received: received)
    try client.accept(snapshot(3, 0, queue: SessionQueue()), received: received)
    #expect(client.live?.queue?.manual == [row])
    #expect(client.live?.version == 5)
    #expect(client.position(at: received.addingTimeInterval(2)) == 4_000)
    #expect(client.position(at: received.addingTimeInterval(20)) == 10_000)
    #expect(throws: URLError.self) { try client.accept(snapshot(6, 2), received: received) }
  }

  @Test("an edited host Library refreshes the visible pages without reusing a stale cursor or duplicating songs")
  func refresh() async throws {
    func song(_ id: String) -> TrackSummary { TrackSummary(id: id, title: id, artistCredit: "June") }
    var pages = JamLibraryPages<TrackSummary>()
    pages = try await pages.loaded(revision: 1, pageCount: 1) { _ in Page(items: [song("one")], nextCursor: "a") }
    pages = try await pages.loaded(revision: 1, pageCount: 2) { cursor in
      #expect(cursor == "a")
      return Page(items: [song("one"), song("two")])
    }
    #expect(pages.rows.map(\.id) == ["one", "two"] && pages.cursor == nil)
    pages = try await pages.loaded(revision: 2, pageCount: 2) { cursor in
      if cursor == nil { return Page(items: [song("new")], nextCursor: "b") }
      #expect(cursor == "b")
      return Page(items: [song("one")])
    }
    #expect(pages.rows.map(\.id) == ["new", "one"])
  }
}
