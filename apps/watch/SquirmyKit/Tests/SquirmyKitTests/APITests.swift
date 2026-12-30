import Foundation
import Testing
@testable import SquirmyKit

@Suite("socket packets")
struct SocketPacketTests {
  @Test func readsAHandshakeAndPings() {
    let body = Data("0{\"sid\":\"abc\",\"upgrades\":[],\"pingInterval\":5000,\"pingTimeout\":10000,\"maxPayload\":1000000}".utf8)
    #expect(EnginePacket.decodePayload(body) == [.open(EngineHandshake(sid: "abc", pingInterval: 5000, pingTimeout: 10000, maxPayload: 1_000_000))])
    var batch = Data("2".utf8)
    batch.append(0x1E)
    batch.append(Data("6".utf8))
    #expect(EnginePacket.decodePayload(batch) == [.ping, .noop])
  }

  @Test func readsEventsAcksAndErrors() {
    let event = Data("42[\"session:state\",{\"version\":3}]".utf8)
    guard case .message(.event(let name, let json, let ackId)) = EnginePacket.decode(event) else { Issue.record("not an event"); return }
    #expect(name == "session:state")
    #expect(ackId == nil)
    #expect((try? SocketArguments(json: json, offset: 1).decode(JSONValue.self))?["version"]?.number == 3)

    guard case .message(.ack(let id, let ackJson)) = EnginePacket.decode(Data("4317[{\"ok\":true,\"version\":9}]".utf8)) else { Issue.record("not an ack"); return }
    #expect(id == 17)
    #expect((try? SocketArguments(json: ackJson).decode(CommandAck.self)) == .ok(version: 9))

    #expect(EnginePacket.decode(Data("44{\"message\":\"unauthorized\"}".utf8)) == .message(.connectError(message: "unauthorized")))
    #expect(EnginePacket.decode(Data("40{\"sid\":\"x\"}".utf8)) == .message(.connect))
    #expect(EnginePacket.decode(Data("41".utf8)) == .message(.disconnect))
    #expect(EnginePacket.decode(Data("b4AAAA".utf8)) == .unsupported)
  }

  @Test func readsEscapedEventNames() {
    #expect(SocketPacket.eventName(Data("[\"a\\\"b\",1]".utf8)) == "a\"b")
    #expect(SocketPacket.eventName(Data(" [ \"devices\" ,[]]".utf8)) == "devices")
    #expect(SocketPacket.eventName(Data("{}".utf8)) == nil)
  }

  @Test func writesEventsAndBatches() throws {
    let packet = try SocketPacket.encodeEvent("session:hello", ["canPlay": true], ackId: 4)
    #expect(String(data: packet, encoding: .utf8) == "424[\"session:hello\",{\"canPlay\":true}]")
    let connect = try SocketPacket.encodeConnect(token: "t")
    #expect(String(data: connect, encoding: .utf8) == "40{\"token\":\"t\"}")
    let payload = EnginePacket.encodePayload([Data("3".utf8), packet])
    #expect(payload.split(separator: 0x1E).count == 2)
  }
}

@Suite("endpoints")
struct EndpointTests {
  let api = APIClient(baseURL: URL(string: "https://music.test/root/")!, token: { nil })

  @Test func buildsURLs() {
    #expect(api.url(.album("a b")).absoluteString == "https://music.test/root/api/v1/albums/a%20b")
    #expect(api.url(.search("rock + roll", limit: 5)).absoluteString == "https://music.test/root/api/v1/search?limit=5&q=rock%20%2B%20roll")
    // A See All's next page of one kind, and a library-only search.
    #expect(api.url(.search("pale", limit: 30, scope: "server", type: "track", offset: 30)).absoluteString == "https://music.test/root/api/v1/search?limit=30&offset=30&q=pale&scope=server&type=track")
    #expect(api.url(.search("pale", limit: 20, scope: "library", catalog: false)).absoluteString == "https://music.test/root/api/v1/search?catalog=false&limit=20&q=pale&scope=library")
    let playback = api.url(.playback("t1", PlaybackQuery(albumId: "a1", quality: .high)))
    #expect(playback.absoluteString == "https://music.test/root/api/v1/tracks/t1/playback?albumId=a1&codecs=flac,alac,aac,mp3,wav,aiff&engine=native&quality=high")
    let download = api.url(.playback("t1", .download(albumId: nil, quality: .high)))
    #expect(download.absoluteString == "https://music.test/root/api/v1/tracks/t1/playback?codecs=flac,alac,aac,mp3,wav,aiff&containers=fmp4&download=true&engine=native&intent=download&quality=high")
  }

