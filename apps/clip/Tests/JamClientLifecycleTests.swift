import Foundation
import SquirmyKit
import Synchronization
import Testing
@testable import SquirmyRemote

private struct CapturedRequest: Sendable {
  let path: String
  let query: String
  let method: String
  let guest: String?
  let body: Data

  init(_ request: URLRequest) {
    path = request.url?.path ?? ""
    query = request.url?.query ?? ""
    method = request.httpMethod ?? ""
    guest = request.value(forHTTPHeaderField: "X-Jam-Token")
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
    } else {
      body = request.httpBody ?? Data()
    }
  }

  var json: [String: Any] { (try? JSONSerialization.jsonObject(with: body) as? [String: Any]) ?? [:] }
}

private enum MockResponse: Sendable {
  case json(Int, String)
  case fail(URLError.Code)
  case hold

  static func json(_ body: String) -> Self { .json(200, body) }
}

/// Flexible URLProtocol for testing JamClient lifecycle, races, cancellation, and backoff.
private final class LifecycleProtocol: URLProtocol, @unchecked Sendable {
  struct PendingLoad: @unchecked Sendable {
    let request: CapturedRequest
    let deliver: @Sendable (MockResponse) -> Void
  }

  static let requests = Mutex<[CapturedRequest]>([])
  static let cancelledPaths = Mutex<[String]>([])
  static let held = Mutex<[PendingLoad]>([])
  static let handler = Mutex<(@Sendable (CapturedRequest) -> MockResponse)?> (nil)

  private let stopped = Mutex(false)

  static func session(handler: @escaping @Sendable (CapturedRequest) -> MockResponse) -> URLSession {
    requests.withLock { $0.removeAll() }
    cancelledPaths.withLock { $0.removeAll() }
    held.withLock { $0.removeAll() }
    self.handler.withLock { $0 = handler }
    let config = JamAPI.configuration()
    config.protocolClasses = [LifecycleProtocol.self]
    return URLSession(configuration: config)
  }

  static func reset() {
    handler.withLock { $0 = nil }
    held.withLock { $0.removeAll() }
  }

  static func releaseFirst(matching predicate: (CapturedRequest) -> Bool, with response: MockResponse) -> Bool {
    let match: PendingLoad? = held.withLock { list in
      guard let index = list.firstIndex(where: { predicate($0.request) }) else { return nil }
      return list.remove(at: index)
    }
    guard let match else { return false }
    match.deliver(response)
    return true
  }

  override class func canInit(with request: URLRequest) -> Bool { true }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

  override func stopLoading() {
    let shouldRecord = stopped.withLock { flag -> Bool in
      if flag { return false }
      flag = true
      return true
    }
    if shouldRecord {
      let path = request.url?.path ?? ""
      Self.cancelledPaths.withLock { $0.append(path) }
    }
  }

  override func startLoading() {
    let sent = CapturedRequest(request)
    Self.requests.withLock { $0.append(sent) }
    let decision = Self.handler.withLock { $0 }?(sent) ?? .hold
    switch decision {
    case .hold:
      Self.held.withLock { list in
        list.append(PendingLoad(request: sent) { [weak self] response in
          self?.complete(with: response)
        })
      }
    default:
      complete(with: decision)
    }
  }

  private func complete(with response: MockResponse) {
    guard !stopped.withLock({ $0 }) else { return }
    switch response {
    case .hold:
      return
    case .fail(let code):
      client?.urlProtocol(self, didFailWithError: URLError(code))
    case .json(let status, let body):
      let http = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
      client?.urlProtocol(self, didReceive: http, cacheStoragePolicy: .notAllowed)
      client?.urlProtocol(self, didLoad: Data(body.utf8))
      client?.urlProtocolDidFinishLoading(self)
    }
  }
}

private final class SleepGate: Sendable {
  struct Wait: Sendable {
    let id: UUID
    let start: ContinuousClock.Instant
    let delay: Duration
    let entered: ContinuousClock.Instant
  }

  private struct State {
    var waits: [Wait] = []
    var held: [UUID: @Sendable () -> Void] = [:]
    var cancelled = 0
  }

  private let state = Mutex(State())

  var waits: [Wait] { state.withLock { $0.waits } }
  var heldWaits: [Wait] { state.withLock { state in state.waits.filter { state.held[$0.id] != nil } } }
  var heldCount: Int { state.withLock { $0.held.count } }
  var cancelledCount: Int { state.withLock { $0.cancelled } }

  func isHeld(_ id: UUID) -> Bool {
    state.withLock { $0.held[id] != nil }
  }

  @discardableResult
  func releaseAll() -> Int {
    let actions = state.withLock { state -> [@Sendable () -> Void] in
      let all = Array(state.held.values)
      state.held.removeAll()
      return all
    }
    for action in actions { action() }
    return actions.count
  }

  func sleep(for delay: Duration) async throws {
    try await sleep(from: ContinuousClock.now, delay: delay)
  }

  func sleep(from start: ContinuousClock.Instant, delay: Duration) async throws {
    try Task.checkCancellation()
    let entered = ContinuousClock.now
    let (stream, continuation) = AsyncStream<Void>.makeStream()
    let id = UUID()
    continuation.onTermination = { [weak self] termination in
      self?.state.withLock { state in
        state.held.removeValue(forKey: id)
        if case .cancelled = termination { state.cancelled += 1 }
      }
    }
    state.withLock { state in
      state.waits.append(Wait(id: id, start: start, delay: delay, entered: entered))
      state.held[id] = {
        continuation.yield()
        continuation.finish()
      }
    }
    var iterator = stream.makeAsyncIterator()
    _ = await iterator.next()
    try Task.checkCancellation()
  }
}

private let songA = "00000000-0000-4000-a000-000000000011"
private let songB = "00000000-0000-4000-a000-000000000012"
private let songC = "00000000-0000-4000-a000-000000000013"

