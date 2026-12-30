import Foundation
import Testing
@testable import SquirmyKit

// The fakes `packages/client-core/src/session/client.test.ts` runs `SessionClient` against, ported:
// a server running the real reducer, a socket that delivers only when told to, an engine with a
// clock, and a resolver whose answers a test can change. `SessionClient*Tests.swift` use them.
//
// Where the TypeScript runs on vitest's fake timers, these run on `TestClock`, whose `advance`
// lets the client's tasks (descriptor resolves) run after every timer it fires, as
// `vi.advanceTimersByTimeAsync` lets promises settle.

let phoneId = "phone-0001"
let webId = "web-00001"
/// How far the fake server's clock is ahead of the client's.
let serverOffset: Double = 5000

/// Lets every task the client started run to its next suspension, as a round of microtasks does.
@MainActor
func flushTasks() async {
  for _ in 0..<40 { await Task.yield() }
}

/// A clock tests move by hand, like `ManualScheduler`, that lets tasks run after every timer it fires.
@MainActor
final class TestClock: Scheduler {
  private final class Timer: Cancellable {
    let id: Int
    var due: Double
    let interval: Double?
    let action: @MainActor () -> Void
    var cancelled = false

    init(id: Int, due: Double, interval: Double?, action: @escaping @MainActor () -> Void) {
      self.id = id
      self.due = due
      self.interval = interval
      self.action = action
    }

    func cancel() { cancelled = true }
  }

  private(set) var time: Double = 1_000_000
  private var timers: [Timer] = []
  private var serial = 0

  func now() -> Double { time }

  var repeatingIntervals: [Double] { timers.filter { !$0.cancelled }.compactMap(\.interval).sorted() }

  /// Simulate a suspended process whose timers could not fire.
  func elapseWhileSuspended(_ ms: Double) { time += ms }

  @discardableResult
  func after(_ ms: Double, _ action: @escaping @MainActor () -> Void) -> Cancellable {
    add(due: time + max(0, ms), interval: nil, action)
  }

  @discardableResult
  func every(_ ms: Double, _ action: @escaping @MainActor () -> Void) -> Cancellable {
    add(due: time + max(1, ms), interval: max(1, ms), action)
  }

  private func add(due: Double, interval: Double?, _ action: @escaping @MainActor () -> Void) -> Cancellable {
    serial += 1
    let timer = Timer(id: serial, due: due, interval: interval, action: action)
    timers.append(timer)
    return timer
  }

  /// Moves the clock forward, firing every timer that comes due on the way, in order, and letting tasks run after each.
  func advance(_ ms: Double) async {
    let end = time + ms
    await flushTasks()
    while true {
      timers.removeAll(where: \.cancelled)
      guard let next = timers.filter({ $0.due <= end }).min(by: { ($0.due, $0.id) < ($1.due, $1.id) }) else { break }
      time = max(time, next.due)
      if let interval = next.interval {
        next.due += interval
      } else {
        next.cancelled = true
      }
      next.action()
      await flushTasks()
    }
    time = end
  }
}

/// A session the fake server holds: the shared one, or a detached device's own.
@MainActor
final class Held {
  var session: Session
  var version: Int
  var queueVersion: Int

  init(session: Session = .initial, version: Int = 1, queueVersion: Int = 1) {
    self.session = session
    self.version = version
    self.queueVersion = queueVersion
  }
}

/// `{ ok: false, error }`.
struct Refusal: Encodable, Sendable {
  var ok = false
  var error: String
}

/// A command's `{ ok: true, version }`.
struct Acked: Encodable, Sendable {
  var ok = true
  var version: Int
}

/// `{ ok: true, ...hello }`, as `session:detach` and `session:attach` answer.
struct MoveReply: Encodable, Sendable {
  var hello: SessionHelloAck
  enum CodingKeys: String, CodingKey { case ok }

  func encode(to encoder: Encoder) throws {
    try hello.encode(to: encoder)
    var c = encoder.container(keyedBy: CodingKeys.self)
    try c.encode(true, forKey: .ok)
  }
}

/// `session:sync`'s `{ ok: true, snapshot }`.
struct SyncReply: Encodable, Sendable {
  var ok = true
  var snapshot: SessionSnapshot
}