  @Test func likedSongsPlaybackUsesTheDownloadedPageWithinTheServerLimit() {
    let downloaded = Endpoint<Page<TrackSummary>>.likedTracks(limit: 200)
    #expect(Endpoint<Page<TrackSummary>>.likedTracks().cacheKey == downloaded.cacheKey)
    #expect(api.url(.likedTracks(limit: 500)) == api.url(downloaded))
    #expect(api.url(.likedTracks(limit: 500, cursor: "opaque")).absoluteString == "https://music.test/root/api/v1/me/likes/track?cursor=opaque&limit=200")
  }

  @Test func namesCacheEntriesWithoutTheToken() {
    #expect(Endpoint<Page<TrackSummary>>.likedTracks(limit: 50).cacheKey == "/me/likes/track?limit=50")
    #expect(Endpoint<Ok>.like(.track, "x").isCacheable == false)
    #expect(Endpoint<Ok>.blockTrack("a b").method == "PUT")
    #expect(Endpoint<Ok>.blockTrack("a b").path == "/me/blocked-tracks/a%20b")
    #expect(Endpoint<Ok>.unblockTrack("x").method == "DELETE")
  }

  @Test(arguments: LibrarySort.allCases)
  func albumListUsesPersonalLibraryAcrossSortsAndPages(_ sort: LibrarySort) {
    #expect(Endpoint<Page<AlbumSummary>>.albumListPage(cursor: nil).cacheKey == "/library/albums?limit=100&sort=title")
    let page = Endpoint<Page<AlbumSummary>>.albumListPage(sort: sort, cursor: "next")
    #expect(page.cacheKey == "/library/albums?cursor=next&limit=100&sort=\(sort.rawValue)")
  }

  @Test func intentSearchIncludesPlaylistsWithoutRequestingTheOnlineCatalog() {
    let endpoint = Endpoint<SearchResponse>.intentSearch("Road Trips")
    #expect(api.url(endpoint).absoluteString == "https://music.test/root/api/v1/search?catalog=false&limit=4&q=Road%20Trips&scope=server")
  }

  @Test func buildsArtworkAndStreamURLs() {
    let artwork = Artwork(id: "art1")
    #expect(api.artworkURL(artwork, pixels: 161)?.absoluteString == "https://music.test/root/api/v1/art/art1/300.jpg")
    #expect(api.artworkURL(artwork, pixels: 5000)?.absoluteString == "https://music.test/root/api/v1/art/art1/1200.jpg")
    #expect(resolveStreamURL(base: URL(string: "https://music.test/root/")!, "/stream/x?sig=1")?.absoluteString == "https://music.test/root/stream/x?sig=1")
    #expect(resolveStreamURL(base: URL(string: "https://music.test")!, "file:///a.flac")?.absoluteString == "file:///a.flac")
  }

  @Test func readsServerErrors() {
    let body = Data("{\"error\":{\"code\":\"two_factor_required\",\"message\":\"Enter\",\"details\":{\"challenge\":\"c1\",\"expiresAt\":\"x\"}}}".utf8)
    let error = APIClient.error(status: 401, data: body)
    #expect(error.twoFactorChallenge == "c1")
    #expect(!error.isUnauthorized)
    #expect(APIClient.error(status: 502, data: Data()).code == "http_502")
    #expect(APIError(status: 404, code: "not_found", message: "").isRefusal)
    #expect(!APIError(status: 429, code: "too_many_requests", message: "").isRefusal)
  }
}

