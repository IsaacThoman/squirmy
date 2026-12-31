import Foundation
import Synchronization
import Testing
@testable import SquirmyKit

private final class SignOutMockRequest: URLProtocol, @unchecked Sendable {
  static let routes = Mutex<[String: SignOutMockTransport]>([:])
  private let stoppedFlag = Mutex(false)
  var stopped: Bool { stoppedFlag.withLock { $0 } }

  override class func canInit(with request: URLRequest) -> Bool { true }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

  override func startLoading() {
    guard let host = request.url?.host, let transport = Self.routes.withLock({ $0[host] }) else {
      client?.urlProtocol(self, didFailWithError: URLError(.cannotFindHost))
      return
    }
    transport.handle(self)
  }

  override func stopLoading() {
    stoppedFlag.withLock { $0 = true }
  }

  func respond(_ status: Int, _ body: Data = Data()) {
    let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1", headerFields: nil)!
    client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
    if !body.isEmpty { client?.urlProtocol(self, didLoad: body) }
    client?.urlProtocolDidFinishLoading(self)
  }
}

private final class SignOutMockTransport: @unchecked Sendable {
  struct Recorded: Sendable {
    var method: String?
    var path: String
    var authorization: String?
    var clientHeader: String?
    var requestHeader: String?
  }

  enum Behavior: Sendable {
    case hold
    case respond(Int, Data)
  }

  let base: URL
  let session: URLSession
  private let invalidationDelegate: InvalidationProbeDelegate?
  private let state: Mutex<(behavior: Behavior, recorded: [Recorded], held: [SignOutMockRequest])>

  init(behavior: Behavior, delegate: InvalidationProbeDelegate? = nil) {
    let host = "signout-\(UUID().uuidString.lowercased()).invalid"
    self.base = URL(string: "https://\(host)")!
    self.invalidationDelegate = delegate
    self.state = Mutex((behavior, [], []))
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [SignOutMockRequest.self]
    self.session = URLSession(configuration: config, delegate: delegate, delegateQueue: nil)
    SignOutMockRequest.routes.withLock { $0[host] = self }
  }

  func setBehavior(_ behavior: Behavior) {
    state.withLock { $0.behavior = behavior }
  }

  var recorded: [Recorded] { state.withLock { $0.recorded } }
  var heldCount: Int { state.withLock { $0.held.count } }
  var allHeldStopped: Bool { state.withLock { !$0.held.isEmpty && $0.held.allSatisfy(\.stopped) } }

  func handle(_ proto: SignOutMockRequest) {
    let req = proto.request
    let record = Recorded(
      method: req.httpMethod,
      path: req.url?.path ?? "",
      authorization: req.value(forHTTPHeaderField: "Authorization"),
      clientHeader: req.value(forHTTPHeaderField: "X-Squirmy-Client"),
      requestHeader: req.value(forHTTPHeaderField: "X-Squirmy-Request")
    )
    let behavior = state.withLock { current -> Behavior in
      current.recorded.append(record)
      if case .hold = current.behavior { current.held.append(proto) }
      return current.behavior
    }
    if case .respond(let status, let data) = behavior {
      proto.respond(status, data)
    }
  }

  func cleanup(invalidateSession: Bool = true) {
    if invalidateSession { session.invalidateAndCancel() }
    SignOutMockRequest.routes.withLock { $0[base.host!] = nil }
  }
}

private final class InvalidationProbeDelegate: NSObject, URLSessionDelegate, Sendable {
  private let invalidatedFlag = Mutex(false)
  var invalidated: Bool { invalidatedFlag.withLock { $0 } }

  func urlSession(_ session: URLSession, didBecomeInvalidWithError error: (any Error)?) {
    invalidatedFlag.withLock { $0 = true }
  }
}

@Suite("watch audit regressions")
struct AuditRegressionTests {
  @Test func malformedConnectErrorNeverDefaultsToUnauthorized() {
    #expect(EnginePacket.decode(Data("44".utf8)) == .message(.connectError(message: "")))
    #expect(EnginePacket.decode(Data("44not-json".utf8)) == .message(.connectError(message: "")))
    #expect(EnginePacket.decode(Data("44{}".utf8)) == .message(.connectError(message: "")))
    #expect(EnginePacket.decode(Data("44{\"message\":\"unauthorized\"}".utf8)) == .message(.connectError(message: "unauthorized")))
  }

  @Test func socketPacketRejectsNonDefaultNamespaces() {
    #expect(EnginePacket.decode(Data("41/other,".utf8)) == .unsupported)
    #expect(EnginePacket.decode(Data("42/admin,[\"session:state\",{}]".utf8)) == .unsupported)
    #expect(EnginePacket.decode(Data("41/".utf8)) == .message(.disconnect))
    if case .message(.event(let name, _, _)) = EnginePacket.decode(Data("42/,[\"session:state\",{}]".utf8)) {
      #expect(name == "session:state")
    } else {
      Issue.record("expected default namespace event")
    }
  }

