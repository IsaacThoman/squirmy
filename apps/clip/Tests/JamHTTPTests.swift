import Combine
import Foundation
import SquirmyKit
import Synchronization
import Testing
@testable import SquirmyRemote

/// URLSession hands a protocol an input stream for a JSON upload. Read that stream
/// so these assertions cover the wire format sent by the remote.
private struct Request: Sendable {
  let path: String
  let query: String
  let method: String
  let guest: String?
  let authorization: String?
  let timeout: TimeInterval
  let body: Data

  init(_ request: URLRequest) {
    path = request.url?.path ?? ""
    query = request.url?.query ?? ""
    method = request.httpMethod ?? ""
    guest = request.value(forHTTPHeaderField: "X-Jam-Token")
    authorization = request.value(forHTTPHeaderField: "Authorization")
    timeout = request.timeoutInterval
    if let stream = request.httpBodyStream {
      stream.open()
      defer { stream.close() }
      var data = Data()
      var buffer = [UInt8](repeating: 0, count: 1024)
      while stream.hasBytesAvailable {
        let count = stream.read(&buffer, maxLength: buffer.count)
        if count <= 0 { break }
        data.append(buffer, count: count)
      }
      body = data
    } else { body = request.httpBody ?? Data() }
  }

  var json: [String: Any] { (try? JSONSerialization.jsonObject(with: body) as? [String: Any]) ?? [:] }
}

