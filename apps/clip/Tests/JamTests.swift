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
  @Test("rescanning an invitation after leaving opens a new remote, but a duplicate live activity keeps the current one")
  func rescan() {
    var invocation = JamInvocation()
    invocation.open(invite())
    let first = invocation.id
    invocation.open(invite("\(link)/"))
    #expect(invocation.id == first)

    invocation.endedID = first
    invocation.open(invite())
    let second = invocation.id
    #expect(second != first)
    invocation.open(invite())
    #expect(invocation.id == second)

    let other = invite("https://second.example.test/jam/\(code)")
    invocation.open(other)
    #expect(invocation.id != second)
    #expect(invocation.invitation == other)
  }

  @Test("only associated HTTPS origins and one exact URL-safe code")
  func urls() {
    let target = invite("https://Music.Example.Test:443/jam/\(code)?ref=ignored#name")
    #expect(target.url.absoluteString == link)
    #expect(target.invocationURL.absoluteString == link)
    #expect(!target.bridged)
    #expect(target.serverLabel == "music.example.test")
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

  @Test("bridged links accept public HTTPS servers and reject local or malformed hosts")
  func bridged() throws {
    let bridge = ["jam.squirmy.fm"]
    let parsed = try #require(JamInvitation(URL(string: "https://JAM.SQUIRMY.FM:443/s/Music.Example.Test:443/\(code)/?ref=1#x"), domains: bridge))
    #expect(parsed.bridged)
    #expect(parsed.origin.absoluteString == "https://music.example.test")
    #expect(parsed.url.absoluteString == link)
    #expect(parsed.invocationURL.absoluteString == "https://jam.squirmy.fm/s/music.example.test/\(code)")
    #expect(parsed.serverLabel == "music.example.test")
    #expect(parsed.token == code)

    let customPort = try #require(JamInvitation(URL(string: "https://jam.squirmy.fm/s/music.example.test%3A8443/\(code)"), domains: bridge))
    #expect(customPort.origin.absoluteString == "https://music.example.test:8443")
    #expect(customPort.url.absoluteString == "https://music.example.test:8443/jam/\(code)")
    #expect(customPort.invocationURL.absoluteString == "https://jam.squirmy.fm/s/music.example.test:8443/\(code)")
    #expect(customPort.serverLabel == "music.example.test:8443")

    for url in [
      "http://jam.squirmy.fm/s/music.example.test/\(code)",
      "https://jam.squirmy.fm:8443/s/music.example.test/\(code)",
      "https://other.squirmy.fm/s/music.example.test/\(code)",
      "https://jam.squirmy.fm/s/localhost/\(code)",
      "https://jam.squirmy.fm/s/127.0.0.1/\(code)",
      "https://jam.squirmy.fm/s/192.168.1.20/\(code)",
      "https://jam.squirmy.fm/s/0x7f.0.0.1/\(code)",
      "https://jam.squirmy.fm/s/127.0.0.0x1/\(code)",
      "https://jam.squirmy.fm/s/192.168.1.0x1/\(code)",
      "https://jam.squirmy.fm/s/169.254.169.0xfe/\(code)",
      "https://jam.squirmy.fm/s/0177.0.0.1/\(code)",
      "https://jam.squirmy.fm/s/0177.0.0.0x1/\(code)",
      "https://jam.squirmy.fm/s/127.0x1/\(code)",
      "https://jam.squirmy.fm/s/[::1]/\(code)",
      "https://jam.squirmy.fm/s/nas.local/\(code)",
      "https://jam.squirmy.fm/s/music.internal/\(code)",
      "https://jam.squirmy.fm/s/music.lan/\(code)",
      "https://jam.squirmy.fm/s/music.home.arpa/\(code)",
      "https://jam.squirmy.fm/s/singlelabel/\(code)",
      "https://jam.squirmy.fm/s/music.example.test:0/\(code)",
      "https://jam.squirmy.fm/s/music.example.test:0443/\(code)",
      "https://jam.squirmy.fm/s/music.example.test:70000/\(code)",
      "https://jam.squirmy.fm/s/user@music.example.test/\(code)",
      "https://jam.squirmy.fm/s/music.example.test/\(code)/extra",
      "https://jam.squirmy.fm/s/music.example.test/\(code)//",
      "https://jam.squirmy.fm/s/music.example.test/\(code.dropLast())",
      "https://jam.squirmy.fm/s//\(code)",
    ] {
      #expect(JamInvitation(URL(string: url), domains: bridge) == nil, "\(url)")
    }

    let punycode = try #require(JamInvitation(URL(string: "https://jam.squirmy.fm/s/music.xn--p1ai/\(code)"), domains: bridge))
    #expect(punycode.origin.absoluteString == "https://music.xn--p1ai")
    #expect(punycode.serverLabel == "music.xn--p1ai")
  }

  @Test("associated domains use the ASCII spelling for direct and bridged invitations", arguments: [
    "music.xn--p1ai", "music.рф",
  ])
  func internationalLaunchHost(_ host: String) {
    let domains = ["music.xn--p1ai"]
    let direct = JamInvitation(URL(string: "https://\(host)/jam/\(code)"), domains: domains)
    #expect(direct?.url.absoluteString == "https://music.xn--p1ai/jam/\(code)")
    #expect(direct?.serverLabel == "music.xn--p1ai")

    let bridged = JamInvitation(URL(string: "https://\(host)/s/music.example.test/\(code)"), domains: domains)
    #expect(bridged?.invocationURL.absoluteString == "https://music.xn--p1ai/s/music.example.test/\(code)")
    #expect(bridged?.url.absoluteString == link)
    #expect(JamInvitation(URL(string: "https://other.\(host)/jam/\(code)"), domains: domains) == nil)
  }

  @Test("isPublicHostname rejects hex and octal IPv4 literals while allowing standard and punycode TLDs")
  func publicHostnameValidation() {
    for valid in [
      "music.example.com",
      "A.CO",
      "sub-1.music.example.org",
      "example.xn--p1ai",
      "MUSIC.XN--P1AI",
      "music.xn--fiqs8s",
    ] {
      #expect(JamInvitation.isPublicHostname(valid), "\(valid)")
    }

    for invalid in [
      "",
      "localhost",
      "127.0.0.1",
      "127.0.0.0x1",
      "192.168.1.0x1",
      "169.254.169.0xfe",
      "0x7f.0.0.1",
      "0x7f.0.0.0x1",
      "0177.0.0.1",
      "0177.0.0.0x1",
      "127.0.0.01",
      "127.0x1",
      "0x7f000001",
      "example.a",
      "example.1a",
      "example.a1",
      "example.xn--",
      "example.xn--a-b",
      "example.com.",
      "music.local",
      "music.internal",
      "music.home.arpa",
    ] {
      #expect(!JamInvitation.isPublicHostname(invalid), "\(invalid)")
    }
  }

  @Test("revocation survives a rescan, bridged resume keeps its launch link, and trusted hosts are remembered")
  func memory() throws {
    let suite = UUID().uuidString
    let defaults = UserDefaults(suiteName: suite)!
    defer { defaults.removePersistentDomain(forName: suite) }
    let memory = JamMemory(defaults)
    let first = invite()
    let bridged = try #require(JamInvitation(URL(string: "https://jam.squirmy.fm/s/second.example.test/\(code)"), domains: ["jam.squirmy.fm"]))
    memory.remember(first, token: "one")
    memory.remember(bridged, token: "two")
    #expect(memory.token(for: first) == "one")
    #expect(memory.token(for: bridged) == "two")
    #expect(memory.lastURL == bridged.invocationURL)
    #expect(JamInvitation(memory.lastURL, domains: ["jam.squirmy.fm"]) == bridged)
    #expect(!memory.isTrusted(bridged.origin))
    memory.trust(bridged.origin)
    #expect(memory.isTrusted(bridged.origin))
    memory.finish(bridged, removed: true)
    #expect(memory.token(for: bridged) == "two")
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
    #expect(configuration.timeoutIntervalForRequest == JamAPI.longPollTimeout)
    #expect(configuration.timeoutIntervalForRequest > 15)

    let covers = JamAPI.artworkConfiguration()
    #expect(!covers.httpShouldSetCookies)
    #expect(covers.httpCookieStorage == nil)
    #expect(covers.urlCredentialStorage == nil)
    #expect(covers.timeoutIntervalForRequest == JamAPI.requestTimeout)
    #expect(covers.urlCache !== URLCache.shared)
    #expect(covers.urlCache?.diskCapacity == 0)
    #expect(covers.urlCache?.memoryCapacity == 4 * 1024 * 1024)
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
    guard case .playTracks(let seeds, let start, let shuffle, _, let context, let source, let output) = command else {
      Issue.record("Expected a playTracks command")
      return
    }
    #expect(seeds.map(\.trackId) == ["repeat", "request", "repeat"])
    #expect(seeds[0].albumId == "album")
    #expect(seeds[1].state == .preparing)
    #expect(start == 2)
    #expect(shuffle == nil)
    #expect(context == selected.context)
    #expect(source == .song)
    #expect(!output)
    if case .continueFrom(_, let index, _, _) = selected.play(4, continuing: true) {
      #expect(index == 2)
    } else { Issue.record("Expected continueFrom") }
    let data = try JSONEncoder().encode(command)
    let encoded = String(decoding: data, as: UTF8.self)
    #expect(!encoded.contains("playHere"))
    #expect(!encoded.contains("\"shuffle\""))
  }

  @Test("row taps preserve active shuffle while explicit collection Play and Shuffle override it")
  func shufflePreservation() throws {
    let tracks = (0..<4).map { TrackSummary(id: "t\($0)", title: "Song \($0)", artistCredit: "Artist", durationMs: 10_000) }
    let contexts: [PlaybackContext] = [
      PlaybackContext(type: .album, id: "a", title: "Album"),
      PlaybackContext(type: .playlist, id: "p", title: "Playlist"),
      PlaybackContext(type: .mix, id: "m", title: "Mix"),
      .liked,
      PlaybackContext(type: .artist, id: "ar", title: "Artist"),
      .jamSongs,
      .search("song"),
    ]
    for context in contexts {
      let selection = JamSelection(tracks: tracks, context: context, windowed: context == .jamSongs)
      let rowCommand = try #require(selection.playRow(1))
      guard case .playTracks(_, let start, let shuffle, _, _, _, _) = rowCommand else {
        Issue.record("Expected playTracks for \(context.type)")
        return
      }
      #expect(shuffle == nil)
      #expect(start == (context.type == .search ? 0 : 1))
      let json = String(decoding: try JSONEncoder().encode(rowCommand), as: UTF8.self)
      #expect(!json.contains("\"shuffle\""))

      // Reducing over a shuffled session preserves shuffle and plays the tapped song first.
      let shuffled = reduceSession(Session(state: SessionState(shuffle: true)),
                                   SessionInput(rowCommand, now: 0, commandId: "row"))
      #expect(shuffled.shuffle)
      #expect(shuffled.current?.trackId == "t1")

      // Reducing over an unshuffled session keeps shuffle off.
      let ordered = reduceSession(Session(state: SessionState(shuffle: false)),
                                  SessionInput(rowCommand, now: 0, commandId: "row"))
      #expect(!ordered.shuffle)
      #expect(ordered.current?.trackId == "t1")
    }

    // Explicit Play / Shuffle header actions send an explicit boolean override.
    let album = JamSelection(tracks: tracks, context: PlaybackContext(type: .album, id: "a", title: "Album"))
    guard case .playTracks(_, let playStart, let playShuffle, _, _, let playSource, _) = album.play(shuffle: false) else {
      Issue.record("Expected playTracks for explicit Play")
      return
    }
    #expect(playStart == nil && playShuffle == false && playSource == .collection)
    let turnedOff = reduceSession(Session(state: SessionState(shuffle: true)),
                                  SessionInput(album.play(shuffle: false)!, now: 0, commandId: "play"))
    #expect(!turnedOff.shuffle)

    guard case .playTracks(_, let shufStart, let shufFlag, _, _, let shufSource, _) = album.play(shuffle: true) else {
      Issue.record("Expected playTracks for explicit Shuffle")
      return
    }
    #expect(shufStart == nil && shufFlag == true && shufSource == .collection)
    let turnedOn = reduceSession(Session(state: SessionState(shuffle: false)),
                                 SessionInput(album.play(shuffle: true)!, now: 0, commandId: "shuf"))
    #expect(turnedOn.shuffle)

    // Continuing without a valid playback context falls back to playTracks without turning shuffle off.
    let unscoped = JamSelection(tracks: tracks, context: PlaybackContext(type: .other, title: "Up Next"))
    guard case .playTracks(_, let fallbackStart, let fallbackShuffle, _, let fallbackContext, _, _) = unscoped.playRow(2, continuing: true) else {
      Issue.record("Expected playTracks fallback when context is unscoped")
      return
    }
    #expect(fallbackStart == 2 && fallbackShuffle == nil && fallbackContext == nil)
  }

  @Test("playlists, mixes and liked songs match their own context so Continue from Here clears")
  func sharedContextElsewhere() throws {
    let tracks = [TrackSummary(id: "t0", title: "One", artistCredit: "Artist", durationMs: 10_000),
                  TrackSummary(id: "t1", title: "Two", artistCredit: "Artist", durationMs: 10_000)]
    let playlist = JamSelection(tracks: tracks, context: PlaybackContext(type: .playlist, id: "p1", title: "Party"))
    let otherPlaylist = PlaybackContext(type: .playlist, id: "p2", title: "Chill")
    #expect(!playlist.isOtherList(than: playlist.context))
    #expect(playlist.isOtherList(than: otherPlaylist))
    #expect(playlist.isOtherList(than: .liked))
    #expect(playlist.isOtherList(than: nil))

    let mix = JamSelection(tracks: tracks, context: PlaybackContext(type: .mix, id: "m1", title: "Mix 1"))
    let otherMix = PlaybackContext(type: .mix, id: "m2", title: "Mix 2")
    #expect(!mix.isOtherList(than: mix.context))
    #expect(mix.isOtherList(than: otherMix))
    #expect(mix.isOtherList(than: nil))

    let liked = JamSelection(tracks: tracks, context: .liked)
    #expect(!liked.isOtherList(than: .liked))
    #expect(liked.isOtherList(than: playlist.context))
    #expect(liked.isOtherList(than: nil))

    // End-to-end: predicting a row tap on a shared-library playlist preserves shuffle and context.
    let snapshot = JamSnapshot(version: 1, queueVersion: 1, allowLibraryEdits: false, serverTime: 0,
                               hostName: "Host", members: [], deviceName: "Room", volume: 0.5,
                               state: SessionState(shuffle: true), queue: SessionQueue())
    let command = try #require(playlist.playRow(1))
    let predicted = JamPrediction(snapshot, pending: [
      JamPending(command: JamCommand(commandId: "tap", command: .session(command)), now: 0),
    ], participant: "guest").live
    #expect(predicted.state.shuffle)
    #expect(predicted.state.current?.trackId == "t1")
    #expect(predicted.state.context == playlist.context)
    #expect(!playlist.isOtherList(than: predicted.state.context))
  }

  @Test("windowed row playback skips unavailable runs when sizing its playable lookahead")
  func windowedUnavailableLookahead() throws {
    var tracks = (0..<700).map { TrackSummary(id: "\($0)", title: "Song \($0)", artistCredit: "Artist") }
    for i in 231..<331 { tracks[i].availability = .none }
    let selection = JamSelection(tracks: tracks, context: .jamSongs, windowed: true)
    let command = try #require(selection.playRow(230))
    guard case .playTracks(let seeds, let start, let shuffle, _, let context, _, _) = command else {
      Issue.record("Expected playTracks")
      return
    }
    let index = try #require(start)
    #expect(shuffle == nil)
    #expect(context == .jamSongs)
    #expect(index == 230 && seeds[index].trackId == "230")
    #expect(seeds.count - index == JamSelection.songWindow)
    #expect(seeds.last?.trackId == "629")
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
    #expect(rows == ["matched words", "Composer · Artist"])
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