  @Test func apiErrorClassifiesDecodingAndTwoFactorErrorsSeparately() {
    let decodeError = DecodingError.dataCorrupted(.init(codingPath: [], debugDescription: "bad")).asAPIError
    #expect(decodeError.code == "invalid_response")
    #expect(!decodeError.isConnectivity)

    let invalidCode = APIError(status: 401, code: "invalid_code", message: "bad")
    let invalidChallenge = APIError(status: 401, code: "invalid_challenge", message: "expired")
    #expect(!invalidCode.isUnauthorized)
    #expect(!invalidChallenge.isUnauthorized)
    #expect(invalidChallenge.userMessage.contains("expired"))
  }

  @Test func endpointCacheKeyEscapesQuerySeparators() {
    let a = Endpoint<SearchResponse>.search("rock&scope=server", limit: 10)
    let b = Endpoint<SearchResponse>.search("rock", limit: 10, scope: "server")
    #expect(a.cacheKey != b.cacheKey)
  }

  @Test func playbackSourceEncodesExplicitNullsForServerSignalSchema() throws {
    let source = PlaybackSource(codec: "aac", lossless: false, bitrate: 256_000, sampleRate: 48_000)
    let data = try JSONEncoder().encode(source)
    let object = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
    #expect(object["codec"] as? String == "aac")
    #expect(object["bitDepth"] is NSNull)
    #expect(object["channels"] is NSNull)
    #expect(object["bytes"] is NSNull)
    #expect(object["versionId"] is NSNull)
  }

  @Test func blockedPatchInvalidatesCachedListsAndPages() {
    let trackPatch = EntityChange.patch(entity: "track", id: "t1", fields: .init(blocked: true))
    let prefixes = cachePrefixes(for: trackPatch)
    #expect(prefixes.contains("/tracks/t1"))
    #expect(prefixes.contains("/me/likes/track"))
    #expect(prefixes.contains("/library/"))
    #expect(prefixes.contains("/albums/"))
    #expect(prefixes.contains("/playlists/"))
  }

  @Test func offlineIndexResetsRetryCountWhenRequeueingUnavailableTrack() {
    var index = OfflineIndex()
    let ref = TrackRef(trackId: "t1", albumId: "a1")
    let collection = DownloadCollection(kind: .album, entityId: "a1", title: "A", tracks: [ref])
    index.put(collection)
    let now = Date(timeIntervalSince1970: 1_000_000)
    for step in 0..<OfflineIndex.maxAttempts {
      index.started(ref)
      index.failed(ref, message: "boom", refusal: false, now: now.addingTimeInterval(Double(step) * 3600))
    }
    guard case .unavailable = index.pending[ref.key] else {
      Issue.record("expected track to become unavailable after maxAttempts")
      return
    }
    // Sync re-queues `.unavailable` tracks with a fresh retry budget.
    index.put(collection)
    #expect(index.pending[ref.key] == .queued)
    index.started(ref)
    index.failed(ref, message: "transient", refusal: false, now: now.addingTimeInterval(99_000))
    if case .failed(_, let attempts, _) = index.pending[ref.key] {
      #expect(attempts == 1)
    } else {
      Issue.record("expected a single retryable failure, not immediate .unavailable")
    }
  }

  @Test func phoneInboxDeclinedSignOutDoesNotBlockEarlierDownloads() {
    var inbox = PhoneInbox()
    let account = "https://music.example.com|u1"
    let signOut = PhoneCommand(accountKey: account, action: .signOut, sentAt: 200, deliveryId: "d-out")
    #expect(inbox.prepareSignedIn(signOut, accountKey: account, allowsSignOut: false) == .handled(.ignored))
    let download = PhoneCommand(accountKey: account, action: .download(kind: .album, id: "a1", title: "A"), sentAt: 150, deliveryId: "d-dl")
    #expect(inbox.prepareSignedIn(download, accountKey: account, allowsSignOut: false) == .execute)
  }

