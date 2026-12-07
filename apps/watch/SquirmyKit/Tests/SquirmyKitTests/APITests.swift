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

  @Test func namesCacheEntriesWithoutTheToken() {
    #expect(Endpoint<Page<TrackSummary>>.likedTracks(limit: 50).cacheKey == "/me/likes/track?limit=50")
    #expect(Endpoint<Ok>.like(.track, "x").isCacheable == false)
    #expect(Endpoint<Ok>.blockTrack("a b").method == "PUT")
    #expect(Endpoint<Ok>.blockTrack("a b").path == "/me/blocked-tracks/a%20b")
    #expect(Endpoint<Ok>.unblockTrack("x").method == "DELETE")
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
    let json = #"{"id":"a","name":"A","genres":[],"topTracks":[],"similar":[],"releaseCount":3,"ownedReleaseCount":3,"inLibrary":true,"blocked":false,"liked":false,"radio":false,"sections":["#
      + [section("single", [album("s26", 2026)]), section("album", [album("a26", 2026), album("a20", 2020)]), section("appears_on", [album("x27", 2027)])].joined(separator: ",") + "]}"
    let artist = try JSONDecoder().decode(ArtistDetail.self, from: Data(json.utf8))
    #expect(artist.latestRelease?.id == "s26")

    // Without years the tie is the same: the first listed, not the last.
    func undated(_ id: String) -> String { #"{"id":"\#(id)","title":"\#(id)","type":"album","availability":"full","trackCount":1,"ownedTrackCount":1}"# }
    let undatedJSON = #"{"id":"a","name":"A","genres":[],"topTracks":[],"similar":[],"releaseCount":3,"ownedReleaseCount":3,"inLibrary":true,"blocked":false,"liked":false,"radio":false,"sections":["#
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