private struct AttachRequest: Decodable {
  var bringQueue: Bool?
}

/**
 * The server side: the real reducer, versions, command de-duplication, ordered replies. `shared`
 * is the shared session; `own` holds the sessions of detached devices.
 *
 * Queue changes go out as whole `session:queue` messages: the watch has no `diffQueue`. With
 * `sendsOps` they go out as `session:queueOps` instead, one splice per changed list, which is
 * what the queue diff tests need.
 */
@MainActor
final class FakeServer {
  let clock = TestClock()
  let shared = Held()
  /// Own sessions of detached devices, by device id.
  var own: [String: Held] = [:]
  var transports: [FakeTransport] = []
  var commands: [CommandEnvelope] = []
  var reports: [EngineReport] = []
  var hellos: [SessionHello] = []
  var signals: [SignalReport] = []
  /// The last signal path passed on, as the real server keeps it.
  var signal: SignalReport?
  var seen = Set<String>()
  var rejecting = false
  /// Detaches and attaches but never answers, as when the answer comes too late.
  var silentMoves = false
  /// Never hears a detach or attach, as when the request is lost.
  var lostMoves = false
  /// What a hello claiming a detached session the server does not hold is told.
  var ended: DetachedEnded = .missing
  /// Queue changes go out as operations rather than whole queues.
  var sendsOps = false
  /// Queue operations not delivered, as if lost: each one sent is dropped while this is above 0.
  var loseOps = 0
  /// `session:sync` requests received.
  var syncs = 0
  /// `session:sync` requests to refuse with `rate_limited` before answering one; not counted in `syncs`.
  var refuseSyncs = 0
  private var serial = 0

  var session: Session { shared.session }
  var version: Int { shared.version }
  var queueVersion: Int { shared.queueVersion }

  func now() -> Double { clock.now() + serverOffset }

  /// The session a device is in.
  func held(_ deviceId: String?) -> Held {
    deviceId.flatMap { own[$0] } ?? shared
  }

  private func nextCommandId() -> String {
    serial += 1
    return "server-\(serial)"
  }

  /// Applies a command as if another device (or the server itself) sent it; to the shared session unless told otherwise.
  func apply(_ command: SessionCommand, _ deviceId: String? = nil, held: Held? = nil, now: Double? = nil) {
    apply(.client(command), deviceId, held: held, now: now)
  }

  func apply(_ command: ServerSessionCommand, _ deviceId: String? = nil, held: Held? = nil, now: Double? = nil) {
    apply(.server(command), deviceId, held: held, now: now)
  }

  private func apply(_ command: AnySessionCommand, _ deviceId: String?, held: Held?, now: Double?) {
    let target = held ?? shared
    replace(target, reduceSession(target.session, SessionInput(command: command, now: now ?? self.now(), commandId: nextCommandId(), deviceId: deviceId)))
  }

  /// Makes `next` the session and tells the sockets in it.
  func replace(_ held: Held, _ next: Session) {
    let previous = held.session
    if next == previous { return }
    held.session = next
    held.version += 1
    let queue = queueChanged(previous, next)
    if queue { held.queueVersion += 1 }
    let ops = queue && sendsOps ? diffQueue(previous.queue, next.queue) : nil
    let scope: SessionScope = held === shared ? .shared : .device(own.first { $0.value === held }!.key)
    for transport in transports where self.held(transport.deviceId) === held {
      if queue, let ops {
        if loseOps > 0 {
          loseOps -= 1
        } else {
          transport.push("session:queueOps", SessionQueueOps(
            version: held.version, queueVersion: held.queueVersion, baseQueueVersion: held.queueVersion - 1, scope: scope, lengths: next.queue.lengths, ops: ops
          ))
        }
      } else if queue {
        transport.push("session:queue", QueueUpdate(version: held.version, queueVersion: held.queueVersion, queue: next.queue))
      }
      transport.push("session:state", StateUpdate(version: held.version, state: next.state))
    }
  }

