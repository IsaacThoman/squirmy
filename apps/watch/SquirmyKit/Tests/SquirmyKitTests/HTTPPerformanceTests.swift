import Foundation
import Synchronization
import Testing
@testable import SquirmyKit

private enum FixtureError: Error { case timedOut }

@MainActor
func waitUntil(_ condition: () async -> Bool) async throws {
  let deadline = ContinuousClock.now + .seconds(4)
  while !(await condition()) {
    if ContinuousClock.now >= deadline { throw FixtureError.timedOut }
    try await Task.sleep(for: .milliseconds(2))
  }
}

/// Each test owns a distinct host and decides when each URLSession request completes.
private final class ControlledRequest: URLProtocol, @unchecked Sendable {
  static let routes = Mutex<[String: HTTPFixture]>([:])
  private let cancelled = Mutex(false)
  var stopped: Bool { cancelled.withLock { $0 } }

  override class func canInit(with request: URLRequest) -> Bool { true }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

  override func startLoading() {
    let fixture = Self.routes.withLock { $0[request.url!.host!] }
    fixture?.record(self)
  }

  override func stopLoading() { cancelled.withLock { $0 = true } }

  func body() throws -> Data {
    if let data = request.httpBody { return data }
    let stream = try #require(request.httpBodyStream)
    stream.open()
    defer { stream.close() }
    var result = Data()
    var buffer = [UInt8](repeating: 0, count: 1024)
    while true {
      let count = stream.read(&buffer, maxLength: buffer.count)
      if count == 0 { return result }
      if count < 0 { throw stream.streamError ?? URLError(.cannotDecodeRawData) }
      result.append(contentsOf: buffer.prefix(count))
    }
  }

  func respond(_ status: Int, _ body: Data = Data(), etag: String? = nil) {
    let headers = etag.map { ["ETag": $0] } ?? [:]
    let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)!
    client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
    if !body.isEmpty { client?.urlProtocol(self, didLoad: body) }
    client?.urlProtocolDidFinishLoading(self)
  }
}

private final class HTTPFixture: @unchecked Sendable {
  let base = URL(string: "https://\(UUID().uuidString.lowercased()).test")!
  private let lock = NSLock()
  private var requests: [ControlledRequest] = []
  func record(_ request: ControlledRequest) { lock.withLock { requests.append(request) } }
  var requestCount: Int { lock.withLock { requests.count } }
  let session: URLSession
  let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)

  init() {
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [ControlledRequest.self]
    session = URLSession(configuration: config)
    ControlledRequest.routes.withLock { $0[base.host!] = self }
  }

  func close() {
    session.invalidateAndCancel()
    ControlledRequest.routes.withLock { $0[base.host!] = nil }
    try? FileManager.default.removeItem(at: directory)
  }

  var cache: ResponseCache {
    ResponseCache(api: APIClient(baseURL: base, token: { nil }, session: session), store: ResponseStore(directory: directory))
  }

  @MainActor func request(_ index: Int, method: String = "GET") async throws -> ControlledRequest {
    func matching() -> [ControlledRequest] { lock.withLock { requests.filter { $0.request.httpMethod == method } } }
    try await waitUntil { matching().count > index }
    return matching()[index]
  }
}

@MainActor
@Suite("HTTP refresh and socket lifecycle")
struct HTTPPerformanceTests {
  @Test func likedSongsPlaybackFollowsCursorsAndStopsAt500DistinctSongs() async throws {
    let http = HTTPFixture()
    defer { http.close() }
    let result = Task { try await http.cache.likedSongsForPlayback() }
    defer { result.cancel() }
    for i in 0..<3 {
      let request = try await http.request(i)
      let query = i == 0 ? "limit=200" : "cursor=page\(i)&limit=200"
      #expect(request.request.url?.query == query)
      #expect(request.request.url?.path == "/api/v1/me/likes/track")
      // The last song from one response is also the first of the next.
      let songs = (0..<200).map { n in
        TrackSummary(id: "t\(199 * i + n)", title: "Song", artistCredit: "Artist", durationMs: 1000)
      }
      request.respond(200, try JSONEncoder().encode(Page(items: songs, nextCursor: "page\(i + 1)")))
    }
    let songs = try await result.value
    #expect(songs.map(\.id) == (0..<500).map { "t\($0)" })
    #expect(http.requestCount == 3)
  }