  @Test func colorAndSupportUtilitiesHandleEdgeInputsWithoutTrapping() {
    #expect(gradientPixels([RGB(255, 0, 0), RGB(0, 0, 255)], size: 1).pixels == [255, 0, 0, 255])
    #expect(gradientPixels([RGB(255, 0, 0), RGB(0, 0, 255)], size: 0).pixels.isEmpty)
    #expect(Backdrop.solid(RGB(10, 20, 30), rows: 1, columns: -2).meshRows == 2)
    #expect(Backdrop.solid(RGB(10, 20, 30), rows: 1, columns: -2).meshColumns == 2)
    #expect(RGB(hex: "-12345") == nil)
    #expect(RGB(hex: "+12345") == nil)
    #expect(RGB(100, 100, 100).lightened(-5) == RGB(100, 100, 100))
    #expect(RGB(100, 100, 100).darkened(5) == RGB(0, 0, 0))
    #expect(RGB(hue: .nan, saturation: 2, brightness: -1) == RGB(0, 0, 0))
    #expect(CoverPalette.opacity(of: RGB(255, 255, 255), over: RGB(0, 0, 0), reaching: 4.5, from: -.infinity) <= 1)
    #expect(!QRMatrix(size: 5, modules: [true]).isDark(row: 4, column: 4))
    #expect(formatReleaseDate("-2021") == nil)
    #expect(formatReleaseDate("+202") == nil)
    #expect(formatReleaseDate("2021--05") == "2021")
    #expect(formatReleaseDate("2021-05-09") == "May 9, 2021")
  }

  @MainActor
  @Test func listenersEmitSkipsListenersCancelledMidPass() {
    let listeners = Listeners<Int>()
    var secondCalled = false
    var secondHandle: Cancellable?
    let firstHandle = listeners.add { _ in secondHandle?.cancel() }
    secondHandle = listeners.add { _ in secondCalled = true }
    listeners.emit(1)
    #expect(!secondCalled)
    firstHandle.cancel()
  }

  @MainActor
  @Test func offlineSleepTimerExpiryDoesNotLockOutManualResume() async {
    let server = FakeServer()
    let clock = server.clock
    let transport = FakeTransport(server)
    let engine = FakeEngine()
    let player = SessionPlayer(
      engine: engine,
      resolvePlayback: { entry in
        PlaybackDescriptor(trackId: entry.trackId, fileId: "f-\(entry.trackId)", url: "/stream/\(entry.trackId)", expiresAt: "2099-01-01T00:00:00.000Z")
      },
      baseUrl: URL(string: "https://music.test")!
    )
    let device = ClientDevice(id: "watch-1", name: "Watch", kind: .watch)
    let track1 = QueueEntry(id: "e1", trackId: "t1", durationMs: 300_000)
    let initial = SessionState(
      current: track1,
      playing: true,
      positionMs: 0,
      anchorAt: clock.now(),
      activeDeviceId: device.id,
      sleepTimer: .time(endsAt: clock.now() + 2_000, durationMs: 2_000)
    )
    let saved = SavedSession(version: 1, state: initial, queue: SessionQueue(), pending: [], savedAt: clock.now(), detached: false)
    let client = SessionClient(transport: transport, device: device, player: player, restore: saved, scheduler: clock)
    client.start()
    client.dispatch(.play(playHere: true))
    #expect(client.snapshot.session.playing)
    // Advance past the timer end + offline grace period: playback pauses automatically.
    await clock.advance(6_000)
    #expect(!client.snapshot.session.playing)
    // Manually resuming offline stays playing instead of immediately re-pausing.
    client.dispatch(.play(playHere: true))
    await clock.advance(2_000)
    #expect(client.snapshot.session.playing)
    client.dispose()
  }

  @MainActor
  @Test func systemSchedulerClampsInfiniteDelaysWithoutTrapping() {
    let handle = SystemScheduler.shared.after(.infinity) {}
    handle.cancel()
    let repeating = SystemScheduler.shared.every(.nan) {}
    repeating.cancel()
  }

  @Test func cancellingOneReadKeepsTheAccountClientUsable() async throws {
    let transport = SignOutMockTransport(behavior: .hold)
    defer { transport.cleanup() }
    let api = APIClient(baseURL: transport.base, token: { "fixture" }, session: transport.session)
    let read = Task { try await api.call(.me) }
    try await waitUntil { transport.heldCount == 1 }
    read.cancel()
    do {
      _ = try await read.value
      Issue.record("expected the cancelled read to fail")
    } catch {
      #expect(error.asAPIError == .cancelled)
    }
    try await waitUntil { transport.allHeldStopped }
    transport.setBehavior(.respond(204, Data()))
    _ = try await api.call(.logout)
    #expect(transport.recorded.count == 2)
  }