  /**
   * As the server does after failures in a row: tells the sockets why with
   * `playback.unavailable`, then pauses on the current entry marked failed.
   */
  func pauseOnFailure(_ reason: String?, kind: String? = nil) {
    let trackId = session.current!.trackId
    let event = JSONValue.object([
      "type": .string("playback.unavailable"), "trackId": .string(trackId), "reason": reason.map(JSONValue.string) ?? .null,
      "kind": .string(kind ?? (reason != nil ? "outage" : "failures")),
    ])
    for transport in transports { transport.push("event", event) }
    var paused = reduceSession(session, SessionInput(.pause, now: now(), commandId: nextCommandId()))
    paused.current!.state = .failed
    replace(shared, paused)
  }

  func devices() -> [DeviceInfo] {
    var ids: [String] = []
    for transport in transports {
      if let id = transport.deviceId, !ids.contains(id) { ids.append(id) }
    }
    return ids.map { id in
      let own = self.own[id]?.session
      return DeviceInfo(
        id: id, name: id, kind: .other, canPlay: own == nil, isActive: session.activeDeviceId == id, isCurrent: false, lastSeenAt: now(),
        detached: own.map { DeviceInfo.Detached(playing: $0.playing, trackId: $0.current?.trackId, albumId: $0.current?.albumId) }
      )
    }
  }

  /// Everything a hello is answered with, for the session the device is in.
  func greeting(_ deviceId: String, detachedEnded: DetachedEnded? = nil) -> SessionHelloAck {
    let held = self.held(deviceId)
    let scope: SessionScope = held === shared ? .shared : .device(deviceId)
    let snapshot = SessionSnapshot(version: held.version, queueVersion: held.queueVersion, state: held.session.state, queue: held.session.queue, scope: scope)
    let signal = self.signal.flatMap { $0.entryId == held.session.current?.id && $0.deviceId == held.session.activeDeviceId ? $0 : nil }
    return SessionHelloAck(serverTime: now(), snapshot: snapshot, devices: devices(), detachedEnded: detachedEnded, signal: signal)
  }

  /// As the server: keeps the active device's report about the current entry and passes it on.
  func receiveSignal(_ transport: FakeTransport, _ report: SignalReport) {
    signals.append(report)
    let held = self.held(transport.deviceId)
    guard held.session.activeDeviceId == transport.deviceId, held.session.current?.id == report.entryId else { return }
    var passed = report
    passed.deviceId = transport.deviceId
    signal = passed
    for other in transports where self.held(other.deviceId) === held { other.push("session:signal", passed) }
  }

  /// Tells the device's other sockets that it changed session, and everyone the new device list.
  private func moved(_ transport: FakeTransport) {
    for other in transports {
      if other !== transport && other.deviceId == transport.deviceId { other.push("session:moved", greeting(transport.deviceId!)) }
      other.push("devices", devices())
    }
  }

  func receive(_ transport: FakeTransport, _ event: String, _ payload: SocketArguments, _ reply: (any Encodable & Sendable) -> Void) {
    switch event {
    case "session:hello":
      let hello = try! payload.decode(SessionHello.self)
      hellos.append(hello)
      transport.deviceId = hello.device.id
      let lost = hello.detached && own[hello.device.id] == nil
      reply(greeting(hello.device.id, detachedEnded: lost ? ended : nil))
    case "time:sync":
      reply(TimeSyncReply(clientTime: try! payload.decode(Double.self), serverTime: now()))
    case "session:sync":
      if refuseSyncs > 0 {
        refuseSyncs -= 1
        return reply(Refusal(error: "rate_limited"))
      }
      syncs += 1
      reply(SyncReply(snapshot: greeting(transport.deviceId!).snapshot))
    case "session:detach", "session:attach":
      if lostMoves { return }
      let deviceId = transport.deviceId!
      if rejecting { return reply(Refusal(error: "rejected")) }
      let own = self.own[deviceId]
      if event == "session:detach" && own == nil {
        self.own[deviceId] = Held(session: forkSession(shared.session, deviceId, now()), version: shared.version, queueVersion: shared.queueVersion)
        apply(.deviceLost(deviceId: deviceId))
      } else if event == "session:attach", let own {
        if (try? payload.decode(AttachRequest.self))?.bringQueue == true {
          if own.session.current == nil && own.session.upcoming.isEmpty { return reply(Refusal(error: "nothing_to_bring")) }
          // The others hear of it before this device is one of them; its own answer is the ack.
          replace(shared, bringSession(shared.session, own.session, now: now(), commandId: nextCommandId(), deviceId: deviceId))
        }
        self.own[deviceId] = nil
      }
      if !silentMoves { reply(MoveReply(hello: greeting(deviceId))) }
      moved(transport)
    case "session:command":
      let envelope = try! payload.decode(CommandEnvelope.self)
      let held = self.held(transport.deviceId)
      commands.append(envelope)
      if rejecting { return reply(Refusal(error: "rejected")) }
      if seen.contains(envelope.commandId) { return reply(Acked(version: held.version)) }
      // As the real server: only the active device may end a track.
      if case .trackEnded = envelope.command, held.session.activeDeviceId != transport.deviceId {
        return reply(Refusal(error: "not_active_device"))
      }
      seen.insert(envelope.commandId)
      let before = held.session
      let next = reduceSession(before, SessionInput(envelope.command, now: now(), commandId: envelope.commandId, deviceId: transport.deviceId))
      // The protocol acks before it broadcasts.
      reply(Acked(version: next == before ? held.version : held.version + 1))
      replace(held, next)
    default:
      Issue.record("Unexpected request \(event)")
    }
  }
}

