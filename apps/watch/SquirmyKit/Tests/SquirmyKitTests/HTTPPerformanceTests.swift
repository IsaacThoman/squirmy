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

  func fail(_ error: Error) {
    client?.urlProtocol(self, didFailWithError: error)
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
  private func heartChanges(trackId: String = "t0", liked: Bool = true) throws -> EntityChanges {
    let json = #"{"changes":[{"kind":"patch","entity":"track","id":"\#(trackId)","fields":{"liked":\#(liked),"inLibrary":\#(liked)}}]}"#
    return try JSONDecoder().decode(EntityChanges.self, from: Data(json.utf8))
  }

  private func heartInvalidation() throws -> Invalidation {
    let json = #"{"keys":[["likes"],["library"],["home"]]}"#
    return try JSONDecoder().decode(Invalidation.self, from: Data(json.utf8))
  }

  /// Real heart notifications from `userdata/changes.ts` (`cache.apply` then `cache.invalidate`),
  /// optionally preceded by a Watch-initiated local prefix invalidation (`AppModel.setLiked`).
  private func heartNotifications(
    on cache: ResponseCache,
    trackId: String = "t0",
    liked: Bool = true,
    watchInitiated: Bool = false
  ) throws -> [@MainActor () async -> Void] {
    let changes = try heartChanges(trackId: trackId, liked: liked)
    let invalidation = try heartInvalidation()
    var steps: [@MainActor () async -> Void] = []
    if watchInitiated {
      steps.append {
        await cache.invalidate(prefixes: ["/me/likes/track", "/library/", "/home"] + cachePrefixes(forEntity: "track", id: trackId))
      }
    }
    steps.append { await cache.apply(changes) }
    steps.append { await cache.invalidate(invalidation) }
    return steps
  }

  @discardableResult
  private func interruptRequests(
    _ http: HTTPFixture,
    startingAt firstIndex: Int,
    with invalidations: [@MainActor () async -> Void]
  ) async throws -> Int {
    var index = firstIndex
    for invalidate in invalidations {
      let request = try await http.request(index)
      await invalidate()
      try await waitUntil { request.stopped }
      index += 1
    }
    return index
  }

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

  @Test func likedSongsPlaybackCaps550SongsAcrossOverlappingAndRepeatedCursors() async throws {
    let http = HTTPFixture()
    defer { http.close() }
    let result = Task { try await http.cache.likedSongsForPlayback(keepPartial: { !$0.isEmpty }) }
    defer { result.cancel() }
    let pages: [(Range<Int>, String?)] = [
      (0..<200, "c1"),
      (190..<390, "c2"), // 10 overlapping songs from page 1
      (380..<550, "c3"), // 10 overlapping songs from page 2, 550 distinct songs total
    ]
    for (i, (range, next)) in pages.enumerated() {
      let request = try await http.request(i)
      let expectedQuery = i == 0 ? "limit=200" : "cursor=c\(i)&limit=200"
      #expect(request.request.url?.query == expectedQuery)
      let items = range.map { TrackSummary(id: "t\($0)", title: "Song \($0)", artistCredit: "Artist", durationMs: 1000) }
      request.respond(200, try JSONEncoder().encode(Page(items: items, nextCursor: next)))
    }
    let songs = try await result.value
    #expect(songs.map(\.id) == (0..<500).map { "t\($0)" })
    #expect(http.requestCount == 3)

    // A repeated cursor stops instead of looping on a third page.
    let repeatHttp = HTTPFixture()
    defer { repeatHttp.close() }
    let repeated = Task { try await repeatHttp.cache.likedSongsForPlayback(keepPartial: { !$0.isEmpty }) }
    defer { repeated.cancel() }
    let first = try await repeatHttp.request(0)
    first.respond(200, try JSONEncoder().encode(Page(
      items: (0..<200).map { TrackSummary(id: "r\($0)", title: "Song", artistCredit: "Artist", durationMs: 1000) },
      nextCursor: "loop"
    )))
    let second = try await repeatHttp.request(1)
    #expect(second.request.url?.query == "cursor=loop&limit=200")
    second.respond(200, try JSONEncoder().encode(Page(
      items: (200..<250).map { TrackSummary(id: "r\($0)", title: "Song", artistCredit: "Artist", durationMs: 1000) },
      nextCursor: "loop"
    )))
    #expect(try await repeated.value.map(\.id) == (0..<250).map { "r\($0)" })
    #expect(repeatHttp.requestCount == 2)
  }

  @Test func likedSongsPlaybackKeepsPlayablePartialPagesOnLaterPageFailure() async throws {
    let playable: @Sendable ([TrackSummary]) async -> Bool = { songs in songs.contains { $0.availability == .server } }
    let firstPage = (0..<200).map { TrackSummary(id: "t\($0)", title: "Song \($0)", artistCredit: "Artist", durationMs: 1000) }
    let secondPage = (200..<400).map { TrackSummary(id: "t\($0)", title: "Song \($0)", artistCredit: "Artist", durationMs: 1000) }

    // Page 2 HTTP 500 keeps a playable page 1 when partial results are allowed, and throws otherwise.
    let http = HTTPFixture()
    defer { http.close() }
    let cache = http.cache
    let partial = Task { try await cache.likedSongsForPlayback(keepPartial: playable) }
    defer { partial.cancel() }
    (try await http.request(0)).respond(200, try JSONEncoder().encode(Page(items: firstPage, nextCursor: "page1")))
    (try await http.request(1)).respond(500)
    #expect(try await partial.value.map(\.id) == firstPage.map(\.id))

    // Without keepPartial, non-intent callers still observe the page 2 failure (page 1 is cached fresh).
    let strict = Task { try await cache.likedSongsForPlayback() }
    defer { strict.cancel() }
    (try await http.request(2)).respond(500)
    await #expect(throws: APIError.self) { try await strict.value }

    // Page 3 network failure keeps pages 1 and 2 (400 songs).
    let page3Http = HTTPFixture()
    defer { page3Http.close() }
    let partialTwoPages = Task { try await page3Http.cache.likedSongsForPlayback(keepPartial: playable) }
    defer { partialTwoPages.cancel() }
    (try await page3Http.request(0)).respond(200, try JSONEncoder().encode(Page(items: firstPage, nextCursor: "page1")))
    (try await page3Http.request(1)).respond(200, try JSONEncoder().encode(Page(items: secondPage, nextCursor: "page2")))
    (try await page3Http.request(2)).fail(URLError(.notConnectedToInternet))
    #expect(try await partialTwoPages.value.map(\.id) == (firstPage + secondPage).map(\.id))

    // An unplayable first page does not mask a page 2 server failure.
    let unplayableHttp = HTTPFixture()
    defer { unplayableHttp.close() }
    let unplayableFirst = (0..<200).map { TrackSummary(id: "u\($0)", title: "Gray", artistCredit: "Artist", durationMs: 1000, availability: .none) }
    let unplayableResult = Task { try await unplayableHttp.cache.likedSongsForPlayback(keepPartial: playable) }
    defer { unplayableResult.cancel() }
    (try await unplayableHttp.request(0)).respond(200, try JSONEncoder().encode(Page(items: unplayableFirst, nextCursor: "page1")))
    (try await unplayableHttp.request(1)).respond(500)
    await #expect(throws: APIError.self) { try await unplayableResult.value }

    // A page 1 failure with no cache always throws.
    let failFirstHttp = HTTPFixture()
    defer { failFirstHttp.close() }
    let failFirst = Task { try await failFirstHttp.cache.likedSongsForPlayback(keepPartial: playable) }
    defer { failFirst.cancel() }
    (try await failFirstHttp.request(0)).respond(500)
    await #expect(throws: APIError.self) { try await failFirst.value }
  }

  @Test func likedSongsPlaybackNeverSwallowsAuthErrorsOnLaterOrStalePages() async throws {
    let http = HTTPFixture()
    defer { http.close() }
    let cache = http.cache
    let firstPage = (0..<200).map { TrackSummary(id: "t\($0)", title: "Song", artistCredit: "Artist", durationMs: 1000) }
    let unauthorizedBody = Data(#"{"error":{"code":"unauthorized","message":"Signed out"}}"#.utf8)

    // Page 2 returning 401 must throw even when page 1 succeeded and keepPartial is enabled.
    let page2Auth = Task { try await cache.likedSongsForPlayback(keepPartial: { !$0.isEmpty }) }
    defer { page2Auth.cancel() }
    (try await http.request(0)).respond(200, try JSONEncoder().encode(Page(items: firstPage, nextCursor: "page1")))
    (try await http.request(1)).respond(401, unauthorizedBody)
    do {
      _ = try await page2Auth.value
      Issue.record("Expected 401 on page 2 to throw")
    } catch {
      #expect(error.asAPIError.isUnauthorized)
    }

    // A stale cached page 1 must not mask a 401 from its refresh.
    await cache.invalidate(prefixes: ["/me/likes/"])
    let staleAuth = Task { try await cache.likedSongsForPlayback(keepPartial: { !$0.isEmpty }) }
    defer { staleAuth.cancel() }
    (try await http.request(2)).respond(401, unauthorizedBody)
    do {
      _ = try await staleAuth.value
      Issue.record("Expected 401 on stale page 1 refresh to throw")
    } catch {
      #expect(error.asAPIError.isUnauthorized)
    }
  }

  @Test func likedSongsPlaybackRejectsPartialAndStaleResultsAfterCancellation() async throws {
    let http = HTTPFixture()
    defer { http.close() }
    let cache = http.cache
    let firstPage = (0..<200).map { TrackSummary(id: "t\($0)", title: "Song", artistCredit: "Artist", durationMs: 1000) }

    // Cancelling while page 2 is in flight must throw CancellationError, not return page 1.
    let page2Cancel = Task { try await cache.likedSongsForPlayback(keepPartial: { !$0.isEmpty }) }
    (try await http.request(0)).respond(200, try JSONEncoder().encode(Page(items: firstPage, nextCursor: "page1")))
    let page2Request = try await http.request(1)
    page2Cancel.cancel()
    await #expect(throws: CancellationError.self) { try await page2Cancel.value }
    try await waitUntil { page2Request.stopped }

    // Cancelling a stale page 1 refresh must throw CancellationError, not return stale cache.
    await cache.invalidate(prefixes: ["/me/likes/"])
    let staleCancel = Task { try await cache.likedSongsForPlayback(keepPartial: { !$0.isEmpty }) }
    let refreshRequest = try await http.request(2)
    staleCancel.cancel()
    await #expect(throws: CancellationError.self) { try await staleCancel.value }
    try await waitUntil { refreshRequest.stopped }

    // A task already cancelled before starting throws without accepting a fresh cached page.
    let fresh = Task { try await cache.likedSongsForPlayback() }
    (try await http.request(3)).respond(200, try JSONEncoder().encode(Page(items: firstPage, nextCursor: nil)))
    #expect(try await fresh.value.count == 200)
    let requestCountBefore = http.requestCount
    let preCancelled = Task {
      try? await Task.sleep(for: .seconds(10))
      return try await cache.likedSongsForPlayback(keepPartial: { !$0.isEmpty })
    }
    preCancelled.cancel()
    await #expect(throws: CancellationError.self) { try await preCancelled.value }
    #expect(http.requestCount == requestCountBefore)
  }

  @Test func likedSongsPlaybackRecoversFromStalePage1InvalidationWhilePreservingFetchContract() async throws {
    let http = HTTPFixture()
    defer { http.close() }
    let cache = http.cache
    let originalPage = (0..<200).map { TrackSummary(id: "old\($0)", title: "Old \($0)", artistCredit: "Artist", durationMs: 1000) }
    let updatedPage = (0..<200).map { TrackSummary(id: "new\($0)", title: "New \($0)", artistCredit: "Artist", durationMs: 1000) }
    let unauthorizedBody = Data(#"{"error":{"code":"unauthorized","message":"Signed out"}}"#.utf8)

    // Seed page 1 in cache, then make it stale.
    let seed = Task { try await cache.likedSongsForPlayback() }
    (try await http.request(0)).respond(200, try JSONEncoder().encode(Page(items: originalPage, nextCursor: nil)))
    #expect(try await seed.value.map(\.id) == originalPage.map(\.id))
    await cache.invalidate(prefixes: ["/me/likes/"])

    // Single invalidation during stale page 1 refresh: coalesced cache.fetch still throws
    // CancellationError, while non-intent likedSongsForPlayback retries and gets the updated page.
    let rawFetch = Task { try await cache.fetch(.likedTracks(cursor: nil)) }
    let nonIntent = Task { try await cache.likedSongsForPlayback() }
    defer { nonIntent.cancel() }
    let attempt0 = try await http.request(1)
    try await waitUntil { await cache.store.waiterCount(for: Endpoint<Page<TrackSummary>>.likedTracks(cursor: nil).cacheKey) == 2 }
    await cache.invalidate(prefixes: ["/me/likes/"])
    await #expect(throws: CancellationError.self) { try await rawFetch.value }
    try await waitUntil { attempt0.stopped }
    (try await http.request(2)).respond(200, try JSONEncoder().encode(Page(items: updatedPage, nextCursor: nil)))
    #expect(try await nonIntent.value.map(\.id) == updatedPage.map(\.id))

    // Repeated invalidations (storm: 4 notifications exhaust the 3-retry budget) fall back to the kept stale page.
    await cache.invalidate(prefixes: ["/me/likes/"])
    let storm = Task { try await cache.likedSongsForPlayback() }
    defer { storm.cancel() }
    let afterStorm = try await interruptRequests(
      http,
      startingAt: 3,
      with: try heartNotifications(on: cache) + heartNotifications(on: cache)
    )
    #expect(try await storm.value.map(\.id) == updatedPage.map(\.id))
    #expect(http.requestCount == afterStorm)

    // Retry failing with 500 falls back to the kept stale page.
    await cache.invalidate(prefixes: ["/me/likes/"])
    let retryServerError = Task { try await cache.likedSongsForPlayback() }
    defer { retryServerError.cancel() }
    let errNext = try await interruptRequests(http, startingAt: afterStorm, with: [{ await cache.invalidate(prefixes: ["/me/likes/"]) }])
    (try await http.request(errNext)).respond(500)
    #expect(try await retryServerError.value.map(\.id) == updatedPage.map(\.id))

    // Retry returning 401 must throw unauthorized, never falling back to stale cache.
    await cache.invalidate(prefixes: ["/me/likes/"])
    let retryAuth = Task { try await cache.likedSongsForPlayback() }
    defer { retryAuth.cancel() }
    let authNext = try await interruptRequests(http, startingAt: errNext + 1, with: try heartNotifications(on: cache))
    (try await http.request(authNext)).respond(401, unauthorizedBody)
    do {
      _ = try await retryAuth.value
      Issue.record("Expected 401 on invalidation retry to throw")
    } catch {
      #expect(error.asAPIError.isUnauthorized)
    }

    // True caller cancellation during invalidation retry must throw CancellationError.
    await cache.invalidate(prefixes: ["/me/likes/"])
    let retryCancel = Task { try await cache.likedSongsForPlayback() }
    let cancelNext = try await interruptRequests(http, startingAt: authNext + 1, with: try heartNotifications(on: cache))
    let cancelReq = try await http.request(cancelNext)
    retryCancel.cancel()
    await #expect(throws: CancellationError.self) { try await retryCancel.value }
    try await waitUntil { cancelReq.stopped }

    // Cold (uncached) page 1 recovers on a single invalidation, and throws APIError (not CancellationError) on exhausted invalidations.
    let coldHttp = HTTPFixture()
    defer { coldHttp.close() }
    let coldCache = coldHttp.cache
    let coldRecover = Task { try await coldCache.likedSongsForPlayback() }
    defer { coldRecover.cancel() }
    let coldNext = try await interruptRequests(coldHttp, startingAt: 0, with: [{ await coldCache.invalidate(prefixes: ["/me/likes/"]) }])
    (try await coldHttp.request(coldNext)).respond(200, try JSONEncoder().encode(Page(items: originalPage, nextCursor: nil)))
    #expect(try await coldRecover.value.map(\.id) == originalPage.map(\.id))

    let coldStormHttp = HTTPFixture()
    defer { coldStormHttp.close() }
    let coldStormCache = coldStormHttp.cache
    let coldStorm = Task { try await coldStormCache.likedSongsForPlayback() }
    defer { coldStorm.cancel() }
    _ = try await interruptRequests(
      coldStormHttp,
      startingAt: 0,
      with: try heartNotifications(on: coldStormCache) + heartNotifications(on: coldStormCache)
    )
    await #expect(throws: APIError.self) { try await coldStorm.value }
    #expect(coldStormHttp.requestCount == 4)
  }

  @Test func likedSongsPlaybackHandlesPage2InvalidationWithoutDiscardingPlayablePage1() async throws {
    let firstPage = (0..<200).map { TrackSummary(id: "t\($0)", title: "Song \($0)", artistCredit: "Artist", durationMs: 1000) }
    let secondPage = (200..<400).map { TrackSummary(id: "t\($0)", title: "Song \($0)", artistCredit: "Artist", durationMs: 1000) }
    let unplayableFirst = (0..<200).map { TrackSummary(id: "u\($0)", title: "Gray", artistCredit: "Artist", durationMs: 1000, availability: .none) }
    let unauthorizedBody = Data(#"{"error":{"code":"unauthorized","message":"Signed out"}}"#.utf8)

    // Single invalidation during page 2 retries and returns both pages for non-intent callers.
    let retryHttp = HTTPFixture()
    defer { retryHttp.close() }
    let retryCache = retryHttp.cache
    let retryTask = Task { try await retryCache.likedSongsForPlayback() }
    defer { retryTask.cancel() }
    (try await retryHttp.request(0)).respond(200, try JSONEncoder().encode(Page(items: firstPage, nextCursor: "page1")))
    let p2First = try await retryHttp.request(1)
    await retryCache.invalidate(prefixes: ["/me/likes/"])
    try await waitUntil { p2First.stopped }
    (try await retryHttp.request(2)).respond(200, try JSONEncoder().encode(Page(items: secondPage, nextCursor: nil)))
    #expect(try await retryTask.value.map(\.id) == (firstPage + secondPage).map(\.id))

    // Exhausted invalidations (4 notifications) on page 2 preserve playable page 1 for Siri keepPartial.
    let stormHttp = HTTPFixture()
    defer { stormHttp.close() }
    let stormCache = stormHttp.cache
    let stormTask = Task { try await stormCache.likedSongsForPlayback(keepPartial: { songs in songs.contains { $0.availability == .server } }) }
    defer { stormTask.cancel() }
    (try await stormHttp.request(0)).respond(200, try JSONEncoder().encode(Page(items: firstPage, nextCursor: "page1")))
    _ = try await interruptRequests(
      stormHttp,
      startingAt: 1,
      with: try heartNotifications(on: stormCache) + heartNotifications(on: stormCache)
    )
    #expect(try await stormTask.value.map(\.id) == firstPage.map(\.id))
    #expect(stormHttp.requestCount == 5)

    // Exhausted invalidations on page 2 with an unplayable page 1 must still throw.
    let unplayableHttp = HTTPFixture()
    defer { unplayableHttp.close() }
    let unplayableCache = unplayableHttp.cache
    let unplayableTask = Task { try await unplayableCache.likedSongsForPlayback(keepPartial: { songs in songs.contains { $0.availability == .server } }) }
    defer { unplayableTask.cancel() }
    (try await unplayableHttp.request(0)).respond(200, try JSONEncoder().encode(Page(items: unplayableFirst, nextCursor: "page1")))
    _ = try await interruptRequests(
      unplayableHttp,
      startingAt: 1,
      with: try heartNotifications(on: unplayableCache) + heartNotifications(on: unplayableCache)
    )
    await #expect(throws: APIError.self) { try await unplayableTask.value }
    #expect(unplayableHttp.requestCount == 5)

    // Page 2 invalidation whose retry returns 401 must throw unauthorized, never return page 1.
    let authHttp = HTTPFixture()
    defer { authHttp.close() }
    let authCache = authHttp.cache
    let authTask = Task { try await authCache.likedSongsForPlayback(keepPartial: { !$0.isEmpty }) }
    defer { authTask.cancel() }
    (try await authHttp.request(0)).respond(200, try JSONEncoder().encode(Page(items: firstPage, nextCursor: "page1")))
    let authNext = try await interruptRequests(authHttp, startingAt: 1, with: try heartNotifications(on: authCache))
    (try await authHttp.request(authNext)).respond(401, unauthorizedBody)
    do {
      _ = try await authTask.value
      Issue.record("Expected 401 on page 2 invalidation retry to throw")
    } catch {
      #expect(error.asAPIError.isUnauthorized)
    }

    // True caller cancellation during page 2 invalidation retry must throw CancellationError.
    let cancelHttp = HTTPFixture()
    defer { cancelHttp.close() }
    let cancelCache = cancelHttp.cache
    let cancelTask = Task { try await cancelCache.likedSongsForPlayback(keepPartial: { !$0.isEmpty }) }
    (try await cancelHttp.request(0)).respond(200, try JSONEncoder().encode(Page(items: firstPage, nextCursor: "page1")))
    let cancelNext = try await interruptRequests(cancelHttp, startingAt: 1, with: try heartNotifications(on: cancelCache))
    let c1 = try await cancelHttp.request(cancelNext)
    cancelTask.cancel()
    await #expect(throws: CancellationError.self) { try await cancelTask.value }
    try await waitUntil { c1.stopped }

    // Non-intent (keepPartial: nil) exhausted invalidations on page 2 throw APIError instead of silent cancellation.
    let strictStormHttp = HTTPFixture()
    defer { strictStormHttp.close() }
    let strictStormCache = strictStormHttp.cache
    let strictStorm = Task { try await strictStormCache.likedSongsForPlayback() }
    defer { strictStorm.cancel() }
    (try await strictStormHttp.request(0)).respond(200, try JSONEncoder().encode(Page(items: firstPage, nextCursor: "page1")))
    _ = try await interruptRequests(
      strictStormHttp,
      startingAt: 1,
      with: try heartNotifications(on: strictStormCache) + heartNotifications(on: strictStormCache)
    )
    await #expect(throws: APIError.self) { try await strictStorm.value }
    #expect(strictStormHttp.requestCount == 5)
  }

  @Test func clearBetweenLookupAndRefreshCannotRepopulateLikedSongs() async throws {
    let http = HTTPFixture()
    defer { http.close() }
    let cache = http.cache
    let endpoint = Endpoint<Page<TrackSummary>>.likedTracks(cursor: nil)
    let generation = await cache.store.clearGeneration
    await cache.store.clear()

    let finished = Mutex(false)
    let late = Task {
      defer { finished.withLock { $0 = true } }
      return try await cache.store.refresh(endpoint, api: cache.api, pin: false, playbackGeneration: generation)
    }
    defer { late.cancel() }
    try await waitUntil { finished.withLock { $0 } || http.requestCount > 0 }
    try #require(http.requestCount == 0)
    await #expect(throws: CancellationError.self) { try await late.value }
    #expect(await cache.store.get(endpoint.cacheKey) == nil)
  }

  @Test func likedSongsPlaybackNeverServesWipedCacheOrPartialPagesAfterStoreClear() async throws {
    let firstPage = (0..<200).map { TrackSummary(id: "t\($0)", title: "Song \($0)", artistCredit: "Artist", durationMs: 1000) }

    // store.clear() during stale page 1 refresh must throw CancellationError without retrying or returning wiped cache.
    let staleHttp = HTTPFixture()
    defer { staleHttp.close() }
    let staleCache = staleHttp.cache
    let seed = Task { try await staleCache.likedSongsForPlayback() }
    (try await staleHttp.request(0)).respond(200, try JSONEncoder().encode(Page(items: firstPage, nextCursor: nil)))
    #expect(try await seed.value.count == 200)
    await staleCache.invalidate(prefixes: ["/me/likes/"])

    let clearedStale = Task { try await staleCache.likedSongsForPlayback(keepPartial: { !$0.isEmpty }) }
    let staleReq = try await staleHttp.request(1)
    await staleCache.store.clear()
    await #expect(throws: CancellationError.self) { try await clearedStale.value }
    try await waitUntil { staleReq.stopped }
    #expect(staleHttp.requestCount == 2)

    // store.clear() during page 2 must throw CancellationError without returning page 1 or retrying.
    let page2Http = HTTPFixture()
    defer { page2Http.close() }
    let page2Cache = page2Http.cache
    let clearedPage2 = Task { try await page2Cache.likedSongsForPlayback(keepPartial: { !$0.isEmpty }) }
    (try await page2Http.request(0)).respond(200, try JSONEncoder().encode(Page(items: firstPage, nextCursor: "page1")))
    let page2Req = try await page2Http.request(1)
    await page2Cache.store.clear()
    await #expect(throws: CancellationError.self) { try await clearedPage2.value }
    try await waitUntil { page2Req.stopped }
    #expect(page2Http.requestCount == 2)

    // store.clear() during an invalidation retry must throw CancellationError without serving wiped cache.
    let retryClearHttp = HTTPFixture()
    defer { retryClearHttp.close() }
    let retryClearCache = retryClearHttp.cache
    let seed2 = Task { try await retryClearCache.likedSongsForPlayback() }
    (try await retryClearHttp.request(0)).respond(200, try JSONEncoder().encode(Page(items: firstPage, nextCursor: nil)))
    #expect(try await seed2.value.count == 200)
    await retryClearCache.invalidate(prefixes: ["/me/likes/"])
    let clearedDuringRetry = Task { try await retryClearCache.likedSongsForPlayback() }
    let r0 = try await retryClearHttp.request(1)
    await retryClearCache.invalidate(prefixes: ["/me/likes/"])
    try await waitUntil { r0.stopped }
    let r1 = try await retryClearHttp.request(2)
    await retryClearCache.store.clear()
    await #expect(throws: CancellationError.self) { try await clearedDuringRetry.value }
    try await waitUntil { r1.stopped }
    #expect(retryClearHttp.requestCount == 3)

    // store.clearUnpinned() during stale unpinned page 1 refresh must throw CancellationError without serving wiped cache.
    let unpinnedHttp = HTTPFixture()
    defer { unpinnedHttp.close() }
    let unpinnedCache = unpinnedHttp.cache
    let seed3 = Task { try await unpinnedCache.likedSongsForPlayback() }
    (try await unpinnedHttp.request(0)).respond(200, try JSONEncoder().encode(Page(items: firstPage, nextCursor: nil)))
    #expect(try await seed3.value.count == 200)
    await unpinnedCache.invalidate(prefixes: ["/me/likes/"])
    let clearedUnpinned = Task { try await unpinnedCache.likedSongsForPlayback() }
    let uReq = try await unpinnedHttp.request(1)
    await unpinnedCache.store.clearUnpinned()
    await #expect(throws: CancellationError.self) { try await clearedUnpinned.value }
    try await waitUntil { uReq.stopped }
    #expect(unpinnedHttp.requestCount == 2)

    // store.remove(key) during stale page 1 or page 2 refresh throws CancellationError without retrying or returning stale/partial cache.
    let removePage1Http = HTTPFixture()
    defer { removePage1Http.close() }
    let removePage1Cache = removePage1Http.cache
    let seed4 = Task { try await removePage1Cache.likedSongsForPlayback() }
    (try await removePage1Http.request(0)).respond(200, try JSONEncoder().encode(Page(items: firstPage, nextCursor: nil)))
    #expect(try await seed4.value.count == 200)
    await removePage1Cache.invalidate(prefixes: ["/me/likes/"])
    let removedPage1 = Task { try await removePage1Cache.likedSongsForPlayback() }
    let rem1Req = try await removePage1Http.request(1)
    await removePage1Cache.store.remove(Endpoint<Page<TrackSummary>>.likedTracks(cursor: nil).cacheKey)
    await #expect(throws: CancellationError.self) { try await removedPage1.value }
    try await waitUntil { rem1Req.stopped }
    #expect(removePage1Http.requestCount == 2)

    let removePage2Http = HTTPFixture()
    defer { removePage2Http.close() }
    let removePage2Cache = removePage2Http.cache
    let removedPage2 = Task { try await removePage2Cache.likedSongsForPlayback(keepPartial: { !$0.isEmpty }) }
    (try await removePage2Http.request(0)).respond(200, try JSONEncoder().encode(Page(items: firstPage, nextCursor: "page1")))
    let rem2Req = try await removePage2Http.request(1)
    await removePage2Cache.store.remove(Endpoint<Page<TrackSummary>>.likedTracks(cursor: "page1").cacheKey)
    await #expect(throws: CancellationError.self) { try await removedPage2.value }
    try await waitUntil { rem2Req.stopped }
    #expect(removePage2Http.requestCount == 2)
  }

  @Test func likedSongsPlaybackSurvivesRealHeartNotificationsAcrossColdStaleAndPage2() async throws {
    let originalPage = (0..<200).map { TrackSummary(id: "old\($0)", title: "Old \($0)", artistCredit: "Artist", durationMs: 1000) }
    let firstPage = (0..<200).map { TrackSummary(id: "t\($0)", title: "Song \($0)", artistCredit: "Artist", durationMs: 1000) }
    let secondPage = (200..<400).map { TrackSummary(id: "t\($0)", title: "Song \($0)", artistCredit: "Artist", durationMs: 1000) }
    let playable: @Sendable ([TrackSummary]) async -> Bool = { songs in songs.contains { $0.availability == .server } }

    // Cold page 1 survives a remote heart (cache.apply + cache.invalidate) and a Watch-initiated heart (local prefix + apply + invalidate).
    for watchInitiated in [false, true] {
      let http = HTTPFixture()
      defer { http.close() }
      let cache = http.cache
      let task = Task { try await cache.likedSongsForPlayback() }
      defer { task.cancel() }
      let next = try await interruptRequests(http, startingAt: 0, with: try heartNotifications(on: cache, watchInitiated: watchInitiated))
      (try await http.request(next)).respond(200, try JSONEncoder().encode(Page(items: firstPage, nextCursor: nil)))
      #expect(try await task.value.map(\.id) == firstPage.map(\.id))
      #expect(http.requestCount == next + 1)
    }

    // Stale cached page 1 survives all 3 Watch-initiated heart notifications and returns the fresh updated page, not stale cache.
    let staleHttp = HTTPFixture()
    defer { staleHttp.close() }
    let staleCache = staleHttp.cache
    let seed = Task { try await staleCache.likedSongsForPlayback() }
    (try await staleHttp.request(0)).respond(200, try JSONEncoder().encode(Page(items: originalPage, nextCursor: nil)))
    #expect(try await seed.value.map(\.id) == originalPage.map(\.id))
    await staleCache.invalidate(prefixes: ["/me/likes/"])
    let staleTask = Task { try await staleCache.likedSongsForPlayback() }
    defer { staleTask.cancel() }
    let staleNext = try await interruptRequests(staleHttp, startingAt: 1, with: try heartNotifications(on: staleCache, watchInitiated: true))
    (try await staleHttp.request(staleNext)).respond(200, try JSONEncoder().encode(Page(items: firstPage, nextCursor: nil)))
    #expect(try await staleTask.value.map(\.id) == firstPage.map(\.id))
    #expect(staleHttp.requestCount == 5)

    // Cold page 2 survives Watch-initiated heart notifications for both Shuffle (keepPartial: nil) and Siri (keepPartial: playable).
    for keepPartial in [nil as (@Sendable ([TrackSummary]) async -> Bool)?, playable] {
      let http = HTTPFixture()
      defer { http.close() }
      let cache = http.cache
      let task = Task { try await cache.likedSongsForPlayback(keepPartial: keepPartial) }
      defer { task.cancel() }
      (try await http.request(0)).respond(200, try JSONEncoder().encode(Page(items: firstPage, nextCursor: "page1")))
      let next = try await interruptRequests(http, startingAt: 1, with: try heartNotifications(on: cache, watchInitiated: true))
      (try await http.request(next)).respond(200, try JSONEncoder().encode(Page(items: secondPage, nextCursor: nil)))
      #expect(try await task.value.map(\.id) == (firstPage + secondPage).map(\.id))
      #expect(http.requestCount == 5)
    }

    // Mixed fetch + pin coalescing: heart events still cancel raw & pinned fetches while playback retries unpinned;
    // clearUnpinned preserves a coalesced pinned flight; cancelling playback leaves a coalesced pinned fetch intact.
    let key = Endpoint<Page<TrackSummary>>.likedTracks(cursor: nil).cacheKey
    let coalesceHttp = HTTPFixture()
    defer { coalesceHttp.close() }
    let coalesceCache = coalesceHttp.cache
    let pinnedFetch = Task { try await coalesceCache.fetch(.likedTracks(cursor: nil), pin: true) }
    let rawFetch = Task { try await coalesceCache.fetch(.likedTracks(cursor: nil)) }
    let playback = Task { try await coalesceCache.likedSongsForPlayback() }
    defer { playback.cancel() }
    let coalesced0 = try await coalesceHttp.request(0)
    try await waitUntil { await coalesceCache.store.waiterCount(for: key) == 3 }
    let heartSteps = try heartNotifications(on: coalesceCache)
    await heartSteps[0]()
    await #expect(throws: CancellationError.self) { try await pinnedFetch.value }
    await #expect(throws: CancellationError.self) { try await rawFetch.value }
    try await waitUntil { coalesced0.stopped }
    let nextAfterHeart = try await interruptRequests(coalesceHttp, startingAt: 1, with: Array(heartSteps.dropFirst()))
    (try await coalesceHttp.request(nextAfterHeart)).respond(200, try JSONEncoder().encode(Page(items: firstPage, nextCursor: nil)))
    #expect(try await playback.value.map(\.id) == firstPage.map(\.id))
    #expect(!(await coalesceCache.store.isPinned(key)))

    let pinSurviveHttp = HTTPFixture()
    defer { pinSurviveHttp.close() }
    let pinSurviveCache = pinSurviveHttp.cache
    let downloadPin = Task { try await pinSurviveCache.fetch(.likedTracks(cursor: nil), pin: true) }
    let playbackCoalesced = Task { try await pinSurviveCache.likedSongsForPlayback() }
    let sharedReq = try await pinSurviveHttp.request(0)
    try await waitUntil { await pinSurviveCache.store.waiterCount(for: key) == 2 }
    await pinSurviveCache.store.clearUnpinned()
    #expect(!sharedReq.stopped)
    sharedReq.respond(200, try JSONEncoder().encode(Page(items: firstPage, nextCursor: nil)))
    #expect(try await downloadPin.value.items.map(\.id) == firstPage.map(\.id))
    #expect(try await playbackCoalesced.value.map(\.id) == firstPage.map(\.id))
    #expect(await pinSurviveCache.store.isPinned(key))
    #expect(pinSurviveHttp.requestCount == 1)

    let cancelCoalesceHttp = HTTPFixture()
    defer { cancelCoalesceHttp.close() }
    let cancelCoalesceCache = cancelCoalesceHttp.cache
    let pinnedOnly = Task { try await cancelCoalesceCache.fetch(.likedTracks(cursor: nil), pin: true) }
    let cancelledPlayback = Task { try await cancelCoalesceCache.likedSongsForPlayback() }
    let cancelReq = try await cancelCoalesceHttp.request(0)
    try await waitUntil { await cancelCoalesceCache.store.waiterCount(for: key) == 2 }
    cancelledPlayback.cancel()
    await #expect(throws: CancellationError.self) { try await cancelledPlayback.value }
    #expect(!cancelReq.stopped)
    cancelReq.respond(200, try JSONEncoder().encode(Page(items: firstPage, nextCursor: nil)))
    #expect(try await pinnedOnly.value.items.map(\.id) == firstPage.map(\.id))
    #expect(await cancelCoalesceCache.store.isPinned(key))
    #expect(cancelCoalesceHttp.requestCount == 1)
  }

  @Test func likedSongsPlaybackEvaluatesAsyncKeepPartialAgainstCurrentMainActorPlayability() async throws {
    @MainActor
    final class PlayabilityState {
      var user: User?
      var generation = 1

      func canPlay(_ track: TrackSummary) -> Bool {
        if let blocked = user?.blockedArtistIds, !blocked.isEmpty, track.artists.contains(where: { blocked.contains($0.id) }) {
          return false
        }
        if track.blocked { return false }
        if track.explicit == true, user?.allowsExplicit == false { return false }
        switch track.availability {
        case .server, .remote: return true
        case .onDemand: return user?.isRequester == true
        case .none: return false
        }
      }
    }

    // Cold launch: user is nil before /auth/me, then arrives as a requester before page 2 fails.
    let onDemandHttp = HTTPFixture()
    defer { onDemandHttp.close() }
    let onDemandState = PlayabilityState()
    let onDemandPage = [TrackSummary(id: "od1", title: "On Demand", artistCredit: "Artist", durationMs: 1000, availability: .onDemand)]
    let onDemandTask = Task {
      let expectedGeneration = onDemandState.generation
      return try await onDemandHttp.cache.likedSongsForPlayback { collected in
        await MainActor.run {
          guard onDemandState.generation == expectedGeneration else { return false }
          return collected.contains(where: onDemandState.canPlay)
        }
      }
    }
    defer { onDemandTask.cancel() }
    (try await onDemandHttp.request(0)).respond(200, try JSONEncoder().encode(Page(items: onDemandPage, nextCursor: "page1")))
    let onDemandP2 = try await onDemandHttp.request(1)
    onDemandState.user = User(id: "u1", username: "listener", displayName: "Listener", role: .member, canAcquire: true)
    onDemandP2.respond(500)
    #expect(try await onDemandTask.value.map(\.id) == ["od1"])

    // Cold launch: user arrives with explicit disabled and artist blocked before page 2 fails,
    // so page 1 is no longer playable and must not mask the page 2 failure.
    let restrictedHttp = HTTPFixture()
    defer { restrictedHttp.close() }
    let restrictedState = PlayabilityState()
    let restrictedPage = [
      TrackSummary(id: "ex1", title: "Explicit", artistCredit: "Artist", durationMs: 1000, explicit: true),
      TrackSummary(id: "blk1", title: "Blocked Artist", artistCredit: "Blocked", artists: [ArtistRef(id: "a1", name: "Blocked")], durationMs: 1000),
    ]
    let restrictedTask = Task {
      let expectedGeneration = restrictedState.generation
      return try await restrictedHttp.cache.likedSongsForPlayback { collected in
        await MainActor.run {
          guard restrictedState.generation == expectedGeneration else { return false }
          return collected.contains(where: restrictedState.canPlay)
        }
      }
    }
    defer { restrictedTask.cancel() }
    (try await restrictedHttp.request(0)).respond(200, try JSONEncoder().encode(Page(items: restrictedPage, nextCursor: "page1")))
    let restrictedP2 = try await restrictedHttp.request(1)
    restrictedState.user = User(id: "u1", username: "listener", displayName: "Listener", role: .member, allowsExplicit: false, blockedArtistIds: ["a1"])
    restrictedP2.respond(500)
    await #expect(throws: APIError.self) { try await restrictedTask.value }

    // Generation change before keepPartial runs rejects partial page 1.
    let switchedHttp = HTTPFixture()
    defer { switchedHttp.close() }
    let switchedState = PlayabilityState()
    let playablePage = [TrackSummary(id: "p1", title: "Playable", artistCredit: "Artist", durationMs: 1000)]
    let switchedTask = Task {
      let expectedGeneration = switchedState.generation
      return try await switchedHttp.cache.likedSongsForPlayback { collected in
        await MainActor.run {
          guard switchedState.generation == expectedGeneration else { return false }
          return collected.contains(where: switchedState.canPlay)
        }
      }
    }
    defer { switchedTask.cancel() }
    (try await switchedHttp.request(0)).respond(200, try JSONEncoder().encode(Page(items: playablePage, nextCursor: "page1")))
    let switchedP2 = try await switchedHttp.request(1)
    switchedState.generation += 1
    switchedP2.respond(500)
    await #expect(throws: APIError.self) { try await switchedTask.value }

    // Hold keepPartial until the test cancels the caller or clears the store.
    // Finishing a stream before its iterator starts waiting also releases it.
    let cancelPredicateHttp = HTTPFixture()
    defer { cancelPredicateHttp.close() }
    let predicateEntered = Mutex(false)
    let cancelGate = AsyncStream<Void>.makeStream()
    let cancelPredicateTask = Task {
      try await cancelPredicateHttp.cache.likedSongsForPlayback { _ in
        predicateEntered.withLock { $0 = true }
        var iterator = cancelGate.stream.makeAsyncIterator()
        _ = await iterator.next()
        return true
      }
    }
    defer { cancelPredicateTask.cancel(); cancelGate.continuation.finish() }
    (try await cancelPredicateHttp.request(0)).respond(200, try JSONEncoder().encode(Page(items: playablePage, nextCursor: "page1")))
    (try await cancelPredicateHttp.request(1)).respond(500)
    try await waitUntil { predicateEntered.withLock { $0 } }
    cancelPredicateTask.cancel()
    cancelGate.continuation.finish()
    await #expect(throws: CancellationError.self) { try await cancelPredicateTask.value }

    let clearPredicateHttp = HTTPFixture()
    defer { clearPredicateHttp.close() }
    let clearPredicateCache = clearPredicateHttp.cache
    let clearPredicateEntered = Mutex(false)
    let clearGate = AsyncStream<Void>.makeStream()
    let clearPredicateTask = Task {
      try await clearPredicateCache.likedSongsForPlayback { _ in
        clearPredicateEntered.withLock { $0 = true }
        var iterator = clearGate.stream.makeAsyncIterator()
        _ = await iterator.next()
        return true
      }
    }
    defer { clearPredicateTask.cancel(); clearGate.continuation.finish() }
    (try await clearPredicateHttp.request(0)).respond(200, try JSONEncoder().encode(Page(items: playablePage, nextCursor: "page1")))
    (try await clearPredicateHttp.request(1)).respond(500)
    try await waitUntil { clearPredicateEntered.withLock { $0 } }
    await clearPredicateCache.store.clear()
    clearGate.continuation.finish()
    await #expect(throws: CancellationError.self) { try await clearPredicateTask.value }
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

  @Test func socketReportsOfflineFailureAndStopsCleanlyFromAckCallback() async throws {
    let http = HTTPFixture()
    defer { http.close() }
    let clock = TestClock()
    let socket = SocketClient(baseURL: http.base, token: { "token" }, urlSession: http.session, scheduler: clock)
    defer { socket.stop() }
    socket.start()
    let first = try await http.request(0)
    first.fail(URLError(.notConnectedToInternet))
    try await waitUntil { socket.status == .waiting }
    #expect(socket.lastFailureWasOffline)

    socket.reconnectNow()
    let open = try await http.request(1)
    open.respond(200, Data(#"0{"sid":"sid2","pingInterval":500,"pingTimeout":500}"#.utf8))
    let post = try await http.request(0, method: "POST")
    post.respond(200)
    let poll = try await http.request(2)
    poll.respond(200, Data("40".utf8))
    try await waitUntil { socket.isConnected }
    #expect(!socket.lastFailureWasOffline)

    // Stopping inside a pending ack callback during disconnect must not schedule a stray retry.
    // Wait for the command POST to start and cancel so URLProtocol cannot record it after stop.
    socket.request("cmd", true, timeoutMs: 5000) { _ in
      socket.stop()
    }
    let cmdPost = try await http.request(1, method: "POST")
    let heldPoll = try await http.request(3)
    heldPoll.fail(URLError(.networkConnectionLost))
    try await waitUntil { socket.status == .stopped && cmdPost.stopped }
    let countAfterStop = http.requestCount
    await clock.advance(30_000)
    #expect(socket.status == .stopped)
    #expect(http.requestCount == countAfterStop)
  }

  @Test func socketTimesOutConnectingHandshakeEvenIfEnginePingsKeepArriving() async throws {
    let http = HTTPFixture()
    defer { http.close() }
    let clock = TestClock()
    let socket = SocketClient(baseURL: http.base, token: { "token" }, urlSession: http.session, scheduler: clock)
    defer { socket.stop() }
    socket.start()
    (try await http.request(0)).respond(200, Data(#"0{"sid":"sid3","pingInterval":5000,"pingTimeout":5000}"#.utf8))
    let connectPost = try await http.request(0, method: "POST")
    connectPost.respond(200)
    // Deliver pings at t=0 and t=8s so the heartbeat watchdog (11s) is continually refreshed,
    // without ever delivering socket.io connect ("40").
    let poll1 = try await http.request(1)
    poll1.respond(200, Data("2".utf8))
    let poll2 = try await http.request(2)
    await clock.advance(8_000)
    #expect(socket.status == .connecting)
    poll2.respond(200, Data("2".utf8))
    _ = try await http.request(3)
    // Advancing to t=15.1s crosses the 15s connect timeout (while the watchdog is at t=19s)
    // and stays before the ~400-600ms reconnect retry fires.
    await clock.advance(7_100)
    #expect(socket.status == .waiting)
  }

  @Test func responseStoreRecoversFromCorrupted304WithoutLooping() async throws {
    let http = HTTPFixture()
    defer { http.close() }
    let endpoint = Endpoint<Ok>("/health")
    // Populate a valid cached entry with an ETag.
    let firstTask = Task { try await http.cache.fetch(endpoint) }
    let req0 = try await http.request(0)
    req0.respond(200, Data("{}".utf8), etag: "\"v1\"")
    _ = try await firstTask.value

    // Corrupt the cached file bytes in place (keeping xattr ETag metadata intact) and reopen the store.
    let jsonFiles = try FileManager.default.contentsOfDirectory(at: http.directory, includingPropertiesForKeys: nil)
      .filter { $0.pathExtension == "json" && $0.lastPathComponent != "pinned.json" }
    let file = try #require(jsonFiles.first)
    let handle = try FileHandle(forWritingTo: file)
    try handle.truncate(atOffset: 0)
    try handle.write(contentsOf: Data("not-valid-json".utf8))
    try handle.close()

    let reopened = ResponseCache(api: APIClient(baseURL: http.base, token: { nil }, session: http.session), store: ResponseStore(directory: http.directory))
    let task = Task { try await reopened.fetch(endpoint) }
    let req1 = try await http.request(1)
    #expect(req1.request.value(forHTTPHeaderField: "If-None-Match") == "\"v1\"")
    req1.respond(304, Data(), etag: "\"v1\"")
    // Store must immediately retry without If-None-Match and replace the poisoned entry.
    let req2 = try await http.request(2)
    #expect(req2.request.value(forHTTPHeaderField: "If-None-Match") == nil)
    req2.respond(200, Data("{}".utf8), etag: "\"v1\"")
    _ = try await task.value
  }
}