  @Test func conditionalGETSurvivesRelaunchAndRenewsTheSameBodyFile() async throws {
    let http = HTTPFixture()
    defer { http.close() }
    let endpoint = Endpoint<[String]>("/list")
    let initial = http.cache
    let first = Task { try await initial.fetch(endpoint) }
    let request = try await http.request(0)
    #expect(request.request.value(forHTTPHeaderField: "If-None-Match") == nil)
    request.respond(200, Data(#"["kept"]"#.utf8), etag: #"W/"1""#)
    #expect(try await first.value == ["kept"])
    let file = try #require(FileManager.default.contentsOfDirectory(at: http.directory, includingPropertiesForKeys: nil).first { $0.lastPathComponent.count == 69 })
    func inode() throws -> UInt64 { (try FileManager.default.attributesOfItem(atPath: file.path)[.systemFileNumber] as! NSNumber).uint64Value }
    let original = try inode()
    let cache = http.cache
    await cache.invalidate(prefixes: ["/list"])
    let stream = cache.load(endpoint)
    var items = stream.makeAsyncIterator()
    let stale = try #require(try await items.next())
    #expect(!stale.isFresh)
    let validation = try await http.request(1)
    #expect(validation.request.value(forHTTPHeaderField: "If-None-Match") == #"W/"1""#)
    validation.respond(304, etag: #""2""#)
    let fresh = try #require(try await items.next())
    #expect(fresh.isFresh && fresh.value == stale.value)
    #expect(try inode() == original)
    let restored = try #require(await http.cache.store.get(endpoint.cacheKey))
    #expect(restored.etag == #""2""#)
    #expect(abs(restored.savedAt.timeIntervalSinceNow) < 5)
  }

  @Test func conditionalGETRepairsAnOlderDiskBodyAfterAWriteFailure() async throws {
    let http = HTTPFixture()
    let backup = http.directory.appendingPathExtension("backup")
    defer {
      http.close()
      try? FileManager.default.removeItem(at: backup)
    }
    let endpoint = Endpoint<Int>("/number")
    let cache = http.cache
    let first = Task { try await cache.fetch(endpoint) }
    (try await http.request(0)).respond(200, Data("1".utf8), etag: #""old""#)
    #expect(try await first.value == 1)

    // Make atomic replacement fail, then restore the original body with its original xattr.
    try FileManager.default.moveItem(at: http.directory, to: backup)
    let newer = Task { try await cache.fetch(endpoint) }
    (try await http.request(1)).respond(200, Data("2".utf8), etag: #""new""#)
    #expect(try await newer.value == 2)
    try FileManager.default.moveItem(at: backup, to: http.directory)
    #expect(await http.cache.cached(endpoint)?.value == 1)

    let validation = Task { try await cache.fetch(endpoint) }
    let request = try await http.request(2)
    #expect(request.request.value(forHTTPHeaderField: "If-None-Match") == #""new""#)
    request.respond(304, etag: #""renewed""#)
    #expect(try await validation.value == 2)
    let persisted = try #require(await http.cache.store.get(endpoint.cacheKey))
    #expect(persisted.data == Data("2".utf8))
    #expect(persisted.etag == #""renewed""#)
  }

  @Test func coalescedWaitersCanCancelAndInvalidateIndependently() async throws {
    let http = HTTPFixture()
    defer { http.close() }
    let cache = http.cache
    let endpoint = Endpoint<Int>("/number")
    let first = Task { try await cache.fetch(endpoint) }
    let second = Task { try await cache.fetch(endpoint, pin: true) }
    let request = try await http.request(0)
    try await waitUntil { await cache.store.waiterCount(for: "/number") == 2 }
    first.cancel()
    await #expect(throws: CancellationError.self) { try await first.value }
    #expect(!request.stopped)
    request.respond(200, Data("1".utf8))
    #expect(try await second.value == 1)
    #expect(await cache.store.isPinned("/number"))
    #expect(http.requestCount == 1)

    let obsolete = Task { try await cache.fetch(endpoint) }
    let old = try await http.request(1)
    await cache.invalidate(prefixes: ["/num", "/number"])
    await #expect(throws: CancellationError.self) { try await obsolete.value }
    try await waitUntil { old.stopped }
    let kept = try #require(await cache.store.get("/number"))
    #expect(kept.savedAt == .distantPast)
    let retry = Task { try await cache.fetch(endpoint) }
    (try await http.request(2)).respond(200, Data("2".utf8))
    #expect(try await retry.value == 2)

    let alone = Task { try await cache.fetch(endpoint) }
    let last = try await http.request(3)
    alone.cancel()
    await #expect(throws: CancellationError.self) { try await alone.value }
    try await waitUntil { last.stopped }
  }

  @Test func clearingCachedPagesKeepsDownloadRequestsAndCancelsBrowsing() async throws {
    let http = HTTPFixture()
    defer { http.close() }
    let cache = http.cache
    let download = Task { try await cache.fetch(Endpoint<Int>("/album"), pin: true) }
    let album = try await http.request(0)
    let browsing = Task { try await cache.fetch(Endpoint<Int>("/home")) }
    let home = try await http.request(1)
    await cache.store.clearUnpinned()
    await #expect(throws: CancellationError.self) { try await browsing.value }
    try await waitUntil { home.stopped }
    #expect(!album.stopped)
    if !album.stopped { album.respond(200, Data("42".utf8)) }
    #expect(try await download.value == 42)
    #expect(await cache.store.isPinned("/album"))
  }

  @Test func enforcesByteBudgetsOnReplacementAndOnDiskWithoutAnExplicitPrune() async {
    let http = HTTPFixture()
    defer { http.close() }
    let store = ResponseStore(directory: http.directory, diskLimit: 100, memoryByteLimit: 32)
    await store.put("pin", Data(repeating: 1, count: 25), pin: true)
    let metadataBytes = await store.size() - 25
    await store.put("old", Data(repeating: 2, count: 25))
    #expect(await store.memoryBytes == 25)
    await store.invalidate(prefixes: ["old"])
    await store.put("new", Data(repeating: 3, count: 60))
    #expect(await store.get("old") == nil)
    #expect(await store.size() == metadataBytes + 85)
    #expect(await store.get("pin") != nil)
    #expect(await store.memoryBytes <= 32)
    await store.put("new", Data(repeating: 4, count: 10))
    #expect(await store.size() == metadataBytes + 35)
    #expect(await ResponseStore(directory: http.directory).size() == metadataBytes + 35)
    await store.remove("pin")
    #expect(await store.prune() == 10)
    #expect(await ResponseStore(directory: http.directory).size() == store.size())
  }

  @Test func socketSuspendsOfflineAndCancelsSupersededReadsAndWrites() async throws {
    let http = HTTPFixture()
    defer { http.close() }
    let clock = TestClock()
    let socket = SocketClient(baseURL: http.base, token: { "token" }, urlSession: http.session, scheduler: clock)
    defer { socket.stop() }
    socket.setNetworkAvailable(false)
    socket.start()
    #expect(socket.status == .waiting)
    await clock.advance(60_000)
    #expect(http.requestCount == 0)
    socket.setNetworkAvailable(true)
    let cancelledOpen = try await http.request(0)
    socket.setNetworkAvailable(false)
    try await waitUntil { cancelledOpen.stopped }
    socket.setNetworkAvailable(true)
    let open = try await http.request(1)
    open.respond(200, Data(#"0{"sid":"sid1","pingInterval":500,"pingTimeout":500}"#.utf8))
    let post = try await http.request(0, method: "POST")
    let poll = try await http.request(2)
    poll.respond(200, Data("40".utf8))
    let heldPoll = try await http.request(3)
    var ack: TransportError?
    socket.request("command", true, timeoutMs: 5000) {
      if case .failure(let error) = $0 { ack = error }
    }
    clock.elapseWhileSuspended(3000)
    socket.reconnectNow()
    #expect(ack == .disconnected)
    #expect(socket.status == .connecting)
    try await waitUntil { post.stopped && heldPoll.stopped }
    let reconnect = try await http.request(4)
    socket.stop()
    try await waitUntil { reconnect.stopped }
    socket.setNetworkAvailable(false)
    socket.setNetworkAvailable(true)
    #expect(socket.status == .stopped)
  }

  @Test func drainsTheSocketOutboxInOrderAcrossPayloadBoundaries() async throws {
    let http = HTTPFixture()
    defer { http.close() }
    let socket = SocketClient(baseURL: http.base, token: { "t" }, urlSession: http.session)
    defer { socket.stop() }
    socket.start()
    (try await http.request(0)).respond(200, Data(#"0{"sid":"s","pingInterval":25000,"pingTimeout":20000,"maxPayload":128}"#.utf8))
    let connecting = try await http.request(0, method: "POST")
    (try await http.request(1)).respond(200, Data("40".utf8))
    try await waitUntil { socket.isConnected }
    for i in 0..<140 { socket.emit("n", i) }
    connecting.respond(200)
    var received: [Int] = []
    var index = 1
    while received.count < 140 {
      let post = try await http.request(index, method: "POST")
      let data = try post.body()
      #expect(data.count <= 128)
      for packet in EnginePacket.decodePayload(data) {
        guard case .message(.event("n", let json, _)) = packet else { Issue.record("Unexpected packet"); return }
        received.append(try SocketArguments(json: json, offset: 1).decode(Int.self))
      }
      post.respond(200)
      index += 1
    }
    #expect(received == Array(0..<140))
  }

  @Test func serialDecoderPreservesAnAckFollowedByALargeQueueEvent() async throws {
    let queue = SessionQueue(queue: (0..<2000).map { QueueEntry(id: "e\($0)", trackId: "t\($0)", durationMs: 1000) })
    let update = QueueUpdate(version: 5, queueVersion: 1, queue: queue)
    let event = try SocketPacket.encodeEvent("session:queue", update, ackId: nil)
    let payload = EnginePacket.encodePayload([Data(#"437[{"ok":true,"version":5}]"#.utf8), event])
    let packets = await SocketDecoder().decode(payload, requests: [7: "session:command"])
    #expect(try packets[0].arguments?.decode(CommandAck.self) == .ok(version: 5))
    #expect(try packets[1].arguments?.decode(QueueUpdate.self).queue == queue)
    let escaped = try SocketPacket.encodeEvent("a\"b", ["payload": "quoted\""], ackId: nil)
    guard case .message(.event(let name, let data, nil)) = EnginePacket.decode(escaped) else { Issue.record("Missing event"); return }
    #expect(name == "a\"b")
    #expect(try SocketArguments(json: data, offset: 1).decode([String: String].self)["payload"] == "quoted\"")
  }
}