/// One socket: two ordered queues of messages, delivered only by `flush`. Disconnects lose what is in flight.
@MainActor
final class FakeTransport: SessionTransport {
  private final class Request {
    var done = false
    var timer: Cancellable?
    var failDisconnected: (() -> Void)?
  }

  private(set) var connected = false
  var deviceId: String?
  /// Names of the server events pushed to this socket, in order.
  private(set) var pushed: [String] = []
  /// Names of client requests sent through this socket, in order.
  private(set) var requestedEvents: [String] = []
  let server: FakeServer
  var disconnectNextCommand = false
  private var stopped = false
  private var epoch = 0
  private var pendingRequests: [Request] = []
  private var toServer: [() -> Void] = []
  private var toClient: [() -> Void] = []
  private let connectionListeners = Listeners<Bool>()
  private var listeners: [String: Listeners<SocketArguments>] = [:]

  init(_ server: FakeServer) {
    self.server = server
  }

  var isConnected: Bool { connected }

  func onConnectionChange(_ listener: @escaping @MainActor (Bool) -> Void) -> Cancellable {
    connectionListeners.add(listener)
  }

  func request(_ event: String, _ payload: any Encodable & Sendable, timeoutMs: Double, _ callback: @escaping @MainActor (Result<SocketArguments, TransportError>) -> Void) {
    requestedEvents.append(event)
    if stopped {
      server.clock.after(0) { callback(.failure(.disconnected)) }
      return
    }
    if event == "session:command", disconnectNextCommand {
      disconnectNextCommand = false
      callback(.failure(.disconnected))
      disconnect()
      return
    }
    let request = Request()
    let timer = server.clock.after(timeoutMs) { [weak self] in
      if !request.done {
        request.done = true
        self?.pendingRequests.removeAll { $0 === request }
        callback(.failure(.timeout))
      }
    }
    request.timer = timer
    request.failDisconnected = {
      guard !request.done else { return }
      request.done = true
      timer.cancel()
      callback(.failure(.disconnected))
    }
    pendingRequests.append(request)
    let epoch = self.epoch
    let arguments = try! SocketArguments(payload)
    toServer.append { [unowned self] in
      self.server.receive(self, event, arguments) { reply in
        guard epoch == self.epoch else { return }
        let answer = try! SocketArguments(reply)
        self.toClient.append {
          if request.done { return }
          request.done = true
          timer.cancel()
          self.pendingRequests.removeAll { $0 === request }
          callback(.success(answer))
        }
      }
    }
  }

  /// `session:report` and `session:signal`, the client's fire-and-forget messages.
  func emit(_ event: String, _ payload: any Encodable & Sendable) {
    let arguments = try! SocketArguments(payload)
    toServer.append { [unowned self] in
      switch event {
      case "session:report": self.server.reports.append(try! arguments.decode(EngineReport.self))
      case "session:signal": self.server.receiveSignal(self, try! arguments.decode(SignalReport.self))
      default: Issue.record("Unexpected message \(event)")
      }
    }
  }