private func snapshotJSON(
  version: Int = 12,
  queueVersion: Int = 4,
  libraryVersion: Int? = 8,
  allowLibraryEdits: Bool? = true,
  serverTime: Double = 500,
  deviceName: String? = "Room",
  outputId: String? = "room-output",
  currentJSON: String = #"{"id":"playing","trackId":"song","durationMs":9000,"state":"ready"}"#,
  manualJSON: String = "[]",
  queueJSON: String = "[]",
  includeQueue: Bool = true
) -> String {
  let libField = libraryVersion.map { #""libraryVersion":\#($0),"# } ?? ""
  let editsField = allowLibraryEdits.map { #""allowLibraryEdits":\#($0),"# } ?? ""
  let deviceField = deviceName.map { #""deviceName":"\#($0)","# } ?? #""deviceName":null,"#
  let outputField = outputId.map { #""outputId":"\#($0)","# } ?? #""outputId":null,"#
  let queueField = includeQueue
    ? #","queue":{"manual":\#(manualJSON),"queue":\#(queueJSON),"autoplayQueue":[]}"#
    : ""
  return #"""
    {
      "version":\#(version), "queueVersion":\#(queueVersion), \#(libField) \#(editsField)
      "serverTime":\#(serverTime), "hostName":"Host",
      "members":[{"userId":"person","name":"Guest 1"}], "volume":0.5,
      \#(deviceField) \#(outputField) "supportsSimilarSongs":true,
      "state":{"playing":false,"current":\#(currentJSON)}
      \#(queueField)
    }
    """#
}

private func joinJSON(snapshot: String = snapshotJSON()) -> String {
  #"{"participantId":"person","guestToken":"participant-key","snapshot":\#(snapshot)}"#
}

@Suite("JamClient lifecycle, hearts, hydration and storage", .serialized)
@MainActor
struct JamClientLifecycleTests {
  private func eventually(timeoutMs: Int = 2_000, _ predicate: () -> Bool) async throws {
    let steps = max(1, timeoutMs / 10)
    for _ in 0..<steps {
      if predicate() { return }
      try await Task.sleep(for: .milliseconds(10))
    }
    throw URLError(.timedOut)
  }

  private func isolatedMemory() -> (memory: JamMemory, defaults: UserDefaults, secrets: JamInMemorySecretStore, cleanup: () -> Void) {
    let suite = UUID().uuidString
    let defaults = UserDefaults(suiteName: suite)!
    let secrets = JamInMemorySecretStore()
    return (JamMemory(defaults, secrets: secrets), defaults, secrets, { defaults.removePersistentDomain(forName: suite) })
  }

  // MARK: - 1 & 2. Optimistic hearts (forward & reverse races) + no double libraryRevision bump

  @Test("rapid multi-heart taps preserve earlier confirmed hearts until settled and absorb the matching poll without double refresh")
  func forwardHeartRaceAndSingleRevisionBump() async throws {
    let env = isolatedMemory()
    defer { env.cleanup(); LifecycleProtocol.reset() }
    let session = LifecycleProtocol.session { req in
      switch req.path {
      case "/api/v1/jam/join": return .json(joinJSON())
      case "/api/v1/jam/session": return .hold
      case let path where path.hasPrefix("/api/v1/jam/library/likes/"): return .json(#"{"ok":true}"#)
      default: return .json(#"{"ok":true,"version":13}"#)
      }
    }
    defer { session.invalidateAndCancel() }

    let gate = SleepGate()
    defer { gate.releaseAll() }
    let client = JamClient(
      invite(),
      memory: env.memory,
      session: session,
      heartSettleDelay: .milliseconds(120),
      heartCleanupSleep: { try await gate.sleep(for: $0) }
    )
    // Scope the poll to the test so cancellation finishes before the session is invalidated.
    async let _: Void = client.follow()
    try await eventually { client.canEditLibrary }
    try await eventually { LifecycleProtocol.held.withLock { $0.contains { $0.request.path == "/api/v1/jam/session" } } }

    let first = JamSave.track(TrackSummary(id: songA, title: "One", artistCredit: "Band", liked: false))
    let second = JamSave.track(TrackSummary(id: songB, title: "Two", artistCredit: "Band", liked: false))

    client.toggle(first)
    try await eventually { client.libraryRevision == 1 && gate.heldCount == 1 }
    let firstWait = try #require(gate.heldWaits.first)
    #expect(firstWait.delay == .milliseconds(120))
    #expect(client.liked(first))

    client.toggle(second)
    try await eventually { client.libraryRevision == 2 && !gate.isHeld(firstWait.id) && gate.heldCount == 1 }
    let secondWait = try #require(gate.heldWaits.first)
    #expect(secondWait.id != firstWait.id)
    #expect(secondWait.delay == .milliseconds(120))
    // Forward race fix: completing the second heart write must NOT wipe the first confirmed heart.
    #expect(client.liked(first))
    #expect(client.liked(second))

    // Matching poll arrives with libraryVersion 10 (covering both local edits): no double libraryRevision bump!
    #expect(LifecycleProtocol.releaseFirst(
      matching: { $0.path == "/api/v1/jam/session" },
      with: .json(snapshotJSON(libraryVersion: 10, includeQueue: false))
    ))
    try await eventually { client.live?.libraryVersion == 10 }
    #expect(client.libraryRevision == 2)
    // Both confirmed overrides stay intact during the settle window.
    #expect(client.liked(first))
    #expect(client.liked(second))
    #expect(gate.isHeld(secondWait.id))

    // Once the settle window elapses, confirmed overrides clean up cleanly instead of sticking.
    #expect(gate.releaseAll() == 1)
    try await eventually { client.heartStore.value(for: first.key) == nil && client.heartStore.value(for: second.key) == nil }
    #expect(gate.heldCount == 0)

    // An unrelated external server bump (libraryVersion 11) still bumps libraryRevision normally.
    try await eventually { LifecycleProtocol.held.withLock { $0.contains { $0.request.path == "/api/v1/jam/session" } } }
    #expect(LifecycleProtocol.releaseFirst(
      matching: { $0.path == "/api/v1/jam/session" },
      with: .json(snapshotJSON(libraryVersion: 11, includeQueue: false))
    ))
    try await eventually { client.libraryRevision == 3 }
    #expect(client.live?.libraryVersion == 11)
  }

  @Test("reverse race: poll observing libraryVersion while heart write is in flight does not stick override or double-bump")
  func reverseHeartRace() async throws {
    let env = isolatedMemory()
    defer { env.cleanup(); LifecycleProtocol.reset() }
    let session = LifecycleProtocol.session { req in
      switch req.path {
      case "/api/v1/jam/join": return .json(joinJSON())
      case "/api/v1/jam/session": return .hold
      case let path where path.hasPrefix("/api/v1/jam/library/likes/"): return .hold
      default: return .json(#"{"ok":true}"#)
      }
    }
    defer { session.invalidateAndCancel() }

    let gate = SleepGate()
    defer { gate.releaseAll() }
    let client = JamClient(
      invite(),
      memory: env.memory,
      session: session,
      heartSettleDelay: .milliseconds(80),
      heartCleanupSleep: { try await gate.sleep(for: $0) }
    )
    async let _: Void = client.follow()
    try await eventually { client.canEditLibrary }

    let track = JamSave.track(TrackSummary(id: songA, title: "One", artistCredit: "Band", liked: false))
    client.toggle(track)
    #expect(client.liked(track))
    try await eventually { LifecycleProtocol.held.withLock { $0.contains { $0.request.path.contains("/library/likes/") } } }
    try await eventually { LifecycleProtocol.held.withLock { $0.contains { $0.request.path == "/api/v1/jam/session" } } }

    // Poll observes libraryVersion 9 BEFORE the PUT /likes response returns.
    #expect(LifecycleProtocol.releaseFirst(
      matching: { $0.path == "/api/v1/jam/session" },
      with: .json(snapshotJSON(libraryVersion: 9, includeQueue: false))
    ))
    try await eventually { client.libraryRevision == 1 }
    // In-flight heart write is preserved while PUT is still pending.
    #expect(client.liked(track))
    #expect(gate.heldCount == 0)

    // Now PUT /likes returns 200 OK.
    #expect(LifecycleProtocol.releaseFirst(
      matching: { $0.path.contains("/library/likes/") },
      with: .json(#"{"ok":true}"#)
    ))
    try await eventually { gate.heldCount == 1 }
    let settleWait = try #require(gate.heldWaits.first)
    #expect(settleWait.delay == .milliseconds(80))
    // No second libraryRevision bump, and the confirmed override stays intact until settled.
    #expect(client.libraryRevision == 1)
    #expect(client.liked(track))

    // After the settle window, the override is cleaned up instead of sticking forever.
    #expect(gate.releaseAll() == 1)
    try await eventually { client.heartStore.value(for: track.key) == nil }
    #expect(client.libraryRevision == 1)
    #expect(gate.heldCount == 0)
  }

  @Test("external superseding libraryVersion clears confirmed heart overrides immediately")
  func externalLibraryVersionClearsConfirmedHeart() async throws {
    let env = isolatedMemory()
    defer { env.cleanup(); LifecycleProtocol.reset() }
    let session = LifecycleProtocol.session { req in
      switch req.path {
      case "/api/v1/jam/join": return .json(joinJSON())
      case "/api/v1/jam/session": return .hold
      case let path where path.hasPrefix("/api/v1/jam/library/likes/"): return .json(#"{"ok":true}"#)
      default: return .json(#"{"ok":true}"#)
      }
    }
    defer { session.invalidateAndCancel() }

    let gate = SleepGate()
    defer { gate.releaseAll() }
    let client = JamClient(
      invite(),
      memory: env.memory,
      session: session,
      heartSettleDelay: .seconds(5),
      heartCleanupSleep: { try await gate.sleep(for: $0) }
    )
    async let _: Void = client.follow()
    try await eventually { client.canEditLibrary }

    let track = JamSave.track(TrackSummary(id: songA, title: "One", artistCredit: "Band", liked: false))
    client.toggle(track)
    try await eventually { client.libraryRevision == 1 && gate.heldCount == 1 }
    let settleWait = try #require(gate.heldWaits.first)
    #expect(settleWait.delay == .seconds(5))
    #expect(client.heartStore.value(for: track.key) == true)

    // Host makes a separate edit (libraryVersion 10 > anticipated 9): overrides clear immediately.
    try await eventually { LifecycleProtocol.held.withLock { $0.contains { $0.request.path == "/api/v1/jam/session" } } }
    #expect(LifecycleProtocol.releaseFirst(
      matching: { $0.path == "/api/v1/jam/session" },
      with: .json(snapshotJSON(libraryVersion: 10, includeQueue: false))
    ))
    try await eventually { client.libraryRevision == 2 }
    #expect(client.heartStore.value(for: track.key) == nil)
    try await eventually { !gate.isHeld(settleWait.id) && gate.heldCount == 0 && gate.cancelledCount >= 1 }
  }

  @Test("deinit cancels a held heart cleanup sleep without retaining JamClient")
  func deinitCancelsHeldHeartCleanup() async throws {
    let env = isolatedMemory()
    defer { env.cleanup(); LifecycleProtocol.reset() }
    let gate = SleepGate()
    defer { gate.releaseAll() }
    let session = LifecycleProtocol.session { req in
      switch req.path {
      case "/api/v1/jam/join": return .json(joinJSON())
      case "/api/v1/jam/session": return .hold
      case let path where path.hasPrefix("/api/v1/jam/library/likes/"): return .json(#"{"ok":true}"#)
      default: return .json(#"{"ok":true}"#)
      }
    }
    defer { session.invalidateAndCancel() }

    let track = JamSave.track(TrackSummary(id: songA, title: "One", artistCredit: "Band", liked: false))
    weak var weakClient: JamClient?
    do {
      let client = JamClient(
        invite(),
        memory: env.memory,
        session: session,
        heartSettleDelay: .seconds(5),
        heartCleanupSleep: { try await gate.sleep(for: $0) }
      )
      weakClient = client
      async let _: Void = client.follow()
      try await eventually { client.canEditLibrary }
      client.toggle(track)
      try await eventually { client.libraryRevision == 1 && gate.heldCount == 1 }
    }

    try await eventually { weakClient == nil }
    try await eventually { gate.heldCount == 0 && gate.cancelledCount >= 1 }
  }

  @Test("confirmed heart override cleans up under the default settle sleep")
  func confirmedHeartCleansUpUnderDefaultSleep() async throws {
    let env = isolatedMemory()
    defer { env.cleanup(); LifecycleProtocol.reset() }
    let session = LifecycleProtocol.session { req in
      switch req.path {
      case "/api/v1/jam/join": return .json(joinJSON())
      case "/api/v1/jam/session": return .hold
      case let path where path.hasPrefix("/api/v1/jam/library/likes/"): return .json(#"{"ok":true}"#)
      default: return .json(#"{"ok":true}"#)
      }
    }
    defer { session.invalidateAndCancel() }

    let client = JamClient(invite(), memory: env.memory, session: session, heartSettleDelay: .milliseconds(60))
    async let _: Void = client.follow()
    try await eventually { client.canEditLibrary }

    let track = JamSave.track(TrackSummary(id: songA, title: "One", artistCredit: "Band", liked: false))
    let started = ContinuousClock.now
    client.toggle(track)
    try await eventually(timeoutMs: 3_000) {
      client.libraryRevision == 1 && client.heartStore.value(for: track.key) == nil
    }
    #expect(started.duration(to: ContinuousClock.now) >= .milliseconds(60))
  }

  @Test("no-op library edit clears anticipation after a subsequent poll returns the unchanged libraryVersion")
  func noOpLibraryEditDoesNotSwallowLaterHostEdit() async throws {
    let env = isolatedMemory()
    defer { env.cleanup(); LifecycleProtocol.reset() }
    let session = LifecycleProtocol.session { req in
      switch req.path {
      case "/api/v1/jam/join": return .json(joinJSON())
      case "/api/v1/jam/session": return .hold
      default: return .json(#"{"ok":true}"#)
      }
    }
    defer { session.invalidateAndCancel() }

    let client = JamClient(invite(), memory: env.memory, session: session)
    async let _: Void = client.follow()
    try await eventually { client.canEditLibrary }
    try await eventually { LifecycleProtocol.held.withLock { $0.contains { $0.request.path == "/api/v1/jam/session" } } }

    // Run a local edit that bumps libraryRevision locally (anticipating libraryVersion 9).
    let result: Bool? = await client.editLibrary { _ in true }
    #expect(result == true)
    #expect(client.libraryRevision == 1)

    // Poll #1 (started before the edit) returns unchanged libraryVersion 8.
    #expect(LifecycleProtocol.releaseFirst(
      matching: { $0.path == "/api/v1/jam/session" },
      with: .json(snapshotJSON(libraryVersion: 8, serverTime: 600, includeQueue: false))
    ))
    // Poll #2 (started strictly AFTER the edit) also returns libraryVersion 8 -> proves edit was a no-op.
    try await eventually { LifecycleProtocol.held.withLock { $0.contains { $0.request.path == "/api/v1/jam/session" } } }
    #expect(LifecycleProtocol.releaseFirst(
      matching: { $0.path == "/api/v1/jam/session" },
      with: .json(snapshotJSON(libraryVersion: 8, serverTime: 700, includeQueue: false))
    ))
    // Now host makes a real edit at libraryVersion 9 -> must NOT be swallowed!
    try await eventually { LifecycleProtocol.held.withLock { $0.contains { $0.request.path == "/api/v1/jam/session" } } }
    #expect(LifecycleProtocol.releaseFirst(
      matching: { $0.path == "/api/v1/jam/session" },
      with: .json(snapshotJSON(libraryVersion: 9, serverTime: 800, includeQueue: false))
    ))
    try await eventually { client.libraryRevision == 2 }
  }

  // MARK: - 3. Teardown & full command-chain cancellation

  @Test("finish cancels the currently running command and every earlier queued command in the chain")
  func finishCancelsFullCommandChain() async throws {
    let env = isolatedMemory()
    defer { env.cleanup(); LifecycleProtocol.reset() }
    let session = LifecycleProtocol.session { req in
      switch req.path {
      case "/api/v1/jam/join": return .json(joinJSON())
      case "/api/v1/jam/session": return .hold
      case "/api/v1/jam/command": return .hold
      default: return .json(#"{"ok":true}"#)
      }
    }
    defer { session.invalidateAndCancel() }

    let client = JamClient(invite(), memory: env.memory, session: session)
    async let _: Void = client.follow()
    try await eventually { client.connected }

    // Queue three commands: first hangs on HTTP, second & third wait behind it.
    client.send(.play())
    client.volume(0.8)
    client.send(.pause)

    try await eventually { LifecycleProtocol.held.withLock { $0.contains { $0.request.path == "/api/v1/jam/command" } } }
    #expect(LifecycleProtocol.requests.withLock { $0.filter { $0.path == "/api/v1/jam/command" }.count } == 1)

    // Session ends -> finish() must cancel BOTH the in-flight 1st command AND the queued 2nd/3rd commands.
    #expect(LifecycleProtocol.releaseFirst(
      matching: { $0.path == "/api/v1/jam/session" },
      with: .json(410, #"{"error":{"code":"jam_ended","message":"Ended"}}"#)
    ))
    try await eventually { client.ended?.code == "jam_ended" }
    try await eventually { LifecycleProtocol.cancelledPaths.withLock { $0.contains("/api/v1/jam/command") } }
    try await Task.sleep(for: .milliseconds(40))
    // Neither the 2nd nor 3rd command was ever sent!
    #expect(LifecycleProtocol.requests.withLock { $0.filter { $0.path == "/api/v1/jam/command" }.count } == 1)
  }

  @Test("deinit cancels in-flight background command, heart and hydration tasks so nothing outlives JamClient")
  func deinitCancelsBackgroundTasks() async throws {
    let env = isolatedMemory()
    defer { env.cleanup(); LifecycleProtocol.reset() }
    let session = LifecycleProtocol.session { req in
      switch req.path {
      case "/api/v1/jam/join": return .json(joinJSON())
      case "/api/v1/jam/session": return .hold
      case "/api/v1/jam/command": return .hold
      case "/api/v1/jam/tracks/summaries": return .hold
      case let path where path.hasPrefix("/api/v1/jam/library/likes/"): return .hold
      default: return .json(#"{"ok":true}"#)
      }
    }
    defer { session.invalidateAndCancel() }

    weak var weakClient: JamClient?
    do {
      let client = JamClient(invite(), memory: env.memory, session: session)
      weakClient = client
      let loop = Task { await client.follow() }
      try await eventually { client.connected }
      loop.cancel()
      await loop.value

      client.send(.play())
      client.request(QueueEntry(id: "e1", trackId: songA, durationMs: 10_000))
      client.toggle(.track(TrackSummary(id: songA, title: "One", artistCredit: "Band", liked: false)))
      try await eventually {
        LifecycleProtocol.held.withLock { list in
          list.contains { $0.request.path == "/api/v1/jam/command" }
            && list.contains { $0.request.path == "/api/v1/jam/tracks/summaries" }
            && list.contains { $0.request.path.hasPrefix("/api/v1/jam/library/likes/") }
        }
      }
    }

    try await eventually { weakClient == nil }
    try await eventually {
      LifecycleProtocol.cancelledPaths.withLock { paths in
        paths.contains("/api/v1/jam/command")
          && paths.contains("/api/v1/jam/tracks/summaries")
          && paths.contains { $0.hasPrefix("/api/v1/jam/library/likes/") }
      }
    }
  }

  @Test("dismantling a guest remote cancels both playback and queue loads without leaving the room")
  func dismantleCancelsListLoads() async throws {
    let env = isolatedMemory()
    defer { env.cleanup(); LifecycleProtocol.reset() }
    let session = LifecycleProtocol.session { req in
      if req.path.hasSuffix("/join") { return .json(joinJSON()) }
      return .hold
    }
    defer { session.invalidateAndCancel() }

    weak var weakClient: JamClient?
    do {
      let client = JamClient(invite(), memory: env.memory, session: session)
      weakClient = client
      let loop = Task { await client.follow() }
      defer { loop.cancel() }
      try await eventually { client.connected }

      let tracks = [TrackSummary(id: songA, title: "One", artistCredit: "Band")]
      let liked = JamSelection(tracks: tracks, context: .liked)
      client.playRow(liked, at: 0, continuing: false, remaining: JamSongPages(cursor: "second", list: .liked))
      let songs = JamSelection(tracks: tracks, context: .jamSongs)
      let pages = JamSongPages(cursor: "second", list: .library(.title))
      client.loadSelection(.enqueue("songs", .last), load: {
        try await pages.load(songs, enqueue: true, api: $0)
      }) { selection in
        client.send(.enqueue(tracks: selection.seeds, placement: .last), songs: selection.tracks)
      }

      try await eventually {
        LifecycleProtocol.held.withLock { list in
          list.contains { $0.request.path.hasSuffix("/library/liked") }
            && list.contains { $0.request.path.hasSuffix("/library/tracks") }
        }
      }
      loop.cancel()
      await loop.value
      client.dismantleRemote()
      #expect(env.memory.token(for: client.invitation) != nil)
    }
    try await eventually {
      LifecycleProtocol.cancelledPaths.withLock { paths in
        paths.contains { $0.hasSuffix("/library/liked") } && paths.contains { $0.hasSuffix("/library/tracks") }
      }
    }
    try await eventually { weakClient == nil }
    #expect(!LifecycleProtocol.requests.withLock { $0.contains { $0.path.hasSuffix("/command") || $0.path.hasSuffix("/leave") } })
  }

  // MARK: - 4. replay(_:) safety

  @Test("replay refuses cleanly when deviceName is nil without mutating the manual queue")
  func replayGuardsDeviceName() async throws {
    let env = isolatedMemory()
    defer { env.cleanup(); LifecycleProtocol.reset() }
    let session = LifecycleProtocol.session { req in
      switch req.path {
      case "/api/v1/jam/join": return .json(joinJSON(snapshot: snapshotJSON(deviceName: nil, outputId: nil)))
      case "/api/v1/jam/session": return .hold
      default: return .json(#"{"ok":true,"version":13}"#)
      }
    }
    defer { session.invalidateAndCancel() }

    let client = JamClient(invite(), memory: env.memory, session: session)
    async let _: Void = client.follow()
    try await eventually { client.connected }

    let track = TrackSummary(id: songA, title: "Sunrise", artistCredit: "June", durationMs: 16_000)
    client.replay(track)

    #expect(client.notice == "Ask the host to select a playback device.")
    #expect(client.live?.queue?.manual.isEmpty == true)
    #expect(client.live?.state.current?.id == "playing")
    try await Task.sleep(for: .milliseconds(40))
    #expect(LifecycleProtocol.requests.withLock { $0.filter { $0.path == "/api/v1/jam/command" }.isEmpty })
  }

  @Test("replay targets the newly enqueued entry via playQueueEntry even if another guest enqueues ahead of it")
  func replayUsesPlayQueueEntryAgainstConcurrentEnqueue() async throws {
    let env = isolatedMemory()
    defer { env.cleanup(); LifecycleProtocol.reset() }
    let session = LifecycleProtocol.session { req in
      switch req.path {
      case "/api/v1/jam/join": return .json(joinJSON())
      case "/api/v1/jam/session": return .hold
      case "/api/v1/jam/command": return .hold
      default: return .json(#"{"ok":true,"version":13}"#)
      }
    }
    defer { session.invalidateAndCancel() }

    let client = JamClient(invite(), memory: env.memory, session: session)
    async let _: Void = client.follow()
    try await eventually { client.connected }

    let track = TrackSummary(id: songA, title: "Sunrise", artistCredit: "June", durationMs: 16_000)
    client.replay(track)

    try await eventually { LifecycleProtocol.held.withLock { $0.contains { $0.request.path == "/api/v1/jam/command" } } }
    let firstCommand = try #require(LifecycleProtocol.requests.withLock { $0.first { $0.path == "/api/v1/jam/command" } })
    let enqueueId = try #require(firstCommand.json["commandId"] as? String)
    let expectedEntryId = "\(JamPrediction.scoped(enqueueId, participant: "person")).0"

    // Release enqueue, then simulate another guest inserting a different track at index 0 of manual!
    #expect(LifecycleProtocol.releaseFirst(
      matching: { $0.path == "/api/v1/jam/command" },
      with: .json(#"{"ok":true,"version":13}"#)
    ))
    let manualWithIntruder = #"""
      [
        {"id":"other-guest.0","trackId":"\#(songB)","durationMs":15000,"state":"ready"},
        {"id":"\#(expectedEntryId)","trackId":"\#(songA)","durationMs":16000,"state":"ready"}
      ]
      """#
    #expect(LifecycleProtocol.releaseFirst(
      matching: { $0.path == "/api/v1/jam/session" },
      with: .json(snapshotJSON(version: 14, queueVersion: 5, manualJSON: manualWithIntruder))
    ))

    try await eventually { LifecycleProtocol.requests.withLock { $0.filter { $0.path == "/api/v1/jam/command" }.count == 2 } }
    let commands = LifecycleProtocol.requests.withLock { $0.filter { $0.path == "/api/v1/jam/command" } }
    let secondBody = try #require(commands[1].json["command"] as? [String: Any])
    #expect(secondBody["type"] as? String == "playQueueEntry")
    #expect(secondBody["entryId"] as? String == expectedEntryId)
    // Optimistic state plays OUR song (songA), leaving the other guest's track intact in manual!
    #expect(client.live?.state.current?.id == expectedEntryId)
    #expect(client.live?.queue?.manual.map(\.id) == ["other-guest.0"])
  }

  // MARK: - 5. library_read_only protection from stale in-flight poll

  @Test("library_read_only ignores stale pre-change polls carrying allowLibraryEdits=true until a newer version arrives")
  func libraryReadOnlyProtectedFromStalePoll() async throws {
    let env = isolatedMemory()
    defer { env.cleanup(); LifecycleProtocol.reset() }
    let session = LifecycleProtocol.session { req in
      switch req.path {
      case "/api/v1/jam/join": return .json(joinJSON(snapshot: snapshotJSON(version: 12, libraryVersion: 8, allowLibraryEdits: true)))
      case "/api/v1/jam/session": return .hold
      case let path where path.hasPrefix("/api/v1/jam/library/"):
        return .json(403, #"{"error":{"code":"library_read_only","message":"View only"}}"#)
      default: return .json(#"{"ok":true}"#)
      }
    }
    defer { session.invalidateAndCancel() }

    let client = JamClient(invite(), memory: env.memory, session: session)
    async let _: Void = client.follow()
    try await eventually { client.canEditLibrary }

    let res: Void? = await client.editLibrary { try await $0.like(.track(TrackSummary(id: songA, title: "A", artistCredit: "")), liked: true) }
    #expect(res == nil)
    #expect(!client.canEditLibrary)

    // Stale in-flight poll with exact same version (12, lib 8) and allowLibraryEdits=true must NOT flip back!
    try await eventually { LifecycleProtocol.held.withLock { $0.contains { $0.request.path == "/api/v1/jam/session" } } }
    #expect(LifecycleProtocol.releaseFirst(
      matching: { $0.path == "/api/v1/jam/session" },
      with: .json(snapshotJSON(version: 12, libraryVersion: 8, allowLibraryEdits: true, serverTime: 600, includeQueue: false))
    ))
    try await Task.sleep(for: .milliseconds(30))
    #expect(!client.canEditLibrary)

    // Even a playback tick at version 13 with stale libraryVersion 8 must NOT flip allowLibraryEdits back to true!
    try await eventually { LifecycleProtocol.held.withLock { $0.contains { $0.request.path == "/api/v1/jam/session" } } }
    #expect(LifecycleProtocol.releaseFirst(
      matching: { $0.path == "/api/v1/jam/session" },
      with: .json(snapshotJSON(version: 13, libraryVersion: 8, allowLibraryEdits: true, serverTime: 700, includeQueue: false))
    ))
    try await eventually { client.live?.version == 13 }
    #expect(!client.canEditLibrary)

    // Strictly newer libraryVersion 9 with allowLibraryEdits=true DOES re-enable edits.
    try await eventually { LifecycleProtocol.held.withLock { $0.contains { $0.request.path == "/api/v1/jam/session" } } }
    #expect(LifecycleProtocol.releaseFirst(
      matching: { $0.path == "/api/v1/jam/session" },
      with: .json(snapshotJSON(version: 14, libraryVersion: 9, allowLibraryEdits: true, serverTime: 800, includeQueue: false))
    ))
    try await eventually { client.canEditLibrary }
  }

  @Test("library_read_only without libraryVersion ignores version <= floor and accepts strictly newer version")
  func libraryReadOnlyWithoutLibraryVersion() async throws {
    let env = isolatedMemory()
    defer { env.cleanup(); LifecycleProtocol.reset() }
    let session = LifecycleProtocol.session { req in
      switch req.path {
      case "/api/v1/jam/join":
        return .json(joinJSON(snapshot: snapshotJSON(version: 12, libraryVersion: nil, allowLibraryEdits: true)))
      case "/api/v1/jam/session": return .hold
      case let path where path.hasPrefix("/api/v1/jam/library/"):
        return .json(403, #"{"error":{"code":"library_read_only","message":"View only"}}"#)
      default: return .json(#"{"ok":true}"#)
      }
    }
    defer { session.invalidateAndCancel() }

    let client = JamClient(invite(), memory: env.memory, session: session)
    async let _: Void = client.follow()
    try await eventually { client.canEditLibrary }

    let _: Void? = await client.editLibrary { try await $0.like(.track(TrackSummary(id: songA, title: "A", artistCredit: "")), liked: true) }
    #expect(!client.canEditLibrary)

    let current = try #require(client.live?.state.current)
    let stale = JamSnapshot(
      version: 12, queueVersion: 4, libraryVersion: nil, allowLibraryEdits: true,
      serverTime: 600, hostName: "Host", members: [], deviceName: "Room",
      outputId: "room-output", volume: 0.5, state: SessionState(current: current), queue: nil
    )
    try client.accept(stale, received: Date())
    #expect(!client.canEditLibrary)

    let newer = JamSnapshot(
      version: 13, queueVersion: 4, libraryVersion: nil, allowLibraryEdits: true,
      serverTime: 700, hostName: "Host", members: [], deviceName: "Room",
      outputId: "room-output", volume: 0.5, state: SessionState(current: current), queue: nil
    )
    try client.accept(newer, received: Date())
    #expect(client.canEditLibrary)
  }

  // MARK: - 6. Queue .preparing -> .ready detection

  @Test("preparing to ready refreshes the current and all upcoming lists without refreshing a different current entry")
  func preparingToReadyDetection() async throws {
    let env = isolatedMemory()
    defer { env.cleanup(); LifecycleProtocol.reset() }
    let phase = Mutex("initial")
    let session = LifecycleProtocol.session { req in
      switch req.path {
      case "/api/v1/jam/join":
        return .json(joinJSON(snapshot: snapshotJSON(
          version: 1, queueVersion: 1,
          currentJSON: #"{"id":"cur-1","trackId":"t-cur","durationMs":10000,"state":"preparing"}"#,
          manualJSON: #"[{"id":"man-1","trackId":"t-man","durationMs":10000,"state":"preparing"}]"#,
          queueJSON: #"[{"id":"que-1","trackId":"t-que","durationMs":10000,"state":"preparing"}]"#
        )))
      case "/api/v1/jam/session": return .hold
      case "/api/v1/jam/tracks/summaries":
        let tag = phase.withLock { $0 }
        let requested = ((req.json["tracks"] as? [[String: Any]]) ?? []).compactMap { $0["id"] as? String }
        let tracks = requested.map { id in
          #"{"id":"\#(id)","title":"\#(tag)-\#(id)","artists":[],"availability":"server"}"#
        }.joined(separator: ",")
        let ids = requested.map { #""\#($0)""# }.joined(separator: ",")
        return .json(#"{"requestedIds":[\#(ids)],"tracks":[\#(tracks)]}"#)
      default: return .json(#"{"ok":true}"#)
      }
    }
    defer { session.invalidateAndCancel() }

    let client = JamClient(invite(), memory: env.memory, session: session)
    async let _: Void = client.follow()
    try await eventually { client.connected }

    let curEntry = QueueEntry(id: "cur-1", trackId: "t-cur", durationMs: 10_000, state: .preparing)
    let manEntry = QueueEntry(id: "man-1", trackId: "t-man", durationMs: 10_000, state: .preparing)
    let queEntry = QueueEntry(id: "que-1", trackId: "t-que", durationMs: 10_000, state: .preparing)
    let autoplay = QueueEntry(id: "auto-1", trackId: "t-auto", durationMs: 10_000, state: .preparing)
    let otherEntry = QueueEntry(id: "cur-other", trackId: "t-other", durationMs: 10_000, state: .ready)
    for e in [curEntry, manEntry, queEntry, otherEntry, autoplay] { client.request(e) }
    try await eventually { client.summary(queEntry)?.title == "initial-t-que" && client.summary(otherEntry)?.title == "initial-t-other" }

    let summariesBeforeSkip = LifecycleProtocol.requests.withLock { $0.filter { $0.path.hasSuffix("/summaries") }.count }
    phase.withLock { $0 = "ready" }

    // Changing current from cur-1 (.preparing) to a DIFFERENT entry cur-other (.ready) must NOT spuriously refresh cur-other.
    let skipped = JamSnapshot(
      version: 2, queueVersion: 2, libraryVersion: 8, allowLibraryEdits: true, serverTime: 600,
      hostName: "Host", members: [], deviceName: "Room", outputId: "room-output", volume: 0.5,
      state: SessionState(current: otherEntry),
      queue: SessionQueue(manual: [manEntry], queue: [queEntry])
    )
    try client.accept(skipped, received: Date())
    try await Task.sleep(for: .milliseconds(50))
    #expect(LifecycleProtocol.requests.withLock { $0.filter { $0.path.hasSuffix("/summaries") }.count } == summariesBeforeSkip)
    #expect(client.summary(otherEntry)?.title == "initial-t-other")

    // Restore cur-1 and include an autoplay suggestion with a cached summary.
    let backToPreparing = JamSnapshot(
      version: 3, queueVersion: 3, libraryVersion: 8, allowLibraryEdits: true, serverTime: 700,
      hostName: "Host", members: [], deviceName: "Room", outputId: "room-output", volume: 0.5,
      state: SessionState(current: curEntry, autoplay: true),
      queue: SessionQueue(manual: [manEntry], queue: [queEntry], autoplayQueue: [autoplay])
    )
    try client.accept(backToPreparing, received: Date())

    let allReady = JamSnapshot(
      version: 4, queueVersion: 4, libraryVersion: 8, allowLibraryEdits: true, serverTime: 800,
      hostName: "Host", members: [], deviceName: "Room", outputId: "room-output", volume: 0.5,
      state: SessionState(current: QueueEntry(id: "cur-1", trackId: "t-cur", durationMs: 10_000, state: .ready), autoplay: true),
      queue: SessionQueue(
        manual: [QueueEntry(id: "man-1", trackId: "t-man", durationMs: 10_000, state: .ready)],
        queue: [QueueEntry(id: "que-1", trackId: "t-que", durationMs: 10_000, state: .ready)],
        autoplayQueue: [QueueEntry(id: "auto-1", trackId: "t-auto", durationMs: 10_000, state: .ready)]
      )
    )
    try client.accept(allReady, received: Date())

    try await eventually {
      client.summary(curEntry)?.title == "ready-t-cur"
        && client.summary(manEntry)?.title == "ready-t-man"
        && client.summary(queEntry)?.title == "ready-t-que"
    }
    #expect(client.currentSummary?.title == "ready-t-cur")
    #expect(client.summary(autoplay)?.title == "ready-t-auto")

    // A change to the playing entry alone does not advance the queue version.
    phase.withLock { $0 = "state-only" }
    for (version, state) in [(5, "preparing"), (6, "ready")] {
      let json = snapshotJSON(
        version: version, queueVersion: 4,
        currentJSON: #"{"id":"cur-1","trackId":"t-cur","durationMs":10000,"state":"\#(state)"}"#,
        includeQueue: false
      )
      try client.accept(JSONDecoder().decode(JamSnapshot.self, from: Data(json.utf8)), received: Date())
    }
    try await eventually { client.currentSummary?.title == "state-only-t-cur" }
    #expect(client.summary(autoplay)?.title == "ready-t-auto")
  }

  @Test("repeated visible ranges share the active summary request while explicit refreshes still run")
  func overlappingSummaryRequests() async throws {
    let env = isolatedMemory()
    defer { env.cleanup(); LifecycleProtocol.reset() }
    let session = LifecycleProtocol.session { req in
      req.path.hasSuffix("/join") ? .json(joinJSON()) : .hold
    }
    defer { session.invalidateAndCancel() }
    let client = JamClient(invite(), memory: env.memory, session: session)
    async let _: Void = client.follow()
    try await eventually { client.connected }

    let rows = (0..<50).map { QueueEntry(id: "entry-\($0)", trackId: "song-\($0)", durationMs: 10_000) }
    for row in rows { client.request(row) }
    func batch() -> [String]? {
      let request = LifecycleProtocol.held.withLock { $0.first { $0.request.path.hasSuffix("/summaries") }?.request }
      return (request?.json["tracks"] as? [[String: String]])?.compactMap { $0["id"] }
    }
    try await eventually { batch()?.count == rows.count }
    // A second range report repeats the first screen and exposes one new row.
    for row in rows { client.request(row) }
    client.request(QueueEntry(id: "new", trackId: "another", durationMs: 10_000))
    client.request(rows[0], refresh: true)
    #expect(LifecycleProtocol.releaseFirst(
      matching: { $0.path.hasSuffix("/summaries") },
      with: .json(#"{"requestedIds":[],"tracks":[]}"#)
    ))
    try await eventually { batch() != nil }
    #expect(batch()?.sorted() == ["another", "song-0"])
  }

  // MARK: - 7. Safe TrackSummariesResponse matching in hydrate()

  @Test("hydrate matches tracks by ID when Lossy decode drops an entry and maps aliases only when counts align")
  func safeTrackSummariesMatching() async throws {
    let env = isolatedMemory()
    defer { env.cleanup(); LifecycleProtocol.reset() }
    let mode = Mutex("lossy")
    let session = LifecycleProtocol.session { req in
      switch req.path {
      case "/api/v1/jam/join": return .json(joinJSON())
      case "/api/v1/jam/session": return .hold
      case "/api/v1/jam/tracks/summaries":
        switch mode.withLock({ $0 }) {
        case "lossy":
          // First track is malformed (missing required `title`), so @Lossy drops it:
          // requestedIds has 3 entries, tracks decodes to 2 entries!
          return .json(#"""
            {
              "requestedIds": ["t1", "t2", "t3"],
              "tracks": [
                {"id": "t1"},
                {"id": "t2", "title": "Track Two", "artists": []},
                {"id": "t3", "title": "Track Three", "artists": []}
              ]
            }
            """#)
        case "alias":
          // Aligned counts (2 == 2): old-id redirects to canonical-id.
          return .json(#"""
            {
              "requestedIds": ["old-id", "direct-id"],
              "tracks": [
                {"id": "canonical-id", "title": "Merged Track", "artists": []},
                {"id": "direct-id", "title": "Direct Track", "artists": []}
              ]
            }
            """#)
        default:
          // Same track ID across two distinct album contexts.
          return .json(#"""
            {
              "requestedIds": ["dup", "dup"],
              "tracks": [
                {"id": "dup", "title": "Dup Single", "artists": [], "album": {"id": "alb-2", "title": "Single"}},
                {"id": "dup", "title": "Dup Album", "artists": [], "album": {"id": "alb-1", "title": "LP"}}
              ]
            }
            """#)
        }
      default: return .json(#"{"ok":true}"#)
      }
    }
    defer { session.invalidateAndCancel() }

    let client = JamClient(invite(), memory: env.memory, session: session)
    async let _: Void = client.follow()
    try await eventually { client.connected }

    // 7a: Count mismatch must NOT shift t2 onto t1 or t3 onto t2!
    let e1 = QueueEntry(id: "e1", trackId: "t1", durationMs: 1000)
    let e2 = QueueEntry(id: "e2", trackId: "t2", durationMs: 1000)
    let e3 = QueueEntry(id: "e3", trackId: "t3", durationMs: 1000)
    for e in [e1, e2, e3] { client.request(e) }
    try await eventually { client.summary(e1) != nil && client.summary(e2) != nil && client.summary(e3) != nil }
    #expect(client.summary(e1)?.title == "Song Unavailable")
    #expect(client.summary(e1)?.availability == TrackAvailability.none)
    #expect(client.summary(e2)?.id == "t2" && client.summary(e2)?.title == "Track Two")
    #expect(client.summary(e3)?.id == "t3" && client.summary(e3)?.title == "Track Three")

    // 7b: Merged/redirected alias maps when counts align.
    mode.withLock { $0 = "alias" }
    let oldEntry = QueueEntry(id: "e-old", trackId: "old-id", durationMs: 1000)
    let directEntry = QueueEntry(id: "e-dir", trackId: "direct-id", durationMs: 1000)
    client.request(oldEntry)
    client.request(directEntry)
    try await eventually { client.summary(oldEntry) != nil && client.summary(directEntry) != nil }
    #expect(client.summary(oldEntry)?.id == "canonical-id" && client.summary(oldEntry)?.title == "Merged Track")
    #expect(client.summary(directEntry)?.id == "direct-id" && client.summary(directEntry)?.title == "Direct Track")

    // 7c: Same track ID with two albums preserves exact (id, albumId) mapping even if returned reversed.
    mode.withLock { $0 = "albums" }
    let dup1 = QueueEntry(id: "d1", trackId: "dup", albumId: "alb-1", durationMs: 1000)
    let dup2 = QueueEntry(id: "d2", trackId: "dup", albumId: "alb-2", durationMs: 1000)
    client.request(dup1)
    client.request(dup2)
    try await eventually { client.summary(dup1) != nil && client.summary(dup2) != nil }
    #expect(client.summary(dup1)?.title == "Dup Album")
    #expect(client.summary(dup2)?.title == "Dup Single")
  }

  // MARK: - 8. Reliability & Hydration fixes

  @Test("leave awaits POST /leave before wiping token and UI, and bounds slow networks with a timeout")
  func leaveAwaitsAndTimesOut() async throws {
    // 8a-1: waits for POST /leave before wiping token/UI
    do {
      let env = isolatedMemory()
      defer { env.cleanup(); LifecycleProtocol.reset() }
      let session = LifecycleProtocol.session { req in
        switch req.path {
        case "/api/v1/jam/join": return .json(joinJSON())
        case "/api/v1/jam/session": return .hold
        case "/api/v1/jam/leave": return .hold
        default: return .json(#"{"ok":true}"#)
        }
      }
      defer { session.invalidateAndCancel() }

      let client = JamClient(invite(), memory: env.memory, session: session, leaveTimeout: .seconds(5))
      async let _: Void = client.follow()
      try await eventually { client.connected }

      let leaveTask = Task { await client.leave() }
      try await eventually { LifecycleProtocol.held.withLock { $0.contains { $0.request.path == "/api/v1/jam/leave" } } }

      // While POST /leave is still in flight, token and live UI have NOT been wiped yet.
      #expect(client.api.token == "participant-key")
      #expect(client.ended == nil)
      #expect(client.live != nil)

      #expect(LifecycleProtocol.releaseFirst(matching: { $0.path == "/api/v1/jam/leave" }, with: .json(#"{"ok":true}"#)))
      await leaveTask.value

      #expect(client.ended?.code == "left")
      #expect(client.api.token == nil)
      #expect(client.live == nil)
      #expect(env.memory.token(for: invite()) == nil)
    }

    // 8a-2: bounded timeout finishes cleanly when POST /leave hangs
    do {
      let env = isolatedMemory()
      defer { env.cleanup(); LifecycleProtocol.reset() }
      let session = LifecycleProtocol.session { req in
        switch req.path {
        case "/api/v1/jam/join": return .json(joinJSON())
        case "/api/v1/jam/session": return .hold
        case "/api/v1/jam/leave": return .hold
        default: return .json(#"{"ok":true}"#)
        }
      }
      defer { session.invalidateAndCancel() }

      let client = JamClient(invite(), memory: env.memory, session: session, leaveTimeout: .milliseconds(80))
      async let _: Void = client.follow()
      try await eventually { client.connected }

      let started = ContinuousClock.now
      await client.leave()
      let elapsed = started.duration(to: ContinuousClock.now)

      #expect(elapsed < .seconds(1))
      #expect(client.ended?.code == "left")
      #expect(client.api.token == nil)
      #expect(client.live == nil)
      try await eventually { LifecycleProtocol.cancelledPaths.withLock { $0.contains("/api/v1/jam/leave") } }
    }
  }

  @Test("follow clears stale unreachable notice on a clean poll while preserving specific server notices")
  func clearsStaleUnreachableNoticeOnly() async throws {
    let env = isolatedMemory()
    defer { env.cleanup(); LifecycleProtocol.reset() }
    let commandFailure = Mutex<MockResponse>(.fail(.notConnectedToInternet))
    let session = LifecycleProtocol.session { req in
      switch req.path {
      case "/api/v1/jam/join": return .json(joinJSON())
      case "/api/v1/jam/session": return .hold
      case "/api/v1/jam/command": return commandFailure.withLock { $0 }
      default: return .json(#"{"ok":true}"#)
      }
    }
    defer { session.invalidateAndCancel() }

    let client = JamClient(invite(), memory: env.memory, session: session)
    async let _: Void = client.follow()
    try await eventually { client.connected }
    try await eventually { LifecycleProtocol.held.withLock { $0.contains { $0.request.path == "/api/v1/jam/session" } } }

    // Network error sets the generic unreachable notice.
    client.send(.play())
    try await eventually { client.notice == "Couldn’t reach the host. Try again." }

    // Clean poll clears the stale unreachable notice.
    #expect(LifecycleProtocol.releaseFirst(
      matching: { $0.path == "/api/v1/jam/session" },
      with: .json(snapshotJSON(version: 12, serverTime: 600, includeQueue: false))
    ))
    try await eventually { client.notice == nil }

    // A specific server error notice (e.g. queue_full) is NOT wiped by a routine poll.
    commandFailure.withLock { $0 = .json(409, #"{"error":{"code":"queue_full","message":"Full"}}"#) }
    try await eventually { LifecycleProtocol.held.withLock { $0.contains { $0.request.path == "/api/v1/jam/session" } } }
    client.send(.play())
    try await eventually { client.notice == "The queue is full. Remove a song first." }

    #expect(LifecycleProtocol.releaseFirst(
      matching: { $0.path == "/api/v1/jam/session" },
      with: .json(snapshotJSON(version: 12, serverTime: 700, includeQueue: false))
    ))
    try await Task.sleep(for: .milliseconds(40))
    #expect(client.notice == "The queue is full. Remove a song first.")
  }

  @Test("follow does not hydrate pending tracks before receiving a fresh snapshot")
  func noPreSnapshotHydration() async throws {
    let env = isolatedMemory()
    defer { env.cleanup(); LifecycleProtocol.reset() }
    let reconnectCount = Mutex(0)
    let session = LifecycleProtocol.session { req in
      switch req.path {
      case "/api/v1/jam/join": return .json(joinJSON())
      case "/api/v1/jam/session":
        let n = reconnectCount.withLock { c -> Int in c += 1; return c }
        return n == 1 ? .fail(.notConnectedToInternet) : .hold
      case "/api/v1/jam/tracks/summaries":
        return .json(#"{"requestedIds":["a"],"tracks":[{"id":"a","title":"Song A","artists":[]}]}"#)
      default: return .json(#"{"ok":true}"#)
      }
    }
    defer { session.invalidateAndCancel() }

    let client = JamClient(invite(), memory: env.memory, session: session)
    let firstLoop = Task { await client.follow() }
    try await eventually { client.disconnected }
    firstLoop.cancel()
    await firstLoop.value

    let pendingEntry = QueueEntry(id: "row-a", trackId: "a", durationMs: 5_000)
    client.request(pendingEntry)
    async let _: Void = client.follow()
    try await eventually { LifecycleProtocol.held.withLock { $0.contains { $0.request.path == "/api/v1/jam/session" } } }

    // Wait longer than the 20ms hydration debounce: summaries MUST NOT be fetched before the fresh snapshot returns!
    try await Task.sleep(for: .milliseconds(70))
    #expect(LifecycleProtocol.requests.withLock { $0.filter { $0.path.hasSuffix("/summaries") }.isEmpty })

    // Once the fresh snapshot arrives, pending tracks hydrate immediately.
    #expect(LifecycleProtocol.releaseFirst(
      matching: { $0.path == "/api/v1/jam/session" },
      with: .json(snapshotJSON(version: 13, includeQueue: false))
    ))
    try await eventually { client.summary(pendingEntry)?.title == "Song A" }
  }

  @Test("monotonic clock advances with ContinuousClock and compensates immediate snapshot RTT without shifting on held polls")
  func monotonicClockAndRTT() async throws {
    let env = isolatedMemory()
    defer { env.cleanup(); LifecycleProtocol.reset() }
    let session = LifecycleProtocol.session { req in
      switch req.path {
      case "/api/v1/jam/join": return .hold
      case "/api/v1/jam/session": return .hold
      default: return .json(#"{"ok":true}"#)
      }
    }
    defer { session.invalidateAndCancel() }

    let client = JamClient(invite(), memory: env.memory, session: session)
    async let _: Void = client.follow()

    try await eventually { LifecycleProtocol.held.withLock { $0.contains { $0.request.path == "/api/v1/jam/join" } } }
    // Delay the immediate join response by ~80ms so half-RTT is ~40ms.
    try await Task.sleep(for: .milliseconds(80))
    #expect(LifecycleProtocol.releaseFirst(
      matching: { $0.path == "/api/v1/jam/join" },
      with: .json(joinJSON(snapshot: snapshotJSON(
        version: 12, serverTime: 10_000,
        currentJSON: #"{"id":"playing","trackId":"song","durationMs":60000,"state":"ready"}"#
      )))
    ))
    try await eventually { client.connected }

    let firstServerNow = client.serverNow
    #expect(firstServerNow >= 10_030 && firstServerNow < 10_300)

    // Monotonic elapsed time advances serverNow even without new snapshots.
    try await Task.sleep(for: .milliseconds(50))
    let laterServerNow = client.serverNow
    #expect(laterServerNow - firstServerNow >= 40)

    // A held poll must exclude the wait from its round-trip correction.
    try await eventually { LifecycleProtocol.held.withLock { $0.contains { $0.request.path == "/api/v1/jam/session" } } }
    try await Task.sleep(for: .milliseconds(120))
    let releasedAt = ContinuousClock.now
    #expect(LifecycleProtocol.releaseFirst(
      matching: { $0.path == "/api/v1/jam/session" },
      with: .json(snapshotJSON(version: 12, serverTime: 20_000, includeQueue: false))
    ))
    try await eventually { client.serverNow >= 19_900 }
    // The client clock advances while the test waits to run again. Only time since
    // releasing the response can account for progress beyond the snapshot time.
    let advanceMs = client.serverNow - 20_000
    let elapsedMs = releasedAt.duration(to: .now) / .milliseconds(1)
    #expect(advanceMs >= 0)
    #expect(advanceMs <= elapsedMs)
  }

  @Test("hydration backs off exponentially, ignores scroll repeats for failing IDs, and resets on new IDs")
  func hydrationExponentialBackoff() async throws {
    let env = isolatedMemory()
    defer { env.cleanup(); LifecycleProtocol.reset() }
    let failSummaries = Mutex(true)
    let summaryRequests = Mutex(0)
    let gate = SleepGate()
    defer { gate.releaseAll() }
    let session = LifecycleProtocol.session { req in
      switch req.path {
      case "/api/v1/jam/join": return .json(joinJSON())
      case "/api/v1/jam/session": return .hold
      case "/api/v1/jam/tracks/summaries":
        summaryRequests.withLock { $0 += 1 }
        if failSummaries.withLock({ $0 }) {
          return .json(503, #"{"error":{"code":"unavailable","message":"Busy"}}"#)
        }
        return .hold
      default: return .json(#"{"ok":true}"#)
      }
    }
    defer { session.invalidateAndCancel() }

    let client = JamClient(
      invite(),
      memory: env.memory,
      session: session,
      hydrationBaseBackoff: .seconds(10),
      hydrationMaxBackoff: .seconds(40),
      hydrationRetrySleep: { try await gate.sleep(from: $0, delay: $1) }
    )
    async let _: Void = client.follow()
    try await eventually { client.connected }

    let entryA = QueueEntry(id: "e-a", trackId: "a", durationMs: 5_000)
    let entryB = QueueEntry(id: "e-b", trackId: "b", durationMs: 5_000)

    // Failure 1 schedules the base backoff delay.
    let before1 = ContinuousClock.now
    client.request(entryA)
    try await eventually { gate.waits.count == 1 }
    let wait1 = gate.waits[0]
    #expect(wait1.delay == .seconds(10))
    #expect(wait1.start >= before1 && wait1.start <= wait1.entered)
    #expect(summaryRequests.withLock { $0 } == 1)
    #expect(gate.heldCount == 1)
    #expect(gate.cancelledCount == 0)

    // Scroll-driven repeated requests for already-failing track "a" must not schedule a fresh fetch
    // or cancel the held retry gate.
    for _ in 0..<5 { client.request(entryA) }
    try await Task.sleep(for: .milliseconds(50))
    #expect(summaryRequests.withLock { $0 } == 1)
    #expect(gate.waits.count == 1)
    #expect(gate.heldCount == 1)
    #expect(gate.cancelledCount == 0)

    // Failures 2, 3 and 4 verify exact exponential growth and capping at hydrationMaxBackoff.
    for (index, expected) in [(2, Duration.seconds(20)), (3, Duration.seconds(40)), (4, Duration.seconds(40))] {
      let before = ContinuousClock.now
      #expect(gate.releaseAll() == 1)
      try await eventually { gate.waits.count == index }
      let wait = gate.waits[index - 1]
      #expect(wait.delay == expected)
      #expect(wait.start >= before && wait.start <= wait.entered)
      #expect(summaryRequests.withLock { $0 } == index)
      #expect(gate.heldCount == 1)
      #expect(gate.cancelledCount == 0)
    }

    // Requesting a new track ID while the retry gate is held cancels it without manual release
    // and schedules a fetch that hydrates both tracks.
    failSummaries.withLock { $0 = false }
    client.request(entryB)
    try await eventually { gate.cancelledCount == 1 && gate.heldCount == 0 }
    try await eventually { LifecycleProtocol.held.withLock { $0.contains { $0.request.path == "/api/v1/jam/tracks/summaries" } } }
    #expect(LifecycleProtocol.releaseFirst(
      matching: { $0.path == "/api/v1/jam/tracks/summaries" },
      with: .json(#"{"requestedIds":["a","b"],"tracks":[{"id":"a","title":"A","artists":[]},{"id":"b","title":"B","artists":[]}]}"#)
    ))
    try await eventually { client.summary(entryA)?.title == "A" && client.summary(entryB)?.title == "B" }
    #expect(gate.waits.count == 4)
    #expect(summaryRequests.withLock { $0 } == 5)
  }

  @Test("deinit cancels a held hydration retry sleep without retaining JamClient")
  func deinitCancelsHeldHydrationRetry() async throws {
    let env = isolatedMemory()
    defer { env.cleanup(); LifecycleProtocol.reset() }
    let gate = SleepGate()
    defer { gate.releaseAll() }
    let session = LifecycleProtocol.session { req in
      switch req.path {
      case "/api/v1/jam/join": return .json(joinJSON())
      case "/api/v1/jam/session": return .hold
      case "/api/v1/jam/tracks/summaries":
        return .json(503, #"{"error":{"code":"unavailable","message":"Busy"}}"#)
      default: return .json(#"{"ok":true}"#)
      }
    }
    defer { session.invalidateAndCancel() }

    weak var weakClient: JamClient?
    do {
      let client = JamClient(
        invite(),
        memory: env.memory,
        session: session,
        hydrationBaseBackoff: .seconds(10),
        hydrationMaxBackoff: .seconds(40),
        hydrationRetrySleep: { try await gate.sleep(from: $0, delay: $1) }
      )
      weakClient = client
      async let _: Void = client.follow()
      try await eventually { client.connected }
      client.request(QueueEntry(id: "e-a", trackId: "a", durationMs: 5_000))
      try await eventually { gate.waits.count == 1 && gate.heldCount == 1 }
    }

    try await eventually { weakClient == nil }
    try await eventually { gate.cancelledCount == 1 && gate.heldCount == 0 }
  }

  @Test("hydration retries and recovers under the default retry sleep without new requests")
  func hydrationRecoversUnderDefaultRetrySleep() async throws {
    let env = isolatedMemory()
    defer { env.cleanup(); LifecycleProtocol.reset() }
    let attempts = Mutex<[ContinuousClock.Instant]>([])
    let session = LifecycleProtocol.session { req in
      switch req.path {
      case "/api/v1/jam/join": return .json(joinJSON())
      case "/api/v1/jam/session": return .hold
      case "/api/v1/jam/tracks/summaries":
        let count = attempts.withLock { list -> Int in
          list.append(ContinuousClock.now)
          return list.count
        }
        if count == 1 {
          return .json(503, #"{"error":{"code":"unavailable","message":"Busy"}}"#)
        }
        return .json(#"{"requestedIds":["a"],"tracks":[{"id":"a","title":"Recovered","artists":[]}]}"#)
      default: return .json(#"{"ok":true}"#)
      }
    }
    defer { session.invalidateAndCancel() }

    let client = JamClient(
      invite(),
      memory: env.memory,
      session: session,
      hydrationBaseBackoff: .milliseconds(60),
      hydrationMaxBackoff: .milliseconds(240)
    )
    async let _: Void = client.follow()
    try await eventually { client.connected }

    let entryA = QueueEntry(id: "e-a", trackId: "a", durationMs: 5_000)
    client.request(entryA)
    try await eventually(timeoutMs: 3_000) { client.summary(entryA)?.title == "Recovered" }

    let recorded = attempts.withLock { $0 }
    #expect(recorded.count == 2)
    #expect(recorded[0].duration(to: recorded[1]) >= .milliseconds(60))
  }

  @Test("reconnecting resets active hydration backoff so pending tracks hydrate right away")
  func hydrationBackoffResetsOnReconnect() async throws {
    let env = isolatedMemory()
    defer { env.cleanup(); LifecycleProtocol.reset() }
    let failSummaries = Mutex(true)
    let session = LifecycleProtocol.session { req in
      switch req.path {
      case "/api/v1/jam/join": return .json(joinJSON())
      case "/api/v1/jam/session": return .hold
      case "/api/v1/jam/tracks/summaries":
        if failSummaries.withLock({ $0 }) {
          return .json(503, #"{"error":{"code":"unavailable","message":"Busy"}}"#)
        }
        return .json(#"{"requestedIds":["a"],"tracks":[{"id":"a","title":"Recovered","artists":[]}]}"#)
      default: return .json(#"{"ok":true}"#)
      }
    }
    defer { session.invalidateAndCancel() }

    let client = JamClient(
      invite(),
      memory: env.memory,
      session: session,
      hydrationBaseBackoff: .seconds(5),
      hydrationMaxBackoff: .seconds(30)
    )
    async let _: Void = client.follow()
    try await eventually { client.connected }
    try await eventually { LifecycleProtocol.held.withLock { $0.contains { $0.request.path == "/api/v1/jam/session" } } }

    let entryA = QueueEntry(id: "e-a", trackId: "a", durationMs: 5_000)
    client.request(entryA)
    try await eventually { LifecycleProtocol.requests.withLock { $0.filter { $0.path.hasSuffix("/summaries") }.count == 1 } }

    // Track "a" is now under a 5-second backoff. Simulate disconnect + reconnect.
    failSummaries.withLock { $0 = false }
    #expect(LifecycleProtocol.releaseFirst(
      matching: { $0.path == "/api/v1/jam/session" },
      with: .fail(.notConnectedToInternet)
    ))
    try await eventually { client.disconnected }
    // Wait for reconnect poll to be sent (after 1s retry) and deliver a fresh snapshot.
    try await eventually(timeoutMs: 3_000) { LifecycleProtocol.held.withLock { $0.contains { $0.request.path == "/api/v1/jam/session" } } }
    let reconnected = ContinuousClock.now
    #expect(LifecycleProtocol.releaseFirst(
      matching: { $0.path == "/api/v1/jam/session" },
      with: .json(snapshotJSON(version: 13, includeQueue: false))
    ))
    try await eventually { client.summary(entryA)?.title == "Recovered" }
    // Hydrated immediately on reconnect instead of waiting out the 5-second backoff!
    #expect(reconnected.duration(to: ContinuousClock.now) < .milliseconds(500))
  }

  // MARK: - 9. JamMemory secure storage & legacy UserDefaults migration

  @Test("JamMemory migrates legacy UserDefaults tokens and resume URL into secret store and deletes plaintext defaults")
  func memoryKeychainMigrationAndIsolation() throws {
    let suite = UUID().uuidString
    let defaults = UserDefaults(suiteName: suite)!
    defer { defaults.removePersistentDomain(forName: suite) }

    let first = invite()
    let bridged = try #require(JamInvitation(
      URL(string: "https://jam.squirmy.fm/s/second.example.test/\(first.token)"),
      domains: ["jam.squirmy.fm"]
    ))

    // Seed legacy plaintext UserDefaults entries.
    defaults.set([["url": first.url.absoluteString, "token": "legacy-secret"]], forKey: "Squirmy.ListenTogether.joins")
    defaults.set(first.invocationURL.absoluteString, forKey: "Squirmy.ListenTogether.resume")

    let secrets = JamInMemorySecretStore()
    let memory = JamMemory(defaults, secrets: secrets)

    // Legacy entries migrated cleanly into the secret store and deleted from UserDefaults.
    #expect(memory.token(for: first) == "legacy-secret")
    #expect(memory.lastURL == first.invocationURL)
    #expect(defaults.object(forKey: "Squirmy.ListenTogether.joins") == nil)
    #expect(defaults.object(forKey: "Squirmy.ListenTogether.resume") == nil)
    #expect(secrets.read("Squirmy.ListenTogether.joins") != nil)
    #expect(secrets.read("Squirmy.ListenTogether.resume") != nil)

    // Subsequent writes stay strictly in the secret store, never writing tokens back to UserDefaults.
    memory.remember(bridged, token: "fresh-secret")
    #expect(memory.token(for: bridged) == "fresh-secret")
    #expect(memory.lastURL == bridged.invocationURL)
    #expect(defaults.object(forKey: "Squirmy.ListenTogether.joins") == nil)
    #expect(defaults.object(forKey: "Squirmy.ListenTogether.resume") == nil)

    // Stale legacy UserDefaults reappearing cannot overwrite newer secret store records, and still gets deleted.
    defaults.set([["url": first.url.absoluteString, "token": "old-token"]], forKey: "Squirmy.ListenTogether.joins")
    defaults.set(first.invocationURL.absoluteString, forKey: "Squirmy.ListenTogether.resume")
    let reloaded = JamMemory(defaults, secrets: secrets)
    #expect(reloaded.token(for: bridged) == "fresh-secret")
    #expect(reloaded.lastURL == bridged.invocationURL)
    #expect(defaults.object(forKey: "Squirmy.ListenTogether.joins") == nil)
    #expect(defaults.object(forKey: "Squirmy.ListenTogether.resume") == nil)

    // Finish preserves revoked credentials on removal and deletes everything when leaving normally.
    reloaded.finish(bridged, removed: true)
    #expect(reloaded.token(for: bridged) == "fresh-secret")
    #expect(reloaded.lastURL == nil)
    reloaded.finish(bridged, removed: false)
    reloaded.finish(first, removed: false)
    #expect(reloaded.token(for: first) == nil)
    #expect(secrets.read("Squirmy.ListenTogether.joins") == nil)
    #expect(secrets.read("Squirmy.ListenTogether.resume") == nil)
  }
}
