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
  let body: Data

  init(_ request: URLRequest) {
    path = request.url?.path ?? ""
    query = request.url?.query ?? ""
    method = request.httpMethod ?? ""
    guest = request.value(forHTTPHeaderField: "X-Jam-Token")
    authorization = request.value(forHTTPHeaderField: "Authorization")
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
  private static let snapshot = #"""
    {
      "version":12, "queueVersion":4, "serverTime":500,
      "hostName":"Host", "members":[{"userId":"person","name":"Guest 1"}], "volume":0.5,
      "outputId":"room-output",
      "state":{"playing":false,"current":{"id":"playing","trackId":"song","durationMs":9000,"state":"ready"}},
      "queue":{"manual":[],"queue":[],"autoplayQueue":[]}
    }
    """#

  static func session(remove: Bool = false) -> URLSession {
    requests.withLock { $0.removeAll() }
    removed.withLock { $0 = remove }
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
    case let path where path.hasSuffix("/lyrics"):
      status = 404
      let code = sent.query.isEmpty ? "lyrics_not_found" : "track_not_found"
      json = #"{"error":{"code":"\#(code)","message":"Not found"}}"#
    default:
      json = #"{"ok":true,"version":13}"#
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

  @Test("a resumed participant polls by both versions and stops permanently on removal")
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
    #expect(requests[1].query == "queueVersion=4&version=12")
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
    try await eventually { client.undoID == nil }
    // The host switches output and track before our scheduled edits can run.
    client.volume(0.1)
    client.send(.seek(positionMs: 5500))
    let changed = JamSnapshot(version: 14, queueVersion: 4, serverTime: 1_000, hostName: "Host",
                              members: [], deviceName: "Kitchen", outputId: "kitchen-output", volume: 0.8,
                              state: SessionState(current: row), queue: nil)
    try client.accept(changed, received: Date())
    // A gesture that began on the previous output and ends after the change.
    client.volume(0.25, ifOutputId: "room-output")
    client.seek(3000, ifEntryId: "playing")
    await client.rename("  Sam ")
    client.likes.toggle(.track(try #require(client.summary(row))))
    #expect(client.likes.songs.count == 1)
    await client.leave()
    loop.cancel()
    await loop.value
    #expect(client.live == nil)
    #expect(client.likes.items.isEmpty)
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
}