  func on(_ event: String, _ listener: @escaping @MainActor (SocketArguments) -> Void) -> Cancellable {
    let set = listeners[event] ?? Listeners()
    listeners[event] = set
    return set.add(listener)
  }

  func push(_ event: String, _ update: some Encodable & Sendable) {
    guard connected else { return }
    pushed.append(event)
    let arguments = try! SocketArguments(update)
    toClient.append { [unowned self] in self.listeners[event]?.emit(arguments) }
  }

  func connect() {
    stopped = false
    connected = true
    if !server.transports.contains(where: { $0 === self }) { server.transports.append(self) }
    connectionListeners.emit(true)
  }

  func disconnect() {
    connected = false
    epoch += 1
    toServer = []
    toClient = []
    server.transports.removeAll { $0 === self }
    connectionListeners.emit(false)
  }

  /// Mirrors `SocketClient.fail()`: settles waiting requests with `.disconnected` before
  /// emitting `onConnectionChange(false)`.
  func dropConnection() {
    let wasConnected = connected
    connected = false
    epoch += 1
    toServer = []
    toClient = []
    server.transports.removeAll { $0 === self }
    let waiting = pendingRequests
    pendingRequests = []
    for request in waiting { request.failDisconnected?() }
    if wasConnected { connectionListeners.emit(false) }
  }

  /// Mirrors `SocketClient.stop()`: settles waiting requests with `.disconnected` before
  /// notifying connection listeners, and rejects further requests while stopped.
  func stop() {
    stopped = true
    dropConnection()
  }

  /// Delivers client-to-server messages only.
  func flushToServer() {
    while !toServer.isEmpty { toServer.removeFirst()() }
  }

  /// Delivers the next server-to-client message.
  func deliverOne() {
    if !toClient.isEmpty { toClient.removeFirst()() }
  }

  /// Delivers everything in both directions until quiet.
  func flush() {
    while !toServer.isEmpty || !toClient.isEmpty {
      if !toServer.isEmpty { toServer.removeFirst()() } else { toClient.removeFirst()() }
    }
  }
}

/// client-core's `FakeEngine`: a position that runs on the clock while playing, and the calls it was given.
@MainActor
final class ClockEngine: PlayerEngine {
  enum Call: Equatable {
    case load(EngineLoad)
    case preload(EnginePreload?)
    case play, pause, stop
    case seek(Double)
    case setGain(Double)
    case setRate(Double)
    case setFade(Double)

    var name: String {
      switch self {
      case .load: "load"
      case .preload: "preload"
      case .play: "play"
      case .pause: "pause"
      case .stop: "stop"
      case .seek: "seek"
      case .setGain: "setGain"
      case .setRate: "setRate"
      case .setFade: "setFade"
      }
    }

    var load: EngineLoad? { if case .load(let request) = self { request } else { nil } }
    var preload: EnginePreload?? { if case .preload(let request) = self { request } else { nil } }
    var seek: Double? { if case .seek(let positionMs) = self { positionMs } else { nil } }
    var gain: Double? { if case .setGain(let gain) = self { gain } else { nil } }
  }

  struct Entry {
    var entryId: String
    var url: URL
    var gain: Double
  }

  /// Every method call, in order.
  private(set) var calls: [Call] = []
  private(set) var loaded: Entry?
  private(set) var preloaded: EnginePreload?
  /// Duration used by `seek` clamping and by `finish`.
  var durationMs: Double = 180_000
  /// Where `finish` starts the preloaded entry, as a crossfade past its leading silence does.
  var preloadStartMs: Double = 0
  /// Leaves each load `loading` until `ready()`, as a stream that takes a while to start.
  var holdLoads = false
  var holdActivation = false
  private var activating = false
  /// Fades everything it plays itself (`setFade`), as the native engine does across a crossfade.
  let fading: Bool
  private(set) var fades: [Double] = []
  private var held: Bool?
  private var state: EngineState = .idle
  private var basePosition: Double = 0
  private var baseTime: Double = 0
  private var rate: Double = 1
  private let listeners = Listeners<EngineEvent>()
  private let now: () -> Double

  init(now: @escaping () -> Double, fading: Bool = false) {
    self.now = now
    self.fading = fading
  }