  @Test func signOutLogoutUsesIndependentTransportAfterAccountTeardownAndOwnedSessionInvalidation() async throws {
    let probe = InvalidationProbeDelegate()
    let accountTransport = SignOutMockTransport(behavior: .hold, delegate: probe)
    let logoutTransport = SignOutMockTransport(behavior: .respond(204, Data()))
    defer {
      accountTransport.cleanup(invalidateSession: !probe.invalidated)
      logoutTransport.cleanup()
    }

    let tokenBox = Mutex<String?>("departing-token")
    let tokenReads = Mutex(0)
    let unauthorizedCount = Mutex(0)
    let logoutAPI: APIClient
    do {
      let accountAPI = APIClient(
        baseURL: accountTransport.base,
        token: {
          tokenReads.withLock { $0 += 1 }
          return tokenBox.withLock { $0 }
        },
        session: accountTransport.session,
        ownsSession: true,
        onUnauthorized: { unauthorizedCount.withLock { $0 += 1 } }
      )

      // Start an in-flight request on the departing account's transport.
      let inFlight = Task { try await accountAPI.call(.me) }
      try await waitUntil { accountTransport.heldCount == 1 }

      // Mirror AppModel.signOutLocally(): snapshot logout client, tear down account client,
      // clear/switch stored credentials, release account client, then send .logout.
      logoutAPI = try #require(accountAPI.logoutClient(session: logoutTransport.session))
      accountAPI.cancelAll()
      tokenBox.withLock { $0 = "next-account-token" }
      let readsAtSignOut = tokenReads.withLock { $0 }

      // In-flight account work cancels immediately.
      do {
        _ = try await inFlight.value
        Issue.record("expected in-flight account request to be cancelled on teardown")
      } catch {
        #expect(error.asAPIError == .cancelled)
      }
      try await waitUntil { accountTransport.allHeldStopped }

      // A lingering reference to the torn-down account client rejects new calls cleanly without
      // crashing in URLSession (owned session stays valid until APIClient.deinit).
      #expect(!probe.invalidated)
      do {
        _ = try await accountAPI.call(.me)
        Issue.record("expected lingering call on closed APIClient to fail with .cancelled")
      } catch {
        #expect(error.asAPIError == .cancelled)
      }
      #expect(accountTransport.recorded.count == 1)
      #expect(tokenReads.withLock { $0 } == readsAtSignOut)
    }

    // Releasing the account client invalidates its owned URLSession in deinit.
    try await waitUntil { probe.invalidated }

    // Even after the departing account's session is invalidated, logout succeeds on its own
    // transport using only the departing account's snapshotted token (not next-account-token).
    SignOutMockRequest.routes.withLock { $0[accountTransport.base.host!] = logoutTransport }
    _ = try await logoutAPI.call(.logout)

    let sent = try #require(logoutTransport.recorded.first)
    #expect(logoutTransport.recorded.count == 1)
    #expect(sent.method == "POST")
    #expect(sent.path == "/api/v1/auth/logout")
    #expect(sent.authorization == "Bearer departing-token")
    #expect(sent.clientHeader == "watch")
    #expect(sent.requestHeader == "1")
    #expect(unauthorizedCount.withLock { $0 } == 0)
  }

  @Test func signOutLogoutDropsUnauthorizedSideEffectsWhileActiveExpiryStillFires() async throws {
    let unauthorizedBody = Data(#"{"error":{"code":"unauthorized","message":"Session expired"}}"#.utf8)
    let accountTransport = SignOutMockTransport(behavior: .respond(401, unauthorizedBody))
    let logoutTransport = SignOutMockTransport(behavior: .respond(401, unauthorizedBody))
    defer {
      accountTransport.cleanup()
      logoutTransport.cleanup()
    }

    let unauthorizedCount = Mutex(0)
    let activeAPI = APIClient(
      baseURL: accountTransport.base,
      token: { "departing-token" },
      session: accountTransport.session,
      onUnauthorized: { unauthorizedCount.withLock { $0 += 1 } }
    )

    // Active account 401 still triggers onUnauthorized (expiry behavior intact).
    do {
      _ = try await activeAPI.call(.me)
      Issue.record("expected 401 to throw")
    } catch {
      #expect(error.asAPIError.isUnauthorized)
    }
    #expect(unauthorizedCount.withLock { $0 } == 1)

    // Detached logout client getting 401 must never trigger stale onUnauthorized callbacks.
    let logoutAPI = try #require(activeAPI.logoutClient(session: logoutTransport.session))
    SignOutMockRequest.routes.withLock { $0[accountTransport.base.host!] = logoutTransport }
    do {
      _ = try await logoutAPI.call(.logout)
      Issue.record("expected 401 on logout to throw")
    } catch {
      #expect(error.asAPIError.isUnauthorized)
    }
    #expect(unauthorizedCount.withLock { $0 } == 1)

    // Clients without a token do not produce a logout client.
    let signedOutAPI = APIClient(baseURL: accountTransport.base, token: { nil }, session: accountTransport.session)
    let emptyTokenAPI = APIClient(baseURL: accountTransport.base, token: { "" }, session: accountTransport.session)
    #expect(signedOutAPI.logoutClient(session: logoutTransport.session) == nil)
    #expect(emptyTokenAPI.logoutClient(session: logoutTransport.session) == nil)
  }
}