@Suite("QR matrix")
struct QRMatrixTests {
  @Test func readsTheServersPairingSVG() throws {
    let svg = ##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 50 50"><rect fill="#fff" width="50" height="50"/><path fill="black" d="M10,10h10v10h-10zM30,20h10v10h-10z"/></svg>"##
    let url = "data:image/svg+xml;base64," + Data(svg.utf8).base64EncodedString()
    let matrix = try #require(QRMatrix(svgDataURL: url))
    #expect(matrix.size == 5)
    #expect(matrix.isDark(row: 1, column: 1))
    #expect(matrix.isDark(row: 2, column: 3))
    #expect(!matrix.isDark(row: 0, column: 0))
    #expect(matrix.modules.filter { $0 }.count == 2)
    #expect(QRMatrix(svgDataURL: "data:image/svg+xml;base64,AAAA") == nil)
  }

  @Test func findsTheLyricLineSungAtAPosition() throws {
    let json = #"{"trackId":"t1","instrumental":false,"source":"lrclib","lines":[{"startMs":1000,"text":"one"},{"startMs":2500,"text":""},{"startMs":4000,"text":"two"}]}"#
    let lyrics = try JSONDecoder().decode(Lyrics.self, from: Data(json.utf8))
    #expect(lyrics.isSynced)
    #expect(lyrics.lineIndex(at: 0) == nil)
    #expect(lyrics.lineIndex(at: 1000) == 0)
    #expect(lyrics.lineIndex(at: 3999) == 1)
    #expect(lyrics.lineIndex(at: 60_000) == 2)
  }