  func load(_ request: EngineLoad) {
    calls.append(.load(request))
    loaded = Entry(entryId: request.entryId, url: request.url, gain: request.gain)
    if preloaded?.entryId == request.entryId { preloaded = nil }
    setPosition(request.startMs)
    setState(.loading)
    if holdLoads {
      held = request.autoplay
      return
    }
    setState(request.autoplay ? .playing : .paused)
  }

  /// Finishes a load `holdLoads` kept waiting.
  func ready() {
    guard let autoplay = held, state == .loading else { return }
    held = nil
    setPosition(position())
    setState(autoplay ? .playing : .paused)
  }

  func preload(_ request: EnginePreload?) {
    calls.append(.preload(request))
    preloaded = request
  }

  func play() {
    calls.append(.play)
    guard loaded != nil, state != .playing, state != .loading else { return }
    if holdActivation { activating = true; return }
    setPosition(position())
    setState(.playing)
  }

  func finishActivation() {
    guard activating else { return }
    activating = false
    setPosition(position())
    setState(.playing)
  }

  func pause() {
    calls.append(.pause)
    activating = false
    guard loaded != nil else { return }
    setPosition(position())
    setState(.paused)
  }

  func seek(_ positionMs: Double) {
    calls.append(.seek(positionMs))
    guard loaded != nil else { return }
    setPosition(min(durationMs, max(0, positionMs)))
    if state == .ended { state = .paused }
    emit(.status(status))
  }

  func setGain(_ gain: Double) {
    calls.append(.setGain(gain))
    loaded?.gain = gain
  }

  var canSetRate: Bool { true }

  func setRate(_ rate: Double) {
    setPosition(position())
    self.rate = rate
    calls.append(.setRate(rate))
  }

  var canFade: Bool { fading }

  func setFade(_ level: Double) {
    calls.append(.setFade(level))
    fades.append(level)
  }

  func stop() {
    calls.append(.stop)
    loaded = nil
    preloaded = nil
    setPosition(0)
    setState(.idle)
  }

  var status: EngineStatus {
    EngineStatus(entryId: loaded?.entryId, state: state, positionMs: position())
  }

  func subscribe(_ listener: @escaping @MainActor (EngineEvent) -> Void) -> Cancellable {
    listeners.add(listener)
  }

  /// The loaded entry reaches its natural end, following the preload contract.
  func finish() {
    guard let finished = loaded else { return }
    if let next = preloaded {
      loaded = Entry(entryId: next.entryId, url: next.url, gain: next.gain)
      preloaded = nil
      setPosition(preloadStartMs)
      state = .playing
    } else {
      setPosition(durationMs)
      state = .ended
    }
    emit(.ended(entryId: finished.entryId))
    emit(.status(status))
  }

  func repeatEnd(_ entryId: String) { emit(.ended(entryId: entryId)) }

  /// A buffer underrun while playing.
  func buffer() {
    setPosition(position())
    setState(.buffering)
  }

  /// Recovering from `buffer()`.
  func resume() {
    setPosition(position())
    setState(.playing)
  }

  /// A fetch or decode failure of the loaded entry.
  func fail(_ message: String = "failed") {
    guard let loaded else { return }
    setPosition(position())
    state = .error
    emit(.error(entryId: loaded.entryId, message: message))
    emit(.status(status))
  }

  private func position() -> Double {
    let elapsed = state == .playing ? now() - baseTime : 0
    return min(durationMs, basePosition + elapsed * rate)
  }

  private func setPosition(_ positionMs: Double) {
    basePosition = positionMs
    baseTime = now()
  }

  private func setState(_ next: EngineState) {
    if next == state && next != .idle { return }
    state = next
    emit(.status(status))
  }

  private func emit(_ event: EngineEvent) {
    listeners.emit(event)
  }
}

/// `resolvePlayback`, as a mock: the entries it was asked for, and an implementation a test can swap.
@MainActor
final class Resolver {
  typealias Implementation = @MainActor (QueueEntry) async throws -> PlaybackDescriptor

  private(set) var calls: [QueueEntry] = []
  var implementation: Implementation
  /// Used once each, before `implementation`, as `mockImplementationOnce`.
  var once: [Implementation] = []