private final class RoomProtocol: URLProtocol, @unchecked Sendable {
  static let requests = Mutex<[Request]>([])
  static let removed = Mutex(false)
  static let readOnly = Mutex(false)
  /// The version a command's reply names, and the reason to refuse it.
  static let reply = Mutex<(version: Int, refusal: String?)>((13, nil))
  static let override = Mutex<(status: Int, headers: [String: String]?, body: String)?>(nil)
  static let playlistID = "00000000-0000-4000-a000-000000000001"
  static let songID = "00000000-0000-4000-a000-000000000002"
  static let itemID = "00000000-0000-4000-a000-000000000003"
  static let mixID = "00000000-0000-4000-a000-000000000004"
  static let otherID = "00000000-0000-4000-a000-000000000005"
  static let playlist = #""id":"\#(playlistID)","name":"Party","artworks":[],"trackCount":2,"durationMs":32000,"editable":true"#
  static let mix = #""id":"\#(mixID)","name":"Mix 1","artworks":[],"trackCount":1,"durationMs":16000,"custom":false,"liked":true"#
  static let song = #"{"id":"\#(songID)","title":"Sunrise","artists":[],"liked":true,"durationMs":16000,"availability":"server"}"#
  private static let snapshot = #"""
    {
      "version":12, "queueVersion":4, "libraryVersion":8, "allowLibraryEdits":true, "serverTime":500,
      "hostName":"Host", "members":[{"userId":"person","name":"Guest 1"}], "volume":0.5,
      "deviceName":"Room", "outputId":"room-output", "supportsSimilarSongs":true,
      "streamFormat":{"label":"FLAC","accessibilityLabel":"Lossless, FLAC"},
      "state":{"playing":false,"current":{"id":"playing","trackId":"song","durationMs":9000,"state":"ready"}},
      "queue":{"manual":[],"queue":[],"autoplayQueue":[]}
    }
    """#

  static func session(remove: Bool = false) -> URLSession {
    requests.withLock { $0.removeAll() }
    removed.withLock { $0 = remove }
    readOnly.withLock { $0 = false }
    reply.withLock { $0 = (13, nil) }
    override.withLock { $0 = nil }
    let configuration = JamAPI.configuration()
    configuration.protocolClasses = [RoomProtocol.self]
    return URLSession(configuration: configuration)
  }

  override class func canInit(with request: URLRequest) -> Bool { true }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
  override func stopLoading() {}
  override func startLoading() {
    let sent = Request(request)
    Self.requests.withLock { $0.append(sent) }
    if let custom = Self.override.withLock({ $0 }) {
      let response = HTTPURLResponse(url: request.url!, statusCode: custom.status, httpVersion: nil, headerFields: custom.headers)!
      client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
      client?.urlProtocol(self, didLoad: Data(custom.body.utf8))
      client?.urlProtocolDidFinishLoading(self)
      return
    }
    var status = 200
    let json: String
    switch sent.path {
    case "/api/v1/jam/join":
      json = #"{"participantId":"person","guestToken":"participant-key","snapshot":\#(Self.snapshot)}"#
    case "/api/v1/jam/session":
      guard Self.removed.withLock({ $0 }) else { return } // Wait for cancellation, like a held poll.
      status = 403
      json = #"{"error":{"code":"jam_removed","message":"Removed"}}"#
    case "/api/v1/jam/search":
      json = #"{"library":{"artists":[],"albums":[],"tracks":[],"ranked":[]},"catalogStatus":"ready"}"#
    case "/api/v1/jam/tracks/summaries":
      json = #"{"requestedIds":["a"],"tracks":[{"id":"a","title":"Song","artists":[]}]}"#
    case "/api/v1/jam/tracks/\(Self.songID)":
      json = #"""
      {"id":"\#(Self.songID)","credits":[{"role":"composer","artist":{"id":"group","name":"June"}}],
       "works":[{"title":"Morning","movementNumber":2}],
       "audioSections":[{"title":"File","rows":[{"label":"Format","value":"FLAC"}]}]}
      """#
    case "/api/v1/jam/albums/\(Self.itemID)":
      json = #"{"id":"\#(Self.itemID)","title":"Day","formatLabel":"FLAC","formatAccessibilityLabel":"FLAC, lossless","discs":[]}"#
    case "/api/v1/jam/artists/\(Self.otherID)":
      json = #"{"id":"\#(Self.otherID)","name":"June","bioUrl":"https://example.org/artist"}"#
    case "/api/v1/jam/library/home":
      json = #"{"playlists":[{\#(Self.playlist)}],"mixes":[{\#(Self.mix)}],"recent":[{"id":"a","title":"Day"}]}"#
    case "/api/v1/jam/library/genres":
      json = #"{"items":[{"name":"Jazz & Blues","albumCount":2}],"nextCursor":"next"}"#
    case "/api/v1/jam/library/genres/recommended":
      json = #"{"albums":[{"id":"pick","title":"Dusk"}]}"#
    case "/api/v1/jam/library/albums", "/api/v1/jam/library/collection/albums":
      json = #"{"items":[{"id":"album","title":"Night","artwork":{"id":"art"}}],"nextCursor":null}"#
    case "/api/v1/jam/library/search", "/api/v1/jam/library/collection/search":
      json = #"{"artists":[],"albums":[],"tracks":[\#(Self.song)]}"#
    case "/api/v1/jam/library/artists/\(Self.otherID)/liked":
      json = #"{"items":[\#(Self.song)],"nextCursor":"more"}"#
    case "/api/v1/jam/library/likes":
      json = #"{"tracks":["\#(Self.songID)"],"albums":[],"artists":["\#(Self.itemID)"]}"#
    case let path where path.contains("/library/") && sent.method != "GET" && Self.readOnly.withLock({ $0 }):
      status = 403
      json = #"{"error":{"code":"library_read_only","message":"View only"}}"#
    case "/api/v1/jam/library/items":
      json = #"""
      {"items":[{"kind":"liked","pinned":true},{"kind":"playlist","pinned":false,"playlist":{\#(Self.playlist)}},
                {"kind":"mix","pinned":false,"mix":{\#(Self.mix)}},
                {"kind":"album","pinned":false,"album":{"id":"album","title":"Night","artists":[],"liked":true}},
                {"kind":"artist","pinned":false,"artist":{"id":"artist","name":"June","liked":false}}],"nextCursor":"second"}
      """#
    case "/api/v1/jam/library/liked", "/api/v1/jam/library/tracks":
      json = #"{"items":[\#(Self.song)],"nextCursor":null}"#
    case "/api/v1/jam/library/playlists":
      json = sent.method == "GET" ? #"{"items":[{\#(Self.playlist)}],"nextCursor":null}"# : #"{\#(Self.playlist)}"#
    case "/api/v1/jam/library/playlists/\(Self.playlistID)":
      json = #"{\#(Self.playlist),"items":[{"itemId":"\#(Self.itemID)","track":\#(Self.song)},{"itemId":"\#(Self.otherID)","track":\#(Self.song)}]}"#
    case "/api/v1/jam/library/playlists/\(Self.playlistID)/items":
      json = sent.json["skipDuplicates"] as? Bool == true ? #"{"ok":true,"skipped":true}"# : #"{"ok":true}"#
    case "/api/v1/jam/library/mixes":
      json = sent.query.contains("cursor=next")
        ? #"{"items":[{\#(Self.mix)},{"id":"later","name":"Evening Mix","artworks":[],"trackCount":2,"durationMs":10000,"custom":true,"liked":true}],"nextCursor":null}"#
        : #"{"items":[{\#(Self.mix)}],"nextCursor":"next"}"#
    case "/api/v1/jam/library/mixes/\(Self.mixID)",
         "/api/v1/jam/library/similar/album/\(Self.itemID)",
         "/api/v1/jam/library/similar/artist/\(Self.otherID)",
         "/api/v1/jam/library/similar/track/\(Self.songID)":
      json = #"{\#(Self.mix),"tracks":[\#(Self.song)]}"#
    case let path where path.hasSuffix("/lyrics"):
      status = 404
      let code = sent.query.isEmpty ? "lyrics_not_found" : "track_not_found"
      json = #"{"error":{"code":"\#(code)","message":"Not found"}}"#
    default:
      let reply = Self.reply.withLock { $0 }
      if reply.refusal != nil { status = 409 }
      json = reply.refusal.map { #"{"error":{"code":"\#($0)","message":"Refused"}}"# } ?? #"{"ok":true,"version":\#(reply.version)}"#
    }
    let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
    client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
    client?.urlProtocol(self, didLoad: Data(json.utf8))
    client?.urlProtocolDidFinishLoading(self)
  }
}

@Suite("Listen Together guest HTTP", .serialized)
@MainActor
struct JamHTTPTests {
  private func eventually(_ predicate: () -> Bool) async throws {
    for _ in 0..<200 {
      if predicate() { return }
      try await Task.sleep(for: .milliseconds(10))
    }
    throw URLError(.timedOut)
  }

  @Test("a resumed participant polls by all three versions and stops permanently on removal")
  func resume() async throws {
    let suite = UUID().uuidString
    let defaults = UserDefaults(suiteName: suite)!
    defer { defaults.removePersistentDomain(forName: suite) }
    let memory = JamMemory(defaults)
    memory.remember(invite(), token: "participant-key")
    let session = RoomProtocol.session(remove: true)
    defer { session.invalidateAndCancel() }
    let client = JamClient(invite(), memory: memory, session: session)
    await client.follow()
    #expect(client.ended?.code == "jam_removed")
    #expect(client.live == nil)
    #expect(client.api.token == nil)
    #expect(memory.lastURL == nil)
    #expect(memory.token(for: invite()) == "participant-key")
    await client.follow()
    let requests = RoomProtocol.requests.withLock { $0 }
    try #require(requests.count == 2)
    #expect(requests[0].guest == nil)
    #expect(requests[0].method == "POST")
    #expect(requests[0].json["token"] as? String == invite().token)
    #expect(requests[0].json["guestToken"] as? String == "participant-key")
    #expect(requests[1].guest == "participant-key")
    #expect(requests[1].query == "libraryVersion=8&queueVersion=4&version=12")
  }

  @Test("serialized guest controls guard sliders against stale targets and never send an account token or device id")
  func control() async throws {
    let suite = UUID().uuidString
    let defaults = UserDefaults(suiteName: suite)!
    defer { defaults.removePersistentDomain(forName: suite) }
    let memory = JamMemory(defaults)
    let session = RoomProtocol.session()
    defer { session.invalidateAndCancel() }
    let client = JamClient(invite(), memory: memory, session: session)
    let loop = Task { await client.follow() }
    defer { loop.cancel() }
    try await eventually { client.connected }
    #expect(client.name == "Guest 1")
    let row = QueueEntry(id: "entry", trackId: "a", durationMs: 9_000)
    client.request(row)
    client.request(row)
    try await eventually { client.summary(row)?.title == "Song" }
    client.send(.transfer(deviceId: "phone"))
    client.send(.setVolume(deviceId: "phone", value: 0.5))
    client.send(.play(playHere: true))
    client.send(.clearHistory)
    client.send(.trackEnded(entryId: "entry"))
    client.send(.play())
    client.volume(1.3)
    client.seek(1500, ifEntryId: "playing")
    client.move(row, to: .manual, index: 0)
    try await eventually { client.undoID != nil }
    let undo = try #require(client.undoID)
    client.send(.undo(commandId: undo))
    #expect(client.undoID == nil)
    try await eventually { client.confirmation == "Undone" }
    // The host switches output and track before our scheduled edits can run.
    client.volume(0.1)
    client.send(.seek(positionMs: 5500))
    let changed = JamSnapshot(version: 14, queueVersion: 4, libraryVersion: 8, allowLibraryEdits: true, serverTime: 1_000, hostName: "Host",
                              members: [], deviceName: "Kitchen", outputId: "kitchen-output", volume: 0.8,
                              state: SessionState(current: row), queue: nil)
    try client.accept(changed, received: Date())
    // A gesture that began on the previous output and ends after the change.
    client.volume(0.25, ifOutputId: "room-output")
    client.seek(3000, ifEntryId: "playing")
    await client.rename("  Sam ")
    await client.leave()
    loop.cancel()
    await loop.value
    #expect(client.live == nil)
    #expect(!client.canEditLibrary)
    #expect(memory.token(for: invite()) == nil)
    let requests = RoomProtocol.requests.withLock { $0 }
    #expect(requests.allSatisfy { $0.authorization == nil && $0.path.hasPrefix("/api/v1/jam/") })
    #expect(requests.dropFirst().allSatisfy { $0.guest == "participant-key" })
    #expect(requests.first?.json["guestToken"] == nil)
    #expect(requests.filter { $0.path.hasSuffix("/summaries") }.count == 1)
    let commands = requests.filter { $0.path.hasSuffix("/command") }
    let objects = commands.compactMap { $0.json["command"] as? [String: Any] }
    try #require(objects.count == 5)
    #expect(objects.compactMap { $0["type"] as? String } == ["play", "setVolume", "seek", "moveInQueue", "undo"])
    #expect(objects.allSatisfy { $0["playHere"] == nil && $0["deviceId"] == nil })
    #expect(objects[1]["value"] as? Double == 1)
    #expect(commands[1].json["ifOutputId"] as? String == "room-output")
    #expect(commands[2].json["ifEntryId"] as? String == "playing")
    #expect(commands.filter { $0.json["ifEntryId"] != nil }.count == 1)
    #expect(commands.filter { $0.json["ifOutputId"] != nil }.count == 1)
    #expect(objects[3]["toList"] as? String == "manual")
    #expect(objects[4]["commandId"] as? String == undo)
    #expect(Set(commands.compactMap { $0.json["commandId"] as? String }).count == 5)
    #expect(requests.first { $0.path.hasSuffix("/name") }?.json["name"] as? String == "Sam")
    #expect(requests.last?.path == "/api/v1/jam/leave")
  }

  @Test("search preserves punctuation, filters and pagination and isolated artwork never sends the guest credential")
  func catalog() async throws {
    let session = RoomProtocol.session()
    defer { session.invalidateAndCancel() }
    let api = JamAPI(invite(), token: "participant-key", session: session)
    let fields = JamFilter(genre: " R&B ", decade: 1990, quality: "lossless")
    _ = try await api.search("C++ & Me", scope: .track, filter: fields, offset: 25)
    _ = try await api.artwork(UUID().uuidString, size: 160)
    let requests = RoomProtocol.requests.withLock { $0 }
    try #require(requests.count == 2)
    #expect(requests[0].path == "/api/v1/jam/search")
    #expect(requests[0].query == "catalog=false&decade=1990&genre=R%26B&limit=25&offset=25&q=C%2B%2B%20%26%20Me&quality=lossless&type=track")
    #expect(requests[0].guest == "participant-key")
    #expect(requests[1].path.hasPrefix("/api/v1/art/"))
    #expect(requests[1].guest == nil)
  }

  private func withGuest(_ check: @MainActor (JamClient) async throws -> Void) async throws {
    let suite = UUID().uuidString
    let defaults = UserDefaults(suiteName: suite)!
    defer { defaults.removePersistentDomain(forName: suite) }
    let session = RoomProtocol.session()
    defer { session.invalidateAndCancel() }
    let client = JamClient(invite(), memory: JamMemory(defaults), session: session)
    let loop = Task { await client.follow() }
    defer { loop.cancel() }
    try await eventually { client.connected }
    try await check(client)
  }

  @Test("an album opens on the touch-down read once, without skipping pending detail or a later refresh")
  func albumPress() async throws {
    try await withGuest { client in
      let id = RoomProtocol.itemID
      func requests() -> [Request] {
        RoomProtocol.requests.withLock { $0.filter { $0.path == "/api/v1/jam/albums/\(id)" } }
      }
      client.prefetchAlbum(id)
      client.prefetchAlbum(id)
      try await eventually { requests().count == 1 }
      let album = try await client.album(id, wait: false)
      #expect(album.title == "Day")
      #expect(requests().map(\.query) == [""])
      _ = try await client.album(id, wait: true)
      _ = try await client.album(id, wait: false)
      #expect(requests().map(\.query) == ["", "wait=15000", ""])

      client.prefetchAlbum(id)
      try await eventually { requests().count == 4 }
      var changed = try #require(client.live)
      changed.libraryVersion = 9
      try client.accept(changed, received: Date())
      _ = try await client.album(id, wait: false)
      #expect(requests().count == 5)
      #expect(requests().allSatisfy { $0.method == "GET" && $0.guest == "participant-key" && $0.authorization == nil })
    }
  }

  @Test("Similar Songs shares one preview with See All, using guest requests and the current library")
  func suggestions() async throws {
    try await withGuest { client in
      #expect(client.canSuggest)
      #expect(client.live?.streamFormat?.accessibilityLabel == "Lossless, FLAC")
      let album = JamSimilarSeed.album(RoomProtocol.itemID)
      let preview = try await client.similarMix(album)
      #expect(preview.tracks.map(\.id) == [RoomProtocol.songID])
      let more = try await client.similarMix(album)
      #expect(more == preview)
      var changed = try #require(client.live)
      changed.libraryVersion = 9
      try client.accept(changed, received: Date())
      _ = try await client.similarMix(album)
      _ = try await client.similarMix(.artist(RoomProtocol.otherID))
      _ = try await client.similarMix(.track(RoomProtocol.songID))
      await #expect(throws: URLError(.badURL)) {
        try await client.similarMix(.track("../album"))
      }
      changed.supportsSimilarSongs = nil
      try client.accept(changed, received: Date())
      #expect(!client.canSuggest)
      let requests = RoomProtocol.requests.withLock { $0.filter { $0.path.contains("/similar/") } }
      #expect(requests.map(\.path) == [
        "/api/v1/jam/library/similar/album/\(RoomProtocol.itemID)",
        "/api/v1/jam/library/similar/album/\(RoomProtocol.itemID)",
        "/api/v1/jam/library/similar/artist/\(RoomProtocol.otherID)",
        "/api/v1/jam/library/similar/track/\(RoomProtocol.songID)",
      ])
      #expect(requests.allSatisfy { $0.method == "GET" && $0.guest == "participant-key" && $0.authorization == nil })
    }
  }

  @Test("a saved mix offers Open without losing or reusing the queue's Undo")
  func playlistConfirmation() async throws {
    try await withGuest { client in
      client.send(.clearQueue)
      let undo = try #require(client.undoID)
      let playlist = try await client.api.playlist(RoomProtocol.playlistID)
      client.savedPlaylist(playlist)
      #expect(client.confirmationPlaylistID == playlist.id)
      #expect(client.confirmationAction == "Open")
      #expect(client.spokenConfirmation == "Saved as a playlist. Party")
      #expect(client.undoID == undo)
      client.send(.clearQueue)
      #expect(client.confirmationPlaylistID == nil)
      #expect(client.confirmationAction == "Undo")
      #expect(client.confirmation == "Queue cleared")
      try await eventually { RoomProtocol.requests.withLock { $0.filter { $0.path.hasSuffix("/command") }.count == 2 } }
    }
  }

  @Test("name failures stay in the guest sheet and a removed guest cannot retry")
  func nameChanges() async throws {
    try await withGuest { client in
      RoomProtocol.reply.withLock { $0 = (13, "unavailable") }
      let failure = await client.rename("River")
      #expect(failure == "Refused")
      #expect(client.connected && client.notice == nil && client.name == "Guest 1")
      RoomProtocol.reply.withLock { $0 = (13, nil) }
      let retry = await client.rename("River")
      #expect(retry == nil)
      RoomProtocol.reply.withLock { $0 = (13, "jam_removed") }
      await client.rename("Sun")
      #expect(client.ended?.code == "jam_removed" && !client.connected)
      let removed = await client.rename("Moon")
      #expect(removed != nil)
      #expect(RoomProtocol.requests.withLock { $0.filter { $0.path.hasSuffix("/name") }.count } == 3)
    }
  }

  @Test("Home and Queue act on the chosen entry even before a repeated song's metadata loads")
  func queuedEntries() async throws {
    try await withGuest { client in
      func entry(_ id: String, state: QueueEntryState = .ready) -> QueueEntry {
        QueueEntry(id: id, trackId: RoomProtocol.songID, albumId: "album", durationMs: 16_000, state: state)
      }
      let live = JamSnapshot(version: 13, queueVersion: 5, libraryVersion: 8, serverTime: 0, hostName: "Host",
                             members: [], deviceName: "Room", volume: 1, state: SessionState(autoplay: true),
                             queue: SessionQueue(manual: [entry("first"), entry("second")],
                                                 queue: [entry("album"), entry("failed", state: .failed), entry("later")],
                                                 autoplayQueue: [entry("suggestion")]))
      try client.accept(live, received: Date())
      #expect(live.upcoming("second")?.canPlay(nil) == true)
      #expect(live.upcoming("failed")?.canPlay(nil) == false)
      #expect(live.upcoming("first")?.canPromote == false)
      #expect(live.upcoming("second")?.canAppend == false)
      client.queue("first", placement: .next)
      client.queue("second", placement: .last)
      client.queue("failed", placement: .next)
      client.queue("removed", placement: .last)
      client.queue("second", placement: .next)
      #expect(client.confirmation == nil && client.undoID != nil)
      client.queue("second", placement: .last)
      client.queue("album", placement: .next)
      #expect(client.confirmation == "Moved to Next in queue")
      #expect(client.spokenConfirmation == "Moved to Next in queue")
      client.queue("suggestion", placement: .next)
      client.queue("later", placement: .last)
      #expect(client.confirmation == nil && client.confirmationAction == nil && client.undoID != nil)
      let shown = try #require(client.live?.queue)
      #expect(shown.manual.prefix(4).map(\.id) == ["suggestion", "album", "first", "second"])
      #expect(shown.manual.count == 5 && shown.manual.last?.addedBy == "person")
      #expect(shown.queue.map(\.id) == ["failed", "later"] && shown.autoplayQueue.isEmpty)
      // A trailing command marks the end of the serialized requests.
      client.send(.pause)
      try await eventually { RoomProtocol.requests.withLock { $0.filter { $0.path.hasSuffix("/command") }.count >= 6 } }
      let commands = RoomProtocol.requests.withLock { $0 }.compactMap { $0.json["command"] as? [String: Any] }
      #expect(commands.compactMap { $0["type"] as? String } ==
              ["moveInQueue", "moveInQueue", "moveInQueue", "moveInQueue", "enqueue", "pause"])
      #expect(commands.compactMap { $0["entryId"] as? String } == ["second", "second", "album", "suggestion"])
      #expect(commands.compactMap { $0["toList"] as? String } == Array(repeating: "manual", count: 4))
      #expect(commands.compactMap { $0["toIndex"] as? Int } == [0, 1, 0, 0])
      let append = try #require(commands.first { $0["type"] as? String == "enqueue" })
      #expect(append["placement"] as? String == "last")
      #expect((append["tracks"] as? [[String: Any]])?.first?["trackId"] as? String == RoomProtocol.songID)
    }
  }

  @Test("a reorder clears an old queue notice while keeping the new edit available for Undo")
  func reorderFeedback() async throws {
    try await withGuest { client in
      let rows = ["a", "b", "c"].map { QueueEntry(id: $0, trackId: RoomProtocol.songID, durationMs: 16_000) }
      let live = JamSnapshot(version: 13, queueVersion: 5, libraryVersion: 8, serverTime: 0, hostName: "Host",
                             members: [], deviceName: "Room", volume: 1, state: SessionState(),
                             queue: SessionQueue(manual: rows))
      try client.accept(live, received: Date())
      client.trackStore.introduce([TrackSummary(id: RoomProtocol.songID, title: "Sunrise", artistCredit: "June", durationMs: 16_000)])
      client.send(.removeFromQueue(entryId: "a"))
      let removed = try #require(client.undoID)
      #expect(client.confirmation == "Removed from queue")
      #expect(client.spokenConfirmation == "Removed from queue. Sunrise")
      client.move(rows[2], to: .manual, index: 0)
      #expect(client.confirmation == nil)
      #expect(client.confirmationDetail == nil && client.spokenConfirmation == nil)
      #expect(client.undoID != nil && client.undoID != removed)
      #expect(client.live?.queue?.manual.map(\.id) == ["c", "b"])
      try await eventually { RoomProtocol.requests.withLock { $0.filter { $0.path.hasSuffix("/command") }.count == 2 } }
    }
  }

  @Test("Inline Undo restores the artist at once and a second tap cannot undo a newer menu-only edit")
  func inlineUndo() async throws {
    try await withGuest { client in
      client.send(.clearQueue)
      let original = try #require(client.undoID)
      #expect(client.confirmationAction == "Undo")
      client.undoConfirmation()
      #expect(client.undoID == nil && client.confirmation == nil && client.spokenConfirmation == nil)
      let track = TrackSummary(id: RoomProtocol.songID, title: "Sunrise", artistCredit: "June", durationMs: 16_000)
      client.send(.enqueue(tracks: [.init(track: track)], placement: .last), songs: [track])
      let newer = try #require(client.undoID)
      #expect(client.confirmation == "Added to queue" && client.confirmationAction == nil && newer != original)
      client.undoConfirmation()
      #expect(client.undoID == newer)
      client.send(.pause)
      try await eventually { RoomProtocol.requests.withLock { $0.filter { $0.path.hasSuffix("/command") }.count >= 4 } }
      let commands = RoomProtocol.requests.withLock { $0 }.compactMap { $0.json["command"] as? [String: Any] }
      #expect(commands.compactMap { $0["type"] as? String } == ["clearQueue", "undo", "enqueue", "pause"])
      #expect(commands[1]["commandId"] as? String == original)
      #expect(client.confirmation == "Added to queue" && client.undoID == newer)
    }
  }

  @Test("Home keeps queue order and plays an entry while its summary is pending")
  func pendingQueueRows() async throws {
    try await withGuest { client in
      let pending = QueueEntry(id: "pending", trackId: "p", durationMs: 11_000)
      let loaded = QueueEntry(id: "ready", trackId: "r", durationMs: 12_000)
      let failed = QueueEntry(id: "failed", trackId: "p", durationMs: 11_000, state: .failed)
      let rows = [pending, loaded, failed]
      let live = JamSnapshot(version: 13, queueVersion: 5, libraryVersion: 8, serverTime: 0, hostName: "Host",
                             members: [], deviceName: "Room", volume: 1, state: SessionState(),
                             queue: SessionQueue(manual: rows))
      try client.accept(live, received: Date())
      let store = client.trackStore
      store.merge([JamTrackKey(loaded): TrackSummary(id: "r", title: "Ready", artistCredit: "Artist")])
      let preview = rows.map(store.preview)
      #expect(preview.map(\.title) == ["Loading…", "Ready", "Loading…"])
      #expect(preview.map(\.playableInJam) == [true, true, false])
      #expect(store.summary(pending) == nil)
      client.playQueued("pending")
      client.playQueued("failed")
      client.playQueued("gone")
      client.send(.pause)
      try await eventually { RoomProtocol.requests.withLock { $0.filter { $0.path.hasSuffix("/command") }.count >= 2 } }
      let commands = RoomProtocol.requests.withLock { $0 }.compactMap { $0.json["command"] as? [String: Any] }
      #expect(commands.compactMap { $0["type"] as? String } == ["playQueueEntry", "pause"])
      #expect(commands.first?["entryId"] as? String == "pending")
      store.merge([JamTrackKey(pending): TrackSummary(id: "p", title: "Found", artistCredit: "Artist")])
      #expect(rows.map(store.preview).map(\.title) == ["Found", "Ready", "Found"])
      #expect(store.preview(failed).playableInJam == false)
      #expect(store.preview(pending).playableInJam)
    }
  }

  @Test("a reorder between releasing a swipe and landing cannot play a replacement entry", arguments: [false, true])
  func reorderedDuringSwipe(previous: Bool) async throws {
    try await withGuest { client in
      func entry(_ id: String) -> QueueEntry { QueueEntry(id: id, trackId: "same", durationMs: 16_000) }
      func room(_ version: Int, _ next: String, _ previous: String) -> JamSnapshot {
        JamSnapshot(version: version, queueVersion: version, libraryVersion: 8, serverTime: 0,
                    hostName: "Host", members: [], deviceName: "Room", volume: 1,
                    state: SessionState(current: entry("a")),
                    queue: SessionQueue(queue: [entry(next)], playedInCycle: [entry(previous)]))
      }
      let initial = room(13, "b", "p")
      try client.accept(initial, received: Date())
      let release = JamSkipEntries(initial).target
      let updated = previous ? room(14, "b", "q") : room(14, "c", "p")
      try client.accept(updated, received: Date())
      #expect(client.skip(release, previous: previous) == nil)
      #expect(client.live?.state.current?.id == "a")
      client.send(.pause)
      try await eventually { (commands().last?["command"] as? [String: Any])?["type"] as? String == "pause" }
      #expect(commands().compactMap { ($0["command"] as? [String: Any])?["type"] as? String } == ["pause"])
    }
  }

  @Test("a swipe waiting behind another command rechecks both entries and binds the host request")
  func queuedSwipe() async throws {
    try await withGuest { client in
      @MainActor func change(_ version: Int, _ current: String, _ next: String) throws -> JamSkipEntries.Target {
        func entry(_ id: String) -> QueueEntry { QueueEntry(id: id, trackId: "same", durationMs: 16_000) }
        let snapshot = JamSnapshot(version: version, queueVersion: version, libraryVersion: 8, serverTime: 0,
                                   hostName: "Host", members: [], deviceName: "Room", volume: 1,
                                   state: SessionState(current: entry(current)), queue: SessionQueue(queue: [entry(next)]))
        try client.accept(snapshot, received: Date())
        return JamSkipEntries(snapshot).target
      }
      RoomProtocol.reply.withLock { $0.version = 99 }
      let first = try change(13, "a", "b")
      client.send(.pause)
      // Shown at once, so the swipe lands on the song that plays.
      #expect(client.skip(first) == true)
      let reordered = try change(14, "a", "c")
      // Yield with the original song still current. Only the destination changed.
      client.send(.pause)
      try await eventually { RoomProtocol.requests.withLock { $0.filter { $0.path.hasSuffix("/command") }.count >= 2 } }
      client.skip(reordered)
      client.skip(reordered, previous: true)
      let replacement = try change(15, "b", "c")
      client.skip(replacement)
      let ahead = try #require(client.live.map { JamSkipEntries($0) })
      #expect(ahead.target == .init(current: "c", previous: "b", next: nil, canAdvance: false))
      #expect(client.skip(ahead.target) == nil)
      #expect(client.skip(ahead.target, previous: true) == true)
      #expect(client.live?.state.current?.id == "b")
      client.send(.pause)
      try await eventually { RoomProtocol.requests.withLock { $0.filter { $0.path.hasSuffix("/command") }.count >= 5 } }
      let requests = RoomProtocol.requests.withLock { $0.filter { $0.path.hasSuffix("/command") } }
      let commands = requests.compactMap { $0.json["command"] as? [String: Any] }
      #expect(commands.compactMap { $0["type"] as? String } == ["pause", "pause", "next", "previous", "pause"])
      #expect(requests.compactMap { $0.json["ifEntryId"] as? String } == ["b", "c"])
    }
  }

  @Test("both halves of a restart target the tapped entry, even as another listener replaces it")
  func restartCurrent() async throws {
    try await withGuest { client in
      let current = try #require(client.live?.currentEntry(for: "song"))
      client.playCurrent(current, restart: true)
      client.playCurrent(current, restart: false)
      try await eventually { RoomProtocol.requests.withLock { $0.filter { $0.path.hasSuffix("/command") }.count == 2 } }
      #expect(client.live?.state.playing == true)
      // Another listener changes the entry before the queued requests run.
      client.playCurrent(current, restart: true)
      let failed = QueueEntry(id: "failed", trackId: "song", durationMs: 9_000, state: .failed)
      let changed = JamSnapshot(version: 13, queueVersion: 4, libraryVersion: 8, serverTime: 0, hostName: "Host",
                                members: [], deviceName: "Room", volume: 1,
                                state: SessionState(current: failed), queue: nil)
      try client.accept(changed, received: Date())
      #expect(changed.currentEntry(for: "song") == nil)
      client.playCurrent(failed, restart: true)
      client.send(.pause)
      try await eventually { RoomProtocol.requests.withLock { $0.filter { $0.path.hasSuffix("/command") }.count >= 3 } }
      let requests = RoomProtocol.requests.withLock { $0.filter { $0.path.hasSuffix("/command") } }
      #expect(requests.compactMap { ($0.json["command"] as? [String: Any])?["type"] as? String } == ["seek", "play", "pause"])
      #expect(requests.compactMap { $0.json["ifEntryId"] as? String } == Array(repeating: current.id, count: 2))
    }
  }

  private func commands() -> [[String: Any]] {
    RoomProtocol.requests.withLock { $0 }.filter { $0.path.hasSuffix("/command") }.map(\.json)
  }

  @Test("taps show at once, stay while the host’s answer is on the way, and are not applied twice")
  func instant() async throws {
    try await withGuest { client in
      RoomProtocol.reply.withLock { $0.version = 15 }
      func entry(_ id: String) -> QueueEntry { QueueEntry(id: id, trackId: id, durationMs: 60_000) }
      func room(_ version: Int, applied: String? = nil, current: String, queue: [String], behind: [String] = [], playing: Bool) -> JamSnapshot {
        JamSnapshot(version: version, queueVersion: version, libraryVersion: 8, serverTime: Date().timeIntervalSince1970 * 1000,
                    hostName: "Host", members: [], deviceName: "Room", outputId: "room-output", volume: 1, appliedCommandId: applied,
                    state: SessionState(current: entry(current), playing: playing),
                    queue: SessionQueue(queue: queue.map(entry), playedInCycle: behind.map(entry)))
      }
      try client.accept(room(13, current: "a", queue: ["b", "c", "d"], playing: false), received: Date())
      client.send(.play())
      #expect(client.live?.state.playing == true)
      client.send(.pause)
      client.send(.setRepeat(.all))
      client.send(.next)
      client.send(.next)
      #expect(client.live?.state.current?.id == "c" && client.live?.state.playing == true && client.live?.state.repeat == .all)
      #expect(client.live?.queue?.playedInCycle.map(\.id) == ["a", "b"])
      // An unrelated change arrives before any of them reached the host.
      try client.accept(room(14, current: "a", queue: ["b", "c", "e"], playing: false), received: Date())
      #expect(client.live?.state.current?.id == "c" && client.live?.queue?.queue.map(\.id) == ["e"])
      try await eventually { commands().count == 5 }
      let ids = commands().compactMap { $0["commandId"] as? String }
      // The snapshot with the first skip beats its reply to the phone.
      try client.accept(room(14, applied: ids[3], current: "b", queue: ["c", "e"], behind: ["a"], playing: true), received: Date())
      #expect(client.live?.state.current?.id == "c")
      try client.accept(room(15, applied: ids[4], current: "c", queue: ["e"], behind: ["a", "b"], playing: true), received: Date())
      #expect(client.live?.state.current?.id == "c" && client.live?.queue?.queue.map(\.id) == ["e"])
      try await Task.sleep(for: .milliseconds(50))
      #expect(client.live?.state.current?.id == "c")
    }
  }

  @Test("a refused edit comes off the screen with its Undo, and says why")
  func refused() async throws {
    try await withGuest { client in
      RoomProtocol.reply.withLock { $0.refusal = "queue_full" }
      let song = TrackSummary(id: RoomProtocol.songID, title: "Sunrise", artistCredit: "June", durationMs: 16_000)
      client.send(.enqueue(tracks: [.init(track: song)], placement: .next), songs: [song])
      let added = try #require(client.live?.queue?.manual.first)
      #expect(client.summary(added)?.title == "Sunrise")
      #expect(client.confirmation == "Playing next" && client.undoID != nil)
      #expect(client.spokenConfirmation == "Playing next. Sunrise")
      try await eventually { client.notice != nil }
      #expect(client.live?.queue?.manual.isEmpty == true)
      #expect(client.confirmation == nil && client.undoID == nil)
      #expect(client.confirmationDetail == nil)
      #expect(client.notice == "The queue is full. Remove a song first.")
      #expect(client.live?.state.current?.id == "playing")
    }
  }

  @Test("a song from the history offers no Undo, and refused, leaves the current one playing")
  func replay() async throws {
    let song = TrackSummary(id: RoomProtocol.songID, title: "Sunrise", artistCredit: "June", durationMs: 16_000)
    try await withGuest { client in
      client.replay(song)
      #expect(client.live?.state.current?.trackId == RoomProtocol.songID)
      #expect(client.undoID == nil && client.confirmation == nil)
      try await eventually { commands().count == 2 }
      #expect(commands().compactMap { ($0["command"] as? [String: Any])?["type"] as? String } == ["enqueue", "playQueueEntry"])
    }
    try await withGuest { client in
      RoomProtocol.reply.withLock { $0.refusal = "queue_full" }
      let before = commands().count
      client.replay(song)
      try await eventually { client.notice != nil }
      #expect(client.live?.state.current?.id == "playing")
      try await Task.sleep(for: .milliseconds(50))
      #expect(commands().count == before + 1)
    }
  }

  @Test("a slider waiting its turn sends only its latest value")
  func coalesced() async throws {
    try await withGuest { client in
      client.send(.play())
      for step in 1...20 { client.volume(Double(step) / 20 * 0.8) }
      #expect(client.live?.volume == 0.8)
      client.seek(1000, ifEntryId: "playing")
      client.seek(4000, ifEntryId: "playing")
      client.send(.pause)
      try await eventually { commands().count == 4 }
      let sent = commands().compactMap { $0["command"] as? [String: Any] }
      #expect(sent.compactMap { $0["type"] as? String } == ["play", "setVolume", "seek", "pause"])
      #expect(sent[1]["value"] as? Double == 0.8 && sent[2]["positionMs"] as? Double == 4000)
    }
  }

  @Test("missing lyrics are an empty state, while missing songs still fail")
  func emptyLyrics() async throws {
    let session = RoomProtocol.session()
    defer { session.invalidateAndCancel() }
    let api = JamAPI(invite(), token: "participant-key", session: session)
    let id = UUID().uuidString
    let result = try await api.lyrics(id, wait: false)
    #expect(result.trackId == id && !result.isSynced && result.plain == nil)
    do {
      _ = try await api.lyrics(id, wait: true)
      Issue.record("Concealed an unrelated server error")
    } catch let failure as JamFailure {
      #expect(failure.code == "track_not_found")
    }
  }

  @Test("new browse routes remain credential-scoped and older servers still use the dedicated album list")
  func browseRoutes() async throws {
    let session = RoomProtocol.session()
    defer { session.invalidateAndCancel() }
    var api = JamAPI(invite(), token: "participant", session: session)
    _ = try await api.library(.albums, sort: .recent, cursor: nil)
    api.supportsLibraryFilters = true
    _ = try await api.library(.albums, sort: .played, cursor: "next")
    let shelves = try await api.homeShelves()
    #expect(shelves.recent.map(\.title) == ["Day"])
    #expect(shelves.playlists.first?.name == "Party" && shelves.mixes.first?.liked == true)
    let genres = try await api.genres()
    let genre = try #require(genres.items.first)
    #expect(genre.albumCount == 2 && genres.nextCursor == "next")
    let cover = try await api.genreCover(genre.name)
    #expect(cover?.id == "art")
    let picks = try await api.recommended(genre.name)
    #expect(picks.map(\.id) == ["pick"])
    _ = try await api.genreAlbums(genre.name, cursor: "next")
    let matches = try await api.libraryMatches("Sun")
    #expect(matches.tracks.map(\.id) == [RoomProtocol.songID])
    let found = try await api.collectionMatches("Sun")
    #expect(found.tracks.map(\.id) == [RoomProtocol.songID])
    let recent = try await api.collectionAlbums(sort: .title, cursor: "after")
    #expect(recent.items.map(\.title) == ["Night"])
    let likes = try await api.artistLikes(RoomProtocol.otherID)
    #expect(likes.items.first?.liked == true && likes.nextCursor == "more")
    let requests = RoomProtocol.requests.withLock { $0 }
    #expect(requests[0].path.hasSuffix("/library/albums") && !requests[0].query.contains("kind="))
    #expect(requests[1].path.hasSuffix("/library/items") && requests[1].query.contains("kind=album"))
    #expect(requests[1].query.contains("sort=played") && requests[1].query.contains("cursor=next"))
    #expect(requests.contains { $0.query.contains("genre=Jazz%20%26%20Blues") })
    #expect(requests.contains { $0.path.hasSuffix("/collection/albums") && $0.query.contains("cursor=after") })
    #expect(requests.allSatisfy { $0.method == "GET" && $0.path.hasPrefix("/api/v1/jam/library/") })
    #expect(requests.allSatisfy { $0.guest == "participant" && $0.authorization == nil })
  }

  @Test("Track Info and Credits decode the host's display rows and optional fields without requiring a file identifier")
  func details() async throws {
    let session = RoomProtocol.session()
    defer { session.invalidateAndCancel() }
    let api = JamAPI(invite(), token: "participant", session: session)
    let song = try await api.trackDetails(RoomProtocol.songID, albumId: RoomProtocol.itemID)
    #expect(song.credits?.first?.artist.name == "June" && song.works?.first?.movementNumber == 2)
    #expect(song.audioSections?.first?.rows == [JamAudioRow(label: "Format", value: "FLAC")])
    let album = try await api.album(RoomProtocol.itemID, wait: false)
    #expect(album.formatLabel == "FLAC")
    #expect(album.formatAccessibilityLabel == "FLAC, lossless")
    let artist = try await api.artist(RoomProtocol.otherID, wait: false)
    #expect(artist.bioUrl == "https://example.org/artist")
    #expect(RoomProtocol.requests.withLock { $0.first?.query } == "albumId=" + RoomProtocol.itemID)
    let legacy = try JSONDecoder().decode(JamTrackDetails.self, from: Data(RoomProtocol.song.utf8))
    #expect(legacy.credits == nil && legacy.audioSections == nil)
  }

  @Test("a malformed catalog identifier cannot steer a guest credential to a different endpoint")
  func malformed() async throws {
    let session = RoomProtocol.session()
    defer { session.invalidateAndCancel() }
    let api = JamAPI(invite(), token: "participant-key", session: session)
    do {
      _ = try await api.artist("../../me", wait: false)
      Issue.record("Accepted a path as an artist id")
    } catch {
      #expect((error as? URLError)?.code == .badURL)
    }
    #expect(RoomProtocol.requests.withLock { $0.isEmpty })
  }

  @Test("shared Search scopes page the guest Library once and never send a query or an account credential")
  func searchLibrary() async throws {
    let session = RoomProtocol.session()
    defer { session.invalidateAndCancel() }
    RoomProtocol.readOnly.withLock { $0 = true }
    let api = JamAPI(invite(), token: "guest", session: session)
    let index = try await JamSearchLibrary.load(api, revision: 9)
    #expect(index.revision == 9)
    #expect(index.matches("mix", scope: .mixes).map(\.id) == ["mix:" + RoomProtocol.mixID, "mix:later"])
    #expect(index.matches("evening", scope: .catalog(.all)).map(\.id) == ["mix:later"])
    #expect(index.matches("party", scope: .playlists).map(\.id) == ["playlist:" + RoomProtocol.playlistID])
    #expect(index.matches("Liked", scope: .playlists).map(\.id) == ["liked"])
    let requests = RoomProtocol.requests.withLock { $0 }
    #expect(requests.map(\.path).sorted() == ["/api/v1/jam/library/mixes", "/api/v1/jam/library/mixes", "/api/v1/jam/library/playlists"])
    #expect(requests.allSatisfy { $0.method == "GET" && $0.guest == "guest" && $0.authorization == nil && !$0.query.contains("q=") })
  }

  @Test("The playlist tab follows edits, reading the pins once and leaving Recently Played in server order")
  func playlistOrder() async throws {
    let session = RoomProtocol.session()
    defer { session.invalidateAndCancel() }
    var api = JamAPI(invite(), token: "guest", session: session)
    api.supportsLibraryFilters = true
    let first = try await api.library(.playlists, sort: .recent, cursor: nil)
    #expect(first.items.map(\.id) == ["liked", "playlist:" + RoomProtocol.playlistID])
    #expect(first.items.first?.pinned == true)
    #expect(first.nextCursor == nil)
    let more = try await api.library(.playlists, sort: .recent, cursor: "later")
    #expect(more.items.map(\.id) == ["playlist:" + RoomProtocol.playlistID])
    _ = try await api.library(.playlists, sort: .played, cursor: nil)
    let requests = RoomProtocol.requests.withLock { $0 }
    #expect(requests.count == 4)
    #expect(requests.prefix(2).contains { $0.path.hasSuffix("/library/items") && $0.query.contains("kind=playlist") })
    #expect(requests.dropFirst(2).first?.query.contains("cursor=later") == true)
    #expect(requests.last?.path.hasSuffix("/library/items") == true && requests.last?.query.contains("sort=played") == true)
  }

  @Test("a guest sees a duplicate skipped after the playlist was checked")
  func skippedSong() async throws {
    let session = RoomProtocol.session()
    defer { session.invalidateAndCancel() }
    let api = JamAPI(invite(), token: "guest", session: session)
    let song = TrackSummary(id: RoomProtocol.songID, title: "Lighthouse", artistCredit: "June")
    let result = try await api.add([song], to: RoomProtocol.playlistID, skipDuplicates: true)
    #expect(result.ok && result.skipped == true)
    let requests = RoomProtocol.requests.withLock { $0 }
    #expect(requests.count == 1)
    #expect(requests.first?.json["skipDuplicates"] as? Bool == true)
  }

  @Test("Library pages, pins, hearts and playlist edits use only the guest routes and preserve duplicate songs")
  func library() async throws {
    let session = RoomProtocol.session()
    defer { session.invalidateAndCancel() }
    let api = JamAPI(invite(), token: "guest", session: session)
    let page = try await api.library(.items, sort: .title, cursor: "x+&")
    #expect(page.items.map(\.id) == ["liked", "playlist:" + RoomProtocol.playlistID, "mix:" + RoomProtocol.mixID, "album:album", "artist:artist"])
    #expect(page.items.first?.pinned == true && page.nextCursor == "second")
    let mix = try await api.mix(RoomProtocol.mixID)
    #expect(mix.summary.liked && !mix.summary.custom)
    #expect(mix.tracks.first?.liked == true)
    let choices = try await api.playlists(cursor: nil)
    #expect(choices.items.first?.editable == true)
    let playlist = try await api.playlist(RoomProtocol.playlistID)
    let rows = try #require(playlist.items)
    var draft = JamPlaylistDraft(rows)
    let dropped = draft.move(RoomProtocol.itemID, after: RoomProtocol.otherID)
    let move = try #require(dropped)
    #expect(move.itemId == RoomProtocol.itemID && move.toIndex == 1)
    #expect(move.anchor.itemId == RoomProtocol.otherID && move.anchor.side == "after")
    #expect(draft.rows.first?.itemId == RoomProtocol.otherID)
    draft.move(RoomProtocol.itemID, after: nil)
    #expect(draft.restores.isEmpty)
    let reversed = draft.move(RoomProtocol.otherID, after: nil)
    let back = try #require(reversed)
    #expect(back.anchor.itemId == RoomProtocol.itemID && back.anchor.side == "before")
    draft.move(RoomProtocol.otherID, after: nil)
    draft.move(RoomProtocol.itemID, after: RoomProtocol.itemID)
    draft.move(RoomProtocol.itemID, after: "gone")
    draft.move("gone", after: RoomProtocol.itemID)
    #expect(draft.restores.count == 1)
    #expect(rows.first?.itemId == RoomProtocol.itemID)
    let tracks = try await api.songs(liked: true, cursor: nil)
    let song = try #require(tracks.items.first)
    #expect(song.liked)
    try await api.like(.track(song), liked: false)
    try await api.like(.track(song), liked: true)
    try await api.pin(page.items[0], pinned: false)
    let created = try await api.createPlaylist(name: "  Party ")
    let legacy = try await api.add([song], to: created.id)
    #expect(legacy.ok && legacy.skipped == nil)
    try await api.move(move, in: created.id)
    let undo = try #require(draft.restores.first)
    try await api.move(undo, in: created.id)
    try await api.remove(move.itemId, from: created.id)
    let requests = RoomProtocol.requests.withLock { $0 }
    #expect(requests.allSatisfy { $0.guest == "guest" && $0.path.hasPrefix("/api/v1/jam/library/") && $0.authorization == nil })
    #expect(requests.first?.query == "cursor=x%2B%26&limit=100&sort=title")
    let writes = requests.filter { $0.method != "GET" }
    try #require(writes.count == 8)
    #expect(writes.map(\.method) == ["DELETE", "PUT", "DELETE", "POST", "POST", "POST", "POST", "DELETE"])
    #expect(writes[0].path.hasSuffix("/likes/track/\(song.id)") && writes[1].body.isEmpty)
    #expect(writes[2].path.hasSuffix("/pins/liked/\(likedSongsId)"))
    #expect(writes[3].json as? [String: String] == ["name": "Party"])
    #expect((writes[4].json["tracks"] as? [[String: String]])?.first == ["trackId": song.id])
    #expect(writes[5].json["itemId"] as? String == move.itemId)
    #expect(writes[5].json["toIndex"] as? Int == 1)
    #expect(writes[5].json["anchor"] as? [String: String] == ["itemId": RoomProtocol.otherID, "side": "after"])
    #expect(writes[5].json["expectedSource"] == nil)
    #expect(writes[6].json["itemId"] as? String == RoomProtocol.otherID)
    #expect(writes[6].json["expectedSource"] as? [String: String] == ["nextId": RoomProtocol.itemID])
    #expect(writes[7].path.hasSuffix("/playlists/\(created.id)/items/\(move.itemId)"))
  }

  @Test("a refused save shows one local retry on all copies and never retries by itself")
  func heartRetry() async throws {
    let session = RoomProtocol.session()
    defer { session.invalidateAndCancel() }
    let suite = UUID().uuidString
    let defaults = UserDefaults(suiteName: suite)!
    defer { defaults.removePersistentDomain(forName: suite) }
    let client = JamClient(invite(), memory: JamMemory(defaults), session: session)
    let loop = Task { await client.follow() }
    defer { loop.cancel() }
    try await eventually { client.canEditLibrary }
    let song = JamSave.track(TrackSummary(id: RoomProtocol.songID, title: "Sunrise", artistCredit: "June", liked: false))
    let hearts = client.heartStore
    var spoken = [String]()
    let listener = hearts.announcements.sink { spoken.append($0) }
    defer { listener.cancel() }
    let button = { hearts.button(song, editable: client.canEditLibrary, library: client.hostLibrary) }
    RoomProtocol.reply.withLock { $0 = (13, "refused") }
    client.toggle(song)
    try await eventually { button().failed }
    #expect(!button().selected && button().tone == "danger" && button().icon == "exclamationmark.circle")
    #expect(button().label == "Couldn’t save “Sunrise” to Host’s Library. Try again.")
    #expect(spoken == [button().label])
    #expect(client.notice == nil && client.canEditLibrary)
    let writes = { RoomProtocol.requests.withLock { $0.filter { $0.path.contains("/library/likes/") } } }
    #expect(writes().count == 1)
    let revision = client.libraryRevision
    RoomProtocol.reply.withLock { $0 = (13, nil) }
    client.toggle(song)
    #expect(button().selected && !button().failed && button().icon == "heart.fill")
    try await eventually { client.libraryRevision > revision }
    #expect(writes().map(\.method) == ["PUT", "PUT"])
    #expect(spoken.count == 1)
  }

  @Test("a stale undo reloads once with inline feedback but a removed guest still leaves the session")
  func playlistConflict() async throws {
    let session = RoomProtocol.session()
    defer { session.invalidateAndCancel() }
    let suite = UUID().uuidString
    let defaults = UserDefaults(suiteName: suite)!
    defer { defaults.removePersistentDomain(forName: suite) }
    let client = JamClient(invite(), memory: JamMemory(defaults), session: session)
    let loop = Task { await client.follow() }
    defer { loop.cancel() }
    try await eventually { client.canEditLibrary }
    let revision = client.libraryRevision
    var failures: [String] = []
    let inline: (Error) -> Void = { failures.append(($0 as? JamFailure)?.code ?? "network") }
    let saved: Void? = await client.editLibrary(onFailure: inline) { _ in
      throw JamFailure(code: "playlist_changed", message: "Changed")
    }
    #expect(saved == nil && client.libraryRevision == revision + 1)
    #expect(client.notice == nil && client.canEditLibrary)
    #expect(failures == ["playlist_changed"])
    let removed: Void? = await client.editLibrary(onFailure: inline) { _ in
      throw JamFailure(code: "jam_removed", message: "Removed")
    }
    #expect(removed == nil && client.ended?.code == "jam_removed")
    #expect(failures == ["playlist_changed"])
  }

  @Test("a last-moment refusal rolls back the shared heart and keeps the queue and playback controls")
  func readOnly() async throws {
    let session = RoomProtocol.session()
    defer { session.invalidateAndCancel() }
    let suite = UUID().uuidString
    let defaults = UserDefaults(suiteName: suite)!
    defer { defaults.removePersistentDomain(forName: suite) }
    let client = JamClient(invite(), memory: JamMemory(defaults), session: session)
    let loop = Task { await client.follow() }
    defer { loop.cancel() }
    try await eventually { client.canEditLibrary }
    let song = JamSave.track(TrackSummary(id: RoomProtocol.songID, title: "Sunrise", artistCredit: "June", liked: true))
    RoomProtocol.readOnly.withLock { $0 = true }
    client.playlistPicker = JamPlaylistPicker(tracks: [])
    client.toggle(song)
    #expect(!client.liked(song))
    client.toggle(song)
    #expect(client.liked(song))
    client.toggle(song)
    #expect(!client.liked(song))
    try await eventually { !client.canEditLibrary && client.liked(song) }
    #expect(client.playlistPicker == nil)
    #expect(client.connected && client.notice != nil)
    client.toggle(song)
    let created = await client.editLibrary { try await $0.createPlaylist(name: "Blocked") }
    #expect(created == nil)
    client.send(.play())
    try await eventually { RoomProtocol.requests.withLock { $0.contains { $0.path.hasSuffix("/command") } } }
    #expect(RoomProtocol.requests.withLock { $0.filter { $0.path.contains("/library/") }.count } == 1)
    var update = try #require(client.live)
    update.allowLibraryEdits = true
    update.libraryVersion = 9
    update.queue = nil
    try client.accept(update, received: Date())
    #expect(client.canEditLibrary && client.live?.queue != nil)
    update.libraryVersion = 8
    update.allowLibraryEdits = false
    try client.accept(update, received: Date())
    #expect(client.canEditLibrary)
    RoomProtocol.readOnly.withLock { $0 = false }
    let revision = client.libraryRevision
    client.toggle(song)
    try await eventually { client.libraryRevision > revision }
    #expect(!client.liked(song))
    update.libraryVersion = 10
    try client.accept(update, received: Date())
    #expect(client.liked(song) && !client.canEditLibrary)
    await client.leave()
    #expect(!client.connected)
  }

  @Test("one guest-only lookup refreshes search and recents without changing the ranking, lyric or credit notes")
  func refreshSearch() async throws {
    let session = RoomProtocol.session()
    defer { session.invalidateAndCancel() }
    RoomProtocol.readOnly.withLock { $0 = true }
    let api = JamAPI(invite(), token: "guest", session: session)
    let song = TrackSummary(id: RoomProtocol.songID, title: "Sunrise", artistCredit: "June")
    let album = AlbumSummary(id: RoomProtocol.playlistID, title: "Day", artistCredit: "June", liked: true)
    let artist = ArtistSummary(id: RoomProtocol.itemID, name: "June")
    let before: [JamResult] = [.track(song, "waiting for sunrise"), .album(album), .artist(artist), .track(song, "June · Composer")]
    let after = try await api.refreshedLikes(before)
    #expect(before.map(\.id) == after.map(\.id))
    guard case .track(let updated, let note) = after[0],
          case .album(let release) = after[1],
          case .artist(let singer) = after[2],
          case .track(let second, let credit) = after[3] else {
      Issue.record("Changed a search row's type")
      return
    }
    #expect(updated.liked && release.liked == false && singer.liked == true && second.liked)
    #expect(note == "waiting for sunrise" && credit == "June · Composer")
    _ = try await api.refreshedLikes(Array(repeating: before[0], count: 501))
    _ = try await api.refreshedLikes([])
    let requests = RoomProtocol.requests.withLock { $0 }
    try #require(requests.count == 3)
    #expect(requests.allSatisfy { $0.guest == "guest" && $0.method == "POST" && $0.path == "/api/v1/jam/library/likes" })
    #expect(requests[0].json["tracks"] as? [String] == [song.id])
    #expect(requests[1].json["albums"] as? [String] == [])
    #expect(requests[2].json["artists"] as? [String] == [])
  }

  @Test("a host heart change wakes cached queue rows without replacing the queue or refreshing on playback ticks")
  func updateQueueHearts() async throws {
    let session = RoomProtocol.session()
    defer { session.invalidateAndCancel() }
    let suite = UUID().uuidString
    let defaults = UserDefaults(suiteName: suite)!
    defer { defaults.removePersistentDomain(forName: suite) }
    let client = JamClient(invite(), memory: JamMemory(defaults), session: session)
    let loop = Task { await client.follow() }
    defer { loop.cancel() }
    try await eventually { client.connected }
    let entry = QueueEntry(id: "row", trackId: "a", durationMs: 2000)
    client.request(entry)
    try await eventually { client.summary(entry) != nil }
    let initial = client.summaryRequest(entry)
    var update = try #require(client.live)
    update.queue = nil
    try client.accept(update, received: Date())
    #expect(client.summaryRequest(entry) == initial)
    update.libraryVersion = 9
    try client.accept(update, received: Date())
    #expect(client.summaryRequest(entry) != initial && client.live?.queue != nil)
    client.request(entry)
    try await eventually { RoomProtocol.requests.withLock { $0.filter { $0.path.hasSuffix("/summaries") }.count } == 2 }
    await client.leave()
  }

  @Test("hydrating upcoming rows and toggling hearts stay inside their focused stores")
  func isolatedStores() async throws {
    let session = RoomProtocol.session()
    defer { session.invalidateAndCancel() }
    let suite = UUID().uuidString
    let defaults = UserDefaults(suiteName: suite)!
    defer { defaults.removePersistentDomain(forName: suite) }
    let client = JamClient(invite(), memory: JamMemory(defaults), session: session)
    let loop = Task { await client.follow() }
    defer { loop.cancel() }
    try await eventually { client.connected }

    var clientChanges = 0
    var trackChanges = 0
    var heartChanges = 0
    let cancellables = [
      client.objectWillChange.sink { clientChanges += 1 },
      client.trackStore.objectWillChange.sink { trackChanges += 1 },
      client.heartStore.objectWillChange.sink { heartChanges += 1 },
    ]
    defer { withExtendedLifetime(cancellables) {} }

    var unchanged = try #require(client.live)
    unchanged.queue = nil
    unchanged.serverTime += 15_000
    try client.accept(unchanged, received: Date())
    #expect(abs(client.serverNow - unchanged.serverTime) < 500)
    #expect(clientChanges == 0)

    let upcoming = QueueEntry(id: "upcoming", trackId: "a", durationMs: 2000)
    client.request(upcoming)
    try await eventually { client.trackStore.summary(upcoming)?.title == "Song" }
    #expect(trackChanges == 1)
    #expect(clientChanges == 0)

    let song = JamSave.track(TrackSummary(id: RoomProtocol.songID, title: "Sunrise", artistCredit: "June", liked: true))
    client.toggle(song)
    #expect(heartChanges == 1)
    #expect(clientChanges == 0)
    #expect(!client.heartStore.liked(song))

    // Hydrating the currently playing entry updates `currentSummary` for the player.
    let current = try #require(client.live?.state.current)
    client.request(current)
    try await eventually { client.currentSummary != nil }
    #expect(client.currentSummary?.id == current.trackId)

    await client.leave()
  }

  @Test("fast requests use the tighter timeout while long-polls and waiting fetches keep the 25s window")
  func requestTimeouts() async throws {
    let session = RoomProtocol.session()
    defer { session.invalidateAndCancel() }
    let api = JamAPI(invite(), token: "guest", session: session)

    _ = try await api.join(resume: nil)
    _ = try await api.command(JamCommand(commandId: "cmd-1", command: .session(.play())))
    try await api.name("Alex")
    try await api.leave()
    _ = try await api.search("sun", scope: .all, offset: 0, wait: false)
    _ = try await api.search("sun", scope: .all, offset: 0, wait: true)
    _ = try await api.album(RoomProtocol.itemID, wait: false)
    _ = try await api.album(RoomProtocol.itemID, wait: true)
    _ = try await api.album(RoomProtocol.itemID, wait: true, maximum: 5_000)
    _ = try await api.artist(RoomProtocol.otherID, wait: false)
    _ = try await api.artist(RoomProtocol.otherID, wait: true)
    _ = try await api.lyrics(RoomProtocol.songID, wait: false)
    _ = try? await api.lyrics(RoomProtocol.songID, wait: true)
    _ = try await api.library(.items, sort: .recent, cursor: nil)
    _ = try await api.artwork(RoomProtocol.itemID, size: 160)

    RoomProtocol.override.withLock {
      $0 = (
        200,
        nil,
        #"{"version":12,"queueVersion":4,"serverTime":500,"hostName":"Host","members":[],"volume":0.5,"state":{"playing":false},"queue":{"manual":[],"queue":[],"autoplayQueue":[]}}"#,
      )
    }
    _ = try await api.snapshot(after: nil, queueVersion: nil, libraryVersion: nil)
    _ = try await api.snapshot(after: 12, queueVersion: 4, libraryVersion: 8)

    let requests = RoomProtocol.requests.withLock { $0 }
    try #require(requests.count == 17)
    let timeouts = requests.map(\.timeout)
    #expect(timeouts == [
      JamAPI.requestTimeout, // /join
      JamAPI.requestTimeout, // /command
      JamAPI.requestTimeout, // /name
      JamAPI.requestTimeout, // /leave
      JamAPI.requestTimeout, // /search (wait: false)
      JamAPI.longPollTimeout, // /search (wait: true)
      JamAPI.requestTimeout, // /albums/:id (wait: false)
      JamAPI.longPollTimeout, // /albums/:id (wait: true, 15s)
      15, // /albums/:id (wait: true, 5s)
      JamAPI.requestTimeout, // /artists/:id (wait: false)
      JamAPI.longPollTimeout, // /artists/:id (wait: true)
      JamAPI.requestTimeout, // /tracks/:id/lyrics (wait: false)
      JamAPI.longPollTimeout, // /tracks/:id/lyrics (wait: true)
      JamAPI.requestTimeout, // /library/items
      JamAPI.requestTimeout, // /api/v1/art/:id/:size
      JamAPI.requestTimeout, // /session (immediate)
      JamAPI.longPollTimeout, // /session (long-poll)
    ])
  }

  @Test("429 responses parse delta-seconds Retry-After onto JamFailure and JamClient honors it")
  func retryAfterParsing() async throws {
    let session = RoomProtocol.session()
    defer { session.invalidateAndCancel() }
    let api = JamAPI(invite(), token: "guest", session: session)

    // Standard JSON 429 with Retry-After header.
    RoomProtocol.override.withLock {
      $0 = (429, ["Retry-After": "42"], #"{"error":{"code":"rate_limited","message":"Too many attempts."}}"#)
    }
    do {
      _ = try await api.command(JamCommand(commandId: "c1", command: .session(.play())))
      Issue.record("Expected rate_limited failure")
    } catch let failure as JamFailure {
      #expect(failure.code == "rate_limited")
      #expect(failure.retryAfter == 42)
      #expect(failure.errorDescription == "Too many requests. Try again in 42 seconds.")
    }

    // Case-insensitive header name and surrounding whitespace, singular second.
    RoomProtocol.override.withLock {
      $0 = (429, ["retry-after": " 1 "], #"{"error":{"code":"rate_limited","message":"Slow down."}}"#)
    }
    do {
      _ = try await api.command(JamCommand(commandId: "c2", command: .session(.play())))
      Issue.record("Expected rate_limited failure")
    } catch let failure as JamFailure {
      #expect(failure.retryAfter == 1)
      #expect(failure.errorDescription == "Too many requests. Try again in 1 second.")
    }

    // Proxy-generated non-JSON 429 still surfaces rate_limited with parsed Retry-After.
    RoomProtocol.override.withLock {
      $0 = (429, ["Retry-After": "15"], "Too Many Requests")
    }
    do {
      _ = try await api.command(JamCommand(commandId: "c3", command: .session(.play())))
      Issue.record("Expected rate_limited failure")
    } catch let failure as JamFailure {
      #expect(failure.code == "rate_limited")
      #expect(failure.retryAfter == 15)
    }

    // Missing or malformed Retry-After leaves retryAfter nil.
    for header in [nil, "", "-5", "1.5", "abc", "Wed, 21 Oct 2015 07:28:00 GMT"] {
      RoomProtocol.override.withLock {
        $0 = (429, header.map { ["Retry-After": $0] }, #"{"error":{"code":"rate_limited","message":"Wait."}}"#)
      }
      do {
        _ = try await api.command(JamCommand(commandId: "c4", command: .session(.play())))
        Issue.record("Expected rate_limited failure")
      } catch let failure as JamFailure {
        #expect(failure.code == "rate_limited")
        #expect(failure.retryAfter == nil, "Header: \(header ?? "<missing>")")
        #expect(failure.errorDescription == "Too many requests. Try again in a moment.")
      }
    }

    // Zero delta-seconds parses as 0 and falls back to generic phrasing.
    RoomProtocol.override.withLock {
      $0 = (429, ["Retry-After": "0"], #"{"error":{"code":"rate_limited","message":"Wait."}}"#)
    }
    do {
      _ = try await api.command(JamCommand(commandId: "c5", command: .session(.play())))
      Issue.record("Expected rate_limited failure")
    } catch let failure as JamFailure {
      #expect(failure.retryAfter == 0)
      #expect(failure.errorDescription == "Too many requests. Try again in a moment.")
    }

    // Non-429 responses ignore Retry-After.
    RoomProtocol.override.withLock {
      $0 = (409, ["Retry-After": "30"], #"{"error":{"code":"queue_full","message":"Full"}}"#)
    }
    do {
      _ = try await api.command(JamCommand(commandId: "c6", command: .session(.play())))
      Issue.record("Expected queue_full failure")
    } catch let failure as JamFailure {
      #expect(failure.code == "queue_full")
      #expect(failure.retryAfter == nil)
    }

    // JamClient.retryDelay honors retryAfter while respecting the fallback floor and ceiling.
    #expect(JamClient.retryDelay(for: URLError(.timedOut), fallback: 2) == 2)
    #expect(JamClient.retryDelay(for: JamFailure(code: "rate_limited", message: "", retryAfter: nil), fallback: 2) == 2)
    #expect(JamClient.retryDelay(for: JamFailure(code: "rate_limited", message: "", retryAfter: 0), fallback: 2) == 2)
    #expect(JamClient.retryDelay(for: JamFailure(code: "rate_limited", message: "", retryAfter: 18), fallback: 2) == 18)
    #expect(JamClient.retryDelay(for: JamFailure(code: "rate_limited", message: "", retryAfter: 900), fallback: 2) == 60)
  }
}