  @Test func namesTheNewestOfAnArtistsOwnReleasesTheLatest() throws {
    func album(_ id: String, _ year: Int) -> String { #"{"id":"\#(id)","title":"\#(id)","year":\#(year),"type":"album","availability":"full","trackCount":1,"ownedTrackCount":1}"# }
    func section(_ key: String, _ albums: [String]) -> String { #"{"key":"\#(key)","title":"\#(key)","total":\#(albums.count),"items":[\#(albums.joined(separator: ","))]}"# }
    // A single and an album of the same year: the first the server lists. Appears on never counts.
    let json = #"{"id":"a","name":"A","genres":[],"topTracks":[],"similar":[],"releaseCount":3,"ownedReleaseCount":3,"inLibrary":true,"blocked":false,"liked":false,"sections":["#
      + [section("single", [album("s26", 2026)]), section("album", [album("a26", 2026), album("a20", 2020)]), section("appears_on", [album("x27", 2027)])].joined(separator: ",") + "]}"
    let artist = try JSONDecoder().decode(ArtistDetail.self, from: Data(json.utf8))
    #expect(artist.latestRelease?.id == "s26")

    // Without years the tie is the same: the first listed, not the last.
    func undated(_ id: String) -> String { #"{"id":"\#(id)","title":"\#(id)","type":"album","availability":"full","trackCount":1,"ownedTrackCount":1}"# }
    let undatedJSON = #"{"id":"a","name":"A","genres":[],"topTracks":[],"similar":[],"releaseCount":3,"ownedReleaseCount":3,"inLibrary":true,"blocked":false,"liked":false,"sections":["#
      + section("album", [undated("first"), undated("second"), undated("third")]) + "]}"
    #expect(try JSONDecoder().decode(ArtistDetail.self, from: Data(undatedJSON.utf8)).latestRelease?.id == "first")
  }

  @Test func readsTheHeartsOfAlbumsAndArtistsFromChanges() throws {
    let json = #"{"changes":[{"kind":"patch","entity":"album","id":"al1","fields":{"liked":false,"library":null}},{"kind":"patch","entity":"artist","id":"ar1","fields":{"inLibrary":true}},{"kind":"patch","entity":"artist","id":"ar2","fields":{"liked":true}},{"kind":"patch","entity":"track","id":"t1","fields":{"liked":true}}]}"#
    let changes = try JSONDecoder().decode(EntityChanges.self, from: Data(json.utf8))
    // An artist whose membership alone changed keeps its heart; songs keep theirs in the track store.
    #expect(changes.collectionLikes == ["album:al1": false, "artist:ar2": true])
  }
}

@Suite("search results")
struct SearchResultsTests {
  @Test func readsTheRankedListAndSkipsWhatItCannotRead() throws {
    let json = #"{"library":{"artists":[],"albums":[],"tracks":[],"playlists":[],"top":{"type":"album","id":"a1"},"ranked":[{"type":"album","id":"a1","score":0.9},{"type":"track"},{"type":"artist","id":"r1","score":0.4}]},"catalogStatus":"pending"}"#
    let response = try JSONDecoder().decode(SearchResponse.self, from: Data(json.utf8))
    #expect(response.library.top == SearchTopResult(type: "album", id: "a1"))
    #expect(response.library.ranked.map(\.id) == ["a1", "r1"])
    #expect(response.catalogStatus == .pending)
  }

  @Test func readsTheCatalogsAnswerWhichListsNoPlaylists() throws {
    let library = #"{"artists":[],"albums":[],"tracks":[],"playlists":[],"provider":null,"top":null,"ranked":[]}"#
    let catalog = #"{"artists":[{"id":"c1","name":"Far Away"}],"albums":[],"tracks":[],"provider":"local-index","top":null,"ranked":[{"type":"artist","id":"c1","score":0.7}]}"#
    let json = #"{"library":"# + library + #","catalog":"# + catalog + #","catalogStatus":"ready"}"#
    let response = try JSONDecoder().decode(SearchResponse.self, from: Data(json.utf8))
    #expect(response.catalog?.artists.map(\.id) == ["c1"])
    #expect(response.catalog?.playlists.isEmpty == true)
  }
}

@Suite("server payloads")
struct ServerPayloadTests {
  private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
    try JSONDecoder().decode(type, from: Data(json.utf8))
  }

  @Test func decodesAnArtistPageWithoutARadioField() throws {
    // `GET /artists/:id` as the server sends it now: no `radio`.
    let json = #"{"id":"ar1","name":"Mira Vale","image":null,"inLibrary":true,"liked":true,"blocked":false,"disambiguation":null,"bio":"Folk.","genres":["folk"],"topTracks":[],"sections":[{"key":"album","title":"Albums","total":1,"items":[{"id":"al1","title":"Low Tide","year":2024,"type":"album","availability":"full","trackCount":10,"ownedTrackCount":10}]}],"releaseCount":1,"ownedReleaseCount":1,"similar":[{"id":"ar2","name":"Low Tide","image":null}]}"#
    let artist = try decode(ArtistDetail.self, json)
    #expect(artist.name == "Mira Vale")
    #expect(artist.liked)
    #expect(artist.sections.first?.items.first?.id == "al1")
    #expect(artist.similar.map(\.id) == ["ar2"])
  }

  @Test func readsSongsRailsMadeFromAMixAndSkipsKindsItDoesNotKnow() throws {
    let mix = #"{"id":"m1","name":"Most played","description":"Mira Vale and more","artworks":[],"trackCount":2,"durationMs":400000,"generatedAt":"2026-12-01T00:00:00.000Z","seed":null,"liked":true}"#
    let json = #"{"sections":[{"kind":"tracks","id":"most-played","title":"Most played","tracks":[],"mix":\#(mix)},{"kind":"stations","id":"stations","title":"Stations","stations":[]},{"kind":"items","id":"jump-back-in","title":"Jump back in","items":[{"kind":"mix","mix":\#(mix)},{"kind":"radio","radio":{}}]}]}"#
    let home = try decode(HomeResponse.self, json)
    guard case .tracks(_, _, _, let railMix) = home.sections[0] else { Issue.record("not a songs rail"); return }
    #expect(railMix?.id == "m1")
    #expect(railMix?.liked == true)
    if case .unknown = home.sections[1] {} else { Issue.record("a kind this build does not know should decode as unknown") }
    #expect(home.sections[2].cards.map(\.id) == ["mix:m1"])
  }

  @Test func listsSavedMixesInTheLibrary() throws {
    let json = #"{"items":[{"kind":"mix","mix":{"id":"m2","name":"Similar to Low Tide","description":"","artworks":[],"trackCount":30,"durationMs":1,"generatedAt":"2026-12-01T00:00:00.000Z","seed":{"type":"artist","id":"ar1"},"liked":true},"playedAt":null,"pinned":true},{"kind":"liked","playedAt":null,"pinned":false}],"nextCursor":null}"#
    let page = try decode(Page<LibraryItem>.self, json)
    #expect(page.items.map(\.id) == ["mix:m2", "liked"])
    #expect(page.items[0].pinned)
    #expect(page.items[0].pinTarget.kind == .mix)
    guard case .mix(let mix, _, _) = page.items[0] else { Issue.record("not a mix"); return }
    #expect(mix.seed?.type == "artist")
  }

  @Test func keepsTheAutoplayMarkOnAQueueEntry() throws {
    let entry = try decode(QueueEntry.self, #"{"id":"e1","trackId":"t1","albumId":null,"durationMs":1000,"state":"ready","autoplay":true}"#)
    #expect(entry.autoplay == true)
    let encoded = String(decoding: try JSONEncoder().encode(entry), as: UTF8.self)
    #expect(encoded.contains(#""autoplay":true"#))
    let plain = String(decoding: try JSONEncoder().encode(QueueEntry(id: "e2", trackId: "t2", durationMs: 1)), as: UTF8.self)
    #expect(!plain.contains("autoplay"))
  }

  @Test func readsMixHeartsFromChanges() throws {
    let json = #"{"changes":[{"kind":"patch","entity":"mix","id":"m1","fields":{"liked":true}},{"kind":"updated","entity":"mix","ids":["m2"]}]}"#
    let changes = try decode(EntityChanges.self, json)
    #expect(changes.collectionLikes == ["mix:m1": true])
    #expect(changes.changes.flatMap { cachePrefixes(for: $0.change) }.contains("/mixes/m2"))
  }

  @Test func readsAnUnknownContextTypeAsOther() throws {
    // The server no longer has `radio`; a type this build does not know is `other`.
    let context = try decode(PlaybackContext.self, #"{"type":"radio","id":"track:t1","title":"Old"}"#)
    #expect(context.type == .other)
  }

  @Test func keepsTrackSummariesAlignedWhenAnElementFailsToDecode() throws {
    // A malformed TrackSummary at index 1 must drop requestedIds[1] too so index 2 stays paired with "req-2".
    let json = #"""
    {
      "tracks": [
        {"id":"canon-0","title":"Zero","artistCredit":"A","artists":[]},
        {"title":"Missing id"},
        {"id":"canon-2","title":"Two","artistCredit":"B","artists":[]}
      ],
      "requestedIds": ["req-0", "req-1", "req-2"]
    }
    """#
    let response = try decode(TrackSummariesResponse.self, json)
    #expect(response.tracks.map(\.id) == ["canon-0", "canon-2"])
    #expect(response.requestedIds == ["req-0", "req-2"])
    #expect(Array(zip(response.requestedIds, response.tracks.map(\.id))).map { "\($0)=\($1)" } == ["req-0=canon-0", "req-2=canon-2"])

    // A malformed requestedId at index 1 drops tracks[1] too so index 2 stays paired.
    let badIdJSON = #"""
    {
      "tracks": [
        {"id":"t0","title":"Zero","artistCredit":"A","artists":[]},
        {"id":"t1","title":"One","artistCredit":"A","artists":[]},
        {"id":"t2","title":"Two","artistCredit":"A","artists":[]}
      ],
      "requestedIds": ["req-0", null, "req-2"]
    }
    """#
    let badIdResponse = try decode(TrackSummariesResponse.self, badIdJSON)
    #expect(badIdResponse.tracks.map(\.id) == ["t0", "t2"])
    #expect(badIdResponse.requestedIds == ["req-0", "req-2"])

    // Missing or empty requestedIds still decodes valid tracks without dropping them.
    let noIds = try decode(TrackSummariesResponse.self, #"{"tracks":[{"id":"t0","title":"Zero","artists":[]},{"bad":true}]}"#)
    #expect(noIds.tracks.map(\.id) == ["t0"])
    #expect(noIds.requestedIds.isEmpty)
  }

  @Test func rejectsUnknownSleepTimerKindsInsteadOfDefaultingToQueue() throws {
    #expect(throws: DecodingError.self) {
      _ = try decode(SleepTimer.self, #"{"kind":"chapter"}"#)
    }
    #expect(throws: DecodingError.self) {
      _ = try decode(SleepTimerRequest.self, #"{"kind":"chapter"}"#)
    }
    #expect(try decode(SleepTimer.self, #"{"kind":"queue"}"#) == .queue)
    #expect(try decode(SleepTimer.self, #"{"kind":"track"}"#) == .track)
    #expect(try decode(SleepTimer.self, #"{"kind":"time","endsAt":1234,"durationMs":60000}"#) == .time(endsAt: 1234, durationMs: 60_000))
    #expect(try decode(SleepTimerRequest.self, #"{"kind":"queue"}"#) == .queue)
    #expect(try decode(SleepTimerRequest.self, #"{"kind":"track"}"#) == .track)
    #expect(try decode(SleepTimerRequest.self, #"{"kind":"time","durationMs":60000}"#) == .time(durationMs: 60_000))

    // In SessionState, an unknown future sleep timer kind degrades to nil rather than .queue.
    let stateJSON = #"{"playing":false,"sleepTimer":{"kind":"chapter"}}"#
    let state = try decode(SessionState.self, stateJSON)
    #expect(state.sleepTimer == nil)
  }

  @Test func truncatesPlaybackContextTitlesTo512UTF16UnitsAndTrimsSearchQueries() throws {
    let exact = String(repeating: "a", count: 512)
    #expect(PlaybackContext(type: .album, id: "a", title: exact).title == exact)

    let over = String(repeating: "a", count: 600)
    let truncated = PlaybackContext(type: .album, id: "a", title: over).title
    #expect(truncated?.utf16.count == 512)

    // 511 ASCII + 1 astral emoji (2 UTF-16 units) = 513; must not split the surrogate pair.
    let boundaryEmoji = String(repeating: "a", count: 511) + "🎵"
    let safeEmoji = try #require(PlaybackContext(type: .album, id: "a", title: boundaryEmoji).title)
    #expect(safeEmoji.utf16.count == 511)
    #expect(safeEmoji == String(repeating: "a", count: 511))

    // 257 astral emojis = 514 UTF-16 units -> 256 emojis (512 UTF-16 units).
    let manyEmoji = String(repeating: "🎵", count: 257)
    let truncatedEmoji = try #require(PlaybackContext(type: .playlist, id: "p", title: manyEmoji).title)
    #expect(truncatedEmoji.utf16.count == 512)
    #expect(truncatedEmoji.count == 256)

    // ZWJ cluster at the boundary stays intact instead of being sliced mid-cluster.
    let familyBoundary = String(repeating: "a", count: 508) + "👨‍👩‍👧‍👦"
    let safeFamily = try #require(PlaybackContext(type: .artist, id: "ar", title: familyBoundary).title)
    #expect(safeFamily.utf16.count == 508)

    // Single oversized grapheme cluster still caps at <= 512 UTF-16 units via scalar fallback.
    let combining = "a" + String(repeating: "\u{0301}", count: 600)
    let safeCombining = try #require(PlaybackContext(type: .mix, id: "m", title: combining).title)
    #expect(safeCombining.utf16.count == 512)

    // Direct mutation before encode is also capped on the wire.
    var mutated = PlaybackContext(type: .album, id: "a", title: "short")
    mutated.title = over
    let encoded = try JSONEncoder().encode(mutated)
    let roundTripped = try JSONDecoder().decode(PlaybackContext.self, from: encoded)
    #expect(roundTripped.title?.utf16.count == 512)

    // Search trims whitespace, uses nil title when empty, and truncates long queries.
    #expect(PlaybackContext.search("") == PlaybackContext(type: .search, id: nil, title: nil))
    #expect(PlaybackContext.search("   \n\t ") == PlaybackContext(type: .search, id: nil, title: nil))
    #expect(PlaybackContext.search("  arca ") == PlaybackContext(type: .search, id: nil, title: "arca"))
    #expect(PlaybackContext.search("  " + over + "  ").title?.utf16.count == 512)
  }
}

@Suite("lightweight model reads")
struct ModelPerformanceTests {
  @Test func dropsInvalidElementsIncludingNullWithoutLosingLaterValues() throws {
    let data = Data(#"[1,null,{"array":[[1,2],{"other":false}]},"number",false,2]"#.utf8)
    #expect(try SquirmyJSON.decoder().decode(Lossy<Int>.self, from: data).wrappedValue == [1, 2])
    let section = HomeSection.albums(id: "albums", title: "Albums", albums: [AlbumSummary(id: "a", title: "A", artistCredit: "Artist")])
    #expect(!section.isEmpty)
    #expect(HomeSection.artists(id: "ar", title: "", artists: []).isEmpty)
    #expect(HomeSection.playlists(id: "p", title: "", playlists: []).isEmpty)
    #expect(HomeSection.items(id: "i", title: "", items: []).isEmpty)
    #expect(HomeSection.tracks(id: "t", title: "", tracks: [], mix: nil).isEmpty)
  }

  @Test func mutableAndDecodedDescriptorsKeepTheirExpiryWithoutChangingWireFormat() throws {
    var value = PlaybackDescriptor(trackId: "t", fileId: "f", url: "", expiresAt: "1970-01-01T00:00:01.125Z")
    #expect(value.expiresAtMs == 1125)
    value.expiresAt = "1970-01-01T00:00:02Z"
    #expect(value.expiresAtMs == 2000)
    let data = try JSONEncoder().encode(value)
    #expect(!String(decoding: data, as: UTF8.self).contains("expiresAtMs"))
    var restored = try JSONDecoder().decode(PlaybackDescriptor.self, from: data)
    #expect(restored.expiresAtMs == 2000)
    restored.expiresAt = "invalid"
    #expect(restored.expiresAtMs == 0)
  }

  @Test func validatesQRDimensionsBeforeAllocatingModules() {
    func matrix(_ w: String, _ h: String, pixel: Int = 1) -> QRMatrix? {
      QRMatrix(svgDataURL: #"<svg viewBox="0 0 \#(w) \#(h)"><path d="M0,0h\#(pixel)v\#(pixel)h-\#(pixel)z"/></svg>"#)
    }
    #expect(matrix("370", "370", pixel: 2)?.size == 185)
    #expect(matrix("20", "21") == nil)
    #expect(matrix("0", "0") == nil)
    #expect(matrix("21", "21", pixel: 0) == nil)
    #expect(matrix("21", "21", pixel: 2) == nil)
    #expect(matrix("999999999999", "999999999999") == nil)
    #expect(matrix("99999999999999999999999", "99999999999999999999999") == nil)
  }

  @Test func formatsUnwrappedMinutesAndLocalizedCounts() {
    #expect(formatDuration(6_309_999) == "105:09")
    #expect(formatDuration(6_310_000) == "105:10")
    #expect(formatDuration(Double.nan) == "0:00")
    #expect(formatDuration(Double.infinity) == "0:00")
    #expect(formatDuration(-Double.infinity) == "0:00")
    #expect(formatDuration(-1e30) == "0:00")
    #expect(formatDuration(Double.greatestFiniteMagnitude) == "\(Int.max / 60):\(String(format: "%02d", Int.max % 60))")
    #expect(formatDuration(Double(Int.max) * 1000) == "\(Int.max / 60):\(String(format: "%02d", Int.max % 60))")
    #expect(formatRemaining(positionMs: .nan, durationMs: 10_000) == "−0:00")
    #expect(formatRemaining(positionMs: 0, durationMs: .infinity) == "−0:00")
    #expect(formatRemaining(positionMs: -1e30, durationMs: 1e30).hasPrefix("−"))
    #expect(plural(12001, "copy", "copies") == 12001.formatted(.number) + nbsp + "copies")
  }
}