  init(clock: TestClock) {
    implementation = { [unowned clock] entry in descriptor(entry, now: clock.now()) }
  }

  func resolve(_ entry: QueueEntry) async throws -> PlaybackDescriptor {
    calls.append(entry)
    if !once.isEmpty { return try await once.removeFirst()(entry) }
    return try await implementation(entry)
  }

  /// How many times `trackId` was asked for.
  func asked(_ trackId: String) -> Int {
    calls.filter { $0.trackId == trackId }.count
  }
}

/// The descriptor the server would give `entry` at `now` (epoch milliseconds): a FLAC original, -6 dB track gain.
func descriptor(_ entry: QueueEntry, now: Double) -> PlaybackDescriptor {
  let isoFormatter = ISO8601DateFormatter()
  isoFormatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
  return PlaybackDescriptor(
    trackId: entry.trackId, albumId: entry.albumId, fileId: "00000000-0000-4000-8000-000000000900", url: "/api/v1/stream/\(entry.trackId)",
    expiresAt: isoFormatter.string(from: Date(timeIntervalSince1970: (now + 12 * 3_600_000) / 1000)), profile: .original, transcoded: false,
    mime: "audio/flac", codec: "flac", lossless: true, bitrate: nil, sampleRate: 44100, bitDepth: 16, durationMs: entry.durationMs, bytes: nil,
    normalization: Normalization(trackGainDb: -6), gapless: nil,
    source: PlaybackSource(codec: "flac", lossless: true, sampleRate: 44100, bitDepth: 16, channels: 2), transcodeReason: nil
  )
}

/// What a client's callbacks were called with.
@MainActor
final class ClientLog {
  /// `onDetachedEnded`'s reasons.
  var ended: [DetachedEnded] = []
  /// `onLoadError`'s arguments.
  var loadErrors: [(entry: QueueEntry, error: Error, willRetry: Bool)] = []
}

/// A client wired to a fake server, as `setup` makes it.
@MainActor
final class ClientContext {
  let server: FakeServer
  let transport: FakeTransport
  let engine: ClockEngine
  let resolver: Resolver
  let client: SessionClient
  let log = ClientLog()

  init(
    canPlay: Bool, connect: Bool, restore: SavedSession?, server: FakeServer, id: String, onLoadError: Bool, systemVolume: Bool,
    canBoost: Bool, limiter: Bool, fading: Bool, engine sharedEngine: ClockEngine? = nil
  ) {
    self.server = server
    transport = FakeTransport(server)
    let clock = server.clock
    if let sharedEngine {
      engine = sharedEngine
    } else {
      engine = ClockEngine(now: { [unowned clock] in clock.now() }, fading: fading)
      engine.durationMs = 200_000
    }
    resolver = Resolver(clock: server.clock)
    let log = self.log
    let resolver = self.resolver
    var player: SessionPlayer?
    if canPlay {
      var made = SessionPlayer(
        engine: engine, resolvePlayback: { entry in try await resolver.resolve(entry) }, baseUrl: URL(string: "https://music.test")!,
        normalization: .off, canBoost: canBoost, limiter: limiter, systemVolume: systemVolume
      )
      if onLoadError {
        made.onLoadError = { entry, error, willRetry in log.loadErrors.append((entry, error, willRetry)) }
      }
      player = made
    }
    client = SessionClient(transport: transport, device: ClientDevice(id: id, name: "Phone", kind: .ios), player: player, restore: restore, scheduler: server.clock)
    client.onDetachedEnded = { reason in log.ended.append(reason) }
    client.start()
    if connect { transport.connect() }
  }

  var clock: TestClock { server.clock }
  var snapshot: SessionClientSnapshot { client.snapshot }

  /// Delivers everything and lets timers due now and the client's tasks run, a few rounds over.
  func settle() async {
    for _ in 0..<5 {
      transport.flush()
      await clock.advance(0)
    }
  }

  func advance(_ ms: Double) async {
    await clock.advance(ms)
  }

  /// The engine's calls of one method.
  func calls(_ name: String) -> [ClockEngine.Call] {
    engine.calls.filter { $0.name == name }
  }

  /// The arguments of the engine's `load` calls.
  var loads: [EngineLoad] { engine.calls.compactMap(\.load) }
  /// The arguments of the engine's `preload` calls.
  var preloads: [EnginePreload?] { engine.calls.compactMap(\.preload) }
  /// The positions of the engine's `seek` calls.
  var seeks: [Double] { engine.calls.compactMap(\.seek) }
}

@MainActor
func setup(
  canPlay: Bool = true, connect: Bool = true, restore: SavedSession? = nil, server: FakeServer? = nil, id: String = phoneId,
  onLoadError: Bool = false, systemVolume: Bool = false, canBoost: Bool = false, limiter: Bool = false, fading: Bool = false,
  engine: ClockEngine? = nil
) -> ClientContext {
  ClientContext(
    canPlay: canPlay, connect: connect, restore: restore, server: server ?? FakeServer(), id: id, onLoadError: onLoadError,
    systemVolume: systemVolume, canBoost: canBoost, limiter: limiter, fading: fading, engine: engine
  )
}

// MARK: Server-side helpers client-core keeps next to the reducer (`scope.ts`, `queue-ops.ts`).

/// The session paused where it is at `now`, with no active device and no sleep timer.
private func parked(_ session: Session, _ now: Double) -> Session {
  var next = withoutSleepTimer(session)
  next.playing = false
  next.positionMs = positionAt(session, now)
  next.anchorAt = now
  next.stalled = session.current?.state == .preparing
  next.activeDeviceId = nil
  return next
}

/// `forkSession`: the session a device starts with when it detaches from `shared`.
func forkSession(_ shared: Session, _ deviceId: String, _ now: Double) -> Session {
  shared.activeDeviceId == deviceId ? shared : parked(shared, now)
}

/// `bringSession`: the shared session after a detached device attaches and brings its own along.
func bringSession(_ shared: Session, _ own: Session, now: Double, commandId: String, deviceId: String?) -> Session {
  guard let deviceId else {
    var next = parked(own, now)
    next.volumes = shared.volumes
    return next
  }
  var moved = reduceSession(own, SessionInput(.transfer(deviceId: deviceId), now: now, commandId: commandId))
  var volumes = shared.volumes
  if let volume = own.volumes[deviceId] { volumes[deviceId] = volume }
  moved.volumes = volumes
  return moved
}

/**
 * Operations that turn `before` into `after`: for each list that changed, one splice of what lies
 * between their common start and end. Entries `before` holds as they are go as refs. Far from
 * `diffQueue`'s smallest diff, but the same protocol.
 */
func diffQueue(_ before: SessionQueue, _ after: SessionQueue) -> [QueueOp] {
  var known: [String: QueueEntry] = [:]
  for entry in before.manual + before.queue + before.history + before.autoplayQueue + before.playedInCycle where known[entry.id] == nil {
    known[entry.id] = entry
  }
  var ops: [QueueOp] = []
  func splice<T: Equatable>(_ list: QueueListName, _ a: [T], _ b: [T], _ item: (T) -> QueueOpItem) {
    if a == b { return }
    var prefix = 0
    while prefix < a.count, prefix < b.count, a[prefix] == b[prefix] { prefix += 1 }
    var suffix = 0
    while suffix < a.count - prefix, suffix < b.count - prefix, a[a.count - 1 - suffix] == b[b.count - 1 - suffix] { suffix += 1 }
    ops.append(.splice(list: list, at: prefix, remove: a.count - prefix - suffix, insert: b[prefix..<(b.count - suffix)].map(item)))
  }
  let entry = { (entry: QueueEntry) -> QueueOpItem in
    guard let held = known[entry.id] else { return .entry(entry) }
    if held == entry { return .ref(entry.id) }
    var normalized = held
    normalized.skipped = entry.skipped
    return normalized == entry ? .ref(entry.id, skipped: entry.skipped == true) : .entry(entry)
  }
  splice(.manual, before.manual, after.manual, entry)
  splice(.queue, before.queue, after.queue, entry)
  splice(.history, before.history, after.history, entry)
  splice(.autoplayQueue, before.autoplayQueue, after.autoplayQueue, entry)
  splice(.playOrder, before.playOrder, after.playOrder, QueueOpItem.id)
  splice(.playedInCycle, before.playedInCycle, after.playedInCycle, entry)
  return ops
}
