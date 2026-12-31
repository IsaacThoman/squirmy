import Foundation
import Observation

/**
 * One client's view of the user's playback session, ported from client-core's
 * `session/client.ts`: keeps it in sync with the server, applies commands optimistically, and
 * drives the audio engine while this device is the active one. The behaviour (and its comments)
 * follow the TypeScript; read that file's class comment for the full rules. In short:
 *
 * - **Sync.** The last server state plus this client's own commands the server has not
 *   included yet, replayed on top at their dispatch times, on every server update. A command
 *   leaves the list once its ack and a state at or past the acked version have both arrived.
 * - **Offline and reconnect.** Unsent commands survive disconnects and are re-sent in order
 *   after the next hello (the server ignores duplicates by id). If another device took over,
 *   pending playback commands are dropped; if none is active and this one kept playing offline,
 *   it takes the session back at the engine's position.
 * - **Queue diffs.** `session:queueOps` apply to the queue held; when they do not, the client
 *   asks for the whole session with `session:sync`.
 * - **Engine.** While active it loads the current entry, preloads the one `trackEnded` would
 *   start, follows play, pause and seek past a drift threshold, applies volume × normalization,
 *   and on the engine's `ended` advances locally with `trackEnded` without waiting for the server.
 */

public enum ConnectionStatus: String, Sendable {
  /// No connection. Commands still apply locally and wait to be sent.
  case offline
  /// Connected, waiting for the hello's answer.
  case connecting
  /// In sync with the server.
  case online
}

/// What `playback.unavailable` said: the track playback stopped on, why, and the server's sentence.
public struct SessionOutage: Sendable, Hashable {
  public var trackId: String?
  public var kind: String
  public var reason: String?
}

/// The shared session's active device while it is away (listed by the session, not by the server).
public struct AwayDevice: Sendable, Hashable {
  public var id: String
  public var device: DeviceInfo?
}

public struct SessionClientSnapshot: Sendable, Equatable {
  /// The session's small half, with this client's unacknowledged commands applied.
  public var session: SessionState
  public var queue: SessionQueue
  public var devices: [DeviceInfo]
  public var connection: ConnectionStatus
  /// This device outputs the audio.
  public var isActiveDevice: Bool
  public var detached: Bool
  public var canDetach: Bool
  public var canUndo: Bool
  public var canSetSleepTimer: Bool
  public var canSetRate: Bool
  /// Why the session paused on its failed current entry, while it still is.
  public var outage: SessionOutage?
  public var away: AwayDevice?
  /// What the active device plays, as it plays it.
  public var signal: SignalReport?

  public static let empty = SessionClientSnapshot(
    session: SessionState(), queue: SessionQueue(), devices: [], connection: .offline, isActiveDevice: false, detached: false,
    canDetach: false, canUndo: false, canSetSleepTimer: false, canSetRate: false, outage: nil, away: nil, signal: nil
  )
}

public enum SessionMoveResult: Sendable, Equatable {
  case ok
  case failed(String)
}

/// Audio output of a device that can play.
@MainActor
public struct SessionPlayer {
  public var engine: PlayerEngine
  /// `GET /tracks/:id/playback` for an entry, or a descriptor of a local copy (`url` a `file:` URL).
  public var resolvePlayback: @MainActor (QueueEntry) async throws -> PlaybackDescriptor
  /// Server root the descriptor's `url` is relative to.
  public var baseUrl: URL
  public var normalization: NormalizationMode
  public var normalizationTarget: Double
  public var canBoost: Bool
  public var limiter: Bool
  /// This device's volume is the system's output volume: the engine's gain leaves it out.
  public var systemVolume: Bool
  /// `resolvePlayback` failed for the current entry; `willRetry` is false for a refusal (4xx).
  public var onLoadError: (@MainActor (QueueEntry, Error, Bool) -> Void)?

  public init(
    engine: PlayerEngine, resolvePlayback: @escaping @MainActor (QueueEntry) async throws -> PlaybackDescriptor, baseUrl: URL,
    normalization: NormalizationMode = .auto, normalizationTarget: Double = referenceLufs, canBoost: Bool = false, limiter: Bool = false,
    systemVolume: Bool = false, onLoadError: (@MainActor (QueueEntry, Error, Bool) -> Void)? = nil
  ) {
    self.engine = engine
    self.resolvePlayback = resolvePlayback
    self.baseUrl = baseUrl
    self.normalization = normalization
    self.normalizationTarget = normalizationTarget
    self.canBoost = canBoost
    self.limiter = limiter
    self.systemVolume = systemVolume
    self.onLoadError = onLoadError
  }
}

/// What `save()` returns and `restore` takes.
public struct SavedSession: Codable, Sendable, Equatable {
  public struct PendingCommand: Codable, Sendable, Equatable {
    public var commandId: String
    public var command: SessionCommand
    public var at: Double
    public var ackVersion: Int?
  }

  public var version: Int
  public var state: SessionState
  public var queue: SessionQueue
  public var pending: [PendingCommand]
  /// Estimated server time of the save.
  public var savedAt: Double
  public var detached: Bool
}

public struct SessionClientOptions {
  public var driftThresholdMs: Double = 1000
  public var reportIntervalMs: Double = 10_000
  public var requestTimeoutMs: Double = 10_000
  public var retryMs: Double = 3000

  public init() {}
}

/// Dropped from the unsent commands when the server says another device took over.
private let playbackCommands: Set<String> = ["play", "pause", "next", "previous", "seek", "playTracks", "playQueueEntry", "transfer", "trackEnded"]
private let failuresKept = 200
private let rememberedDevices = 32
private let fadeTickMs: Double = 200
private let sleepOfflineGraceMs: Double = 2000
private let clockSamples = 5
/// Signed URLs are refreshed this long before they expire.
private let descriptorMarginMs: Double = 5 * 60_000
private let descriptorCacheSize = 50
private let skippedStartMs: Double = 250
private let forgottenTracksSize = 64

private final class Pending {
  let commandId: String
  let command: SessionCommand
  /// Estimated server time of the dispatch; the command is replayed at this time.
  let at: Double
  /// Session version that includes the command, once acked.
  var ackVersion: Int?
  /// Connection epoch it was last sent on.
  var sentEpoch: Int?

  init(commandId: String, command: SessionCommand, at: Double, ackVersion: Int? = nil) {
    self.commandId = commandId
    self.command = command
    self.at = at
    self.ackVersion = ackVersion
  }
}

/// A `detach` or `attach` the server has not answered yet.
private final class Move {
  let event: String
  let payload: any Encodable & Sendable
  /// Only these commands may be sent before the move is answered.
  let before: Set<String>
  var sent = false
  /// The server did not answer in time; a fresh hello is finding out whether it happened.
  var timedOut = false
  let resolve: (SessionMoveResult) -> Void

  init(event: String, payload: any Encodable & Sendable, before: [Pending], resolve: @escaping (SessionMoveResult) -> Void) {
    self.event = event
    self.payload = payload
    self.before = Set(before.map(\.commandId))
    self.resolve = resolve
  }
}

@MainActor
@Observable
public final class SessionClient {
  /// Everything a screen shows; changes only when its content does.
  public private(set) var snapshot: SessionClientSnapshot

  public private(set) var connectionStatus: ConnectionStatus = .offline
  public private(set) var currentTrackId: String?
  public private(set) var currentEntryId: String?
  public private(set) var isPlaying = false
  public private(set) var queueRevision = 0
  public private(set) var devicesRevision = 0
  /// Active output, its reported signal, volume, or session attachment changed.
  public private(set) var outputRevision = 0
  public private(set) var hasPendingCommands = false

  @ObservationIgnored private let transport: SessionTransport
  @ObservationIgnored public private(set) var device: ClientDevice
  @ObservationIgnored private let player: SessionPlayer?
  @ObservationIgnored private let scheduler: Scheduler
  @ObservationIgnored private let options: SessionClientOptions
  @ObservationIgnored public var onDetachedEnded: ((DetachedEnded) -> Void)?
  /// Every server `event` this client does not handle itself, and `playback.failed`.
  @ObservationIgnored public var onEvent: ((ServerEvent) -> Void)?
  @ObservationIgnored private let changes = Listeners<SessionClientSnapshot>()

  @ObservationIgnored private var server: (version: Int, session: Session)?
  @ObservationIgnored private var detached = false
  @ObservationIgnored private var greeted = false
  @ObservationIgnored private var remoteSignal: SignalReport?
  @ObservationIgnored private var sentSignal: SignalReport?
  @ObservationIgnored private var airPlay = false
  @ObservationIgnored private var engineRate: Double?
  @ObservationIgnored private var fadeTimer: Cancellable?
  @ObservationIgnored private var fadeWakeAt: Double?
  @ObservationIgnored private var reportTimer: Cancellable?
  @ObservationIgnored private var flushTimer: Cancellable?
  @ObservationIgnored private var flushTokens = 8.0
  @ObservationIgnored private var lastRefill: Double?
  @ObservationIgnored private var queueDuration: (revision: Int, ms: Double?)?
  @ObservationIgnored private var prediction: PredictionKey?
  @ObservationIgnored private var fade: Double?
  @ObservationIgnored private var offlineExpiredTimer: Double?
  @ObservationIgnored private var prepareToken = 0
  @ObservationIgnored private var activeHandoffs: [String: CheckedContinuation<SessionMoveResult, Never>] = [:]
  @ObservationIgnored private var move: Move?
  @ObservationIgnored private var heldQueue: (version: Int, queue: SessionQueue)?
  @ObservationIgnored private var queueVersion: Int?
  @ObservationIgnored private var outOfSync = false
  @ObservationIgnored private var syncing = false
  @ObservationIgnored private var pending: [Pending] = []
  /// The pause and seek `restore` adds for a session this device was playing, with the saved state's version and the save's time.
  @ObservationIgnored private var restored: (commands: [Pending], version: Int, savedAt: Double)?
  @ObservationIgnored private var local = Session.initial
  @ObservationIgnored private var devices: [DeviceInfo] = []
  @ObservationIgnored private var seen: [(id: String, device: DeviceInfo)] = []
  @ObservationIgnored private var connection: ConnectionStatus = .offline
  @ObservationIgnored private var failures: [(trackId: String, failure: EntryFailure)] = []
  @ObservationIgnored private var told: (outage: SessionOutage, shown: Bool)?
  @ObservationIgnored private var cleanup: [Cancellable] = []
  @ObservationIgnored private var attempt = 0
  @ObservationIgnored private var epoch = 0
  @ObservationIgnored private var offset: Double = 0
  @ObservationIgnored private var bestRtt = Double.infinity
  @ObservationIgnored private var serial = 0

  @ObservationIgnored private var normalization: NormalizationMode
  @ObservationIgnored private var normalizationTarget: Double
  @ObservationIgnored private var loadToken = 0
  @ObservationIgnored private var loadingEntryId: String?
  @ObservationIgnored private var unloaded: (entryId: String, anchorAt: Double, anchorMs: Double, startMs: Double)?
  @ObservationIgnored private var refusedEntryId: String?
  /// The single engine preload slot, including a descriptor still being resolved for it.
  @ObservationIgnored private var preloadTarget: QueueEntry?
  @ObservationIgnored private var preparingTakeover = false
  @ObservationIgnored private var preparation: HandoffPrepare?
  @ObservationIgnored private var preloadToken = 0
  @ObservationIgnored private var forgotten = 0
  @ObservationIgnored private var allForgottenAt = 0
  @ObservationIgnored private var forgottenAt: [(trackId: String, at: Int)] = []
  @ObservationIgnored private var engineState: EngineState = .idle
  @ObservationIgnored private var gain: Double?
  @ObservationIgnored private var lastReport: String?
  @ObservationIgnored private var endCommand: (entryId: String, commandId: String)?
  @ObservationIgnored private var descriptors: [(key: String, descriptor: PlaybackDescriptor)] = []
  @ObservationIgnored private var inEngine: [String: PlaybackDescriptor] = [:]

  public init(transport: SessionTransport, device: ClientDevice, player: SessionPlayer? = nil, restore saved: SavedSession? = nil, scheduler: Scheduler = SystemScheduler.shared, options: SessionClientOptions = SessionClientOptions()) {
    self.transport = transport
    self.device = device
    self.player = player
    self.scheduler = scheduler
    self.options = options
    self.normalization = player?.normalization ?? .auto
    self.normalizationTarget = player?.normalizationTarget ?? referenceLufs
    self.snapshot = .empty
    self.airPlay = player?.engine.status.airPlay ?? false
    if let saved { restore(saved) }
    let initial = SessionClientSnapshot(
      session: local.state, queue: local.queue, devices: devices, connection: connection, isActiveDevice: isActive(), detached: detached,
      canDetach: canDetach(), canUndo: false, canSetSleepTimer: false, canSetRate: false, outage: nil, away: nil, signal: nil
    )
    updateFields(initial)
    snapshot = initial
  }

  private struct PredictionKey: Equatable {
    var revision: Int
    var current: QueueEntry
    var fromManual: Bool
    var context: PlaybackContext?
    var repeatMode: RepeatMode
    var playing: Bool
    var shuffle: Bool
    var autoplay: Bool
    var timer: SleepTimer?
  }

  // MARK: Public

  /// The session with this client's pending commands applied, as the reducer sees it.
  public var session: Session { local }

  /// Why the server could not fetch a track, as it said just before marking it failed.
  public func failureOf(_ trackId: String) -> EntryFailure? {
    failures.last { $0.trackId == trackId }?.failure
  }

  /// Called on every published change, after `snapshot` is updated.
  public func subscribe(_ listener: @escaping @MainActor (SessionClientSnapshot) -> Void) -> Cancellable {
    changes.add(listener)
  }

  /// Subscribes to the transport and the engine, and says hello if already connected. Call once.
  public func start() {
    cleanup.append(transport.onConnectionChange { [weak self] connected in
      guard let self else { return }
      connected ? self.connect() : self.disconnected()
    })
    cleanup.append(transport.on("session:state") { [weak self] args in
      guard let update = try? args.decode(StateUpdate.self) else { return }
      self?.onState(update)
    })
    cleanup.append(transport.on("session:handoffPrepare") { [weak self] args in
      guard let request = try? args.decode(HandoffPrepare.self) else { return }
      self?.prepareHandoff(request)
    })
    cleanup.append(transport.on("session:handoffEnd") { [weak self] args in
      guard let self, let request = try? args.decode(HandoffID.self), self.preparation?.id == request.id else { return }
      self.stopEngine()
    })
    cleanup.append(transport.on("session:queue") { [weak self] args in
      guard let update = try? args.decode(QueueUpdate.self) else { return }
      self?.onQueue(update)
    })
    cleanup.append(transport.on("session:queueOps") { [weak self] args in
      self?.onQueueOps(try? args.decode(SessionQueueOps.self), raw: args)
    })
    cleanup.append(transport.on("session:moved") { [weak self] args in
      guard let self, let reply = try? args.decode(SessionHelloAck.self) else { return }
      // Before the hello is answered there is nothing to replace; its answer says the same.
      if self.connection == .online { self.onMoved(reply) }
    })
    cleanup.append(transport.on("session:signal") { [weak self] args in
      guard let self, let signal = try? args.decode(SignalReport.self) else { return }
      self.remoteSignal = signal
      self.publish()
    })
    cleanup.append(transport.on("devices") { [weak self] args in
      guard let self, let devices = try? args.decode(Lossy<DeviceInfo>.self) else { return }
      self.setDevices(devices.wrappedValue)
      self.publish()
    })
    cleanup.append(transport.on("event") { [weak self] args in
      guard let self, let event = try? args.decode(ServerEvent.self) else { return }
      self.onServerEvent(event)
    })
    if let player {
      cleanup.append(player.engine.subscribe { [weak self] event in self?.onEngineEvent(event) })
      // A restored session this device was playing loads paused, ready to resume offline.
      syncEngine(local, forceSeek: false)
    }
    if transport.isConnected { connect() }
  }

  /// Unsubscribes everything and stops the engine.
  public func dispose() {
    for item in cleanup { item.cancel() }
    cleanup = []
    attempt += 1
    // Disconnecting can synchronously settle outstanding requests. Invalidate
    // them so a late command or sync callback cannot reload the engine or retry.
    epoch += 1
    cancelPeriodicTimers()
    flushTimer?.cancel()
    flushTimer = nil
    settleMove(.failed("disposed"))
    let handoffs = activeHandoffs
    activeHandoffs = [:]
    for continuation in handoffs.values { continuation.resume(returning: .failed("disposed")) }
    stopEngine()
    followFade(false)
  }

  /**
   * Applies a command locally at once and sends it (now, or after reconnecting). Returns the
   * command's id, which `undo` names it by; nil when it was not sent.
   */
  @discardableResult
  public func dispatch(_ command: SessionCommand) -> String? {
    guard command.isValid else { return nil }
    if case .setRate(let rate) = command, rate != 1, airPlay { return nil }
    // The server refuses these; applying one until it does would stop this device's audio for the round trip.
    if case .transfer(let deviceId, _) = command, outOfSession(deviceId) { return nil }
    let commandId = newCommandId()
    let start = pending.count
    enqueue(command, commandId)
    if case .seek = command { recompute(appendingFrom: start, seek: true) } else { recompute(appendingFrom: start) }
    flush()
    return commandId
  }

  /// Moves this device into a session of its own. Resolves once the server has answered.
  public func detach() async -> SessionMoveResult {
    await requestMove("session:detach", EmptyPayload(), detached: true)
  }

  /// Moves this device back into the shared session; with `bringQueue` it carries what it played.
  public func attach(bringQueue: Bool = false) async -> SessionMoveResult {
    await requestMove("session:attach", AttachPayload(bringQueue: bringQueue ? true : nil), detached: false)
  }

  /// Unlike offline playback commands, a handoff is never applied optimistically or replayed.
  public func handoff(to target: String) async -> SessionMoveResult {
    guard !Task.isCancelled else { return .failed("cancelled") }
    guard connection == .online else { return .failed("offline") }
    guard !outOfSession(target) else { return .failed("device_unavailable") }
    let epoch = self.epoch
    let id = UUID().uuidString.lowercased()
    return await withTaskCancellationHandler {
      guard !Task.isCancelled else { return .failed("cancelled") }
      return await withCheckedContinuation { continuation in
        activeHandoffs[id] = continuation
        // The server gives the receiver 12 s for a song, and a fresh 12 s when the song changes
        // meanwhile (it follows the source), up to this deadline.
        let payload = HandoffPayload(deviceId: target, deadlineAt: serverNow() + 26_000, id: id)
        transport.request("session:handoff", payload, timeoutMs: 28_000) { [weak self] result in
          guard let self, let pending = self.activeHandoffs.removeValue(forKey: id) else { return }
          guard self.epoch == epoch, self.connection == .online else {
            return pending.resume(returning: .failed("disconnected"))
          }
          if case .failure(.disconnected) = result {
            return pending.resume(returning: .failed("disconnected"))
          }
          guard case .success(let args) = result, let ack = try? args.decode(CommandAck.self) else {
            return pending.resume(returning: .failed("timeout"))
          }
          switch ack {
          case .failed(let error): pending.resume(returning: .failed(error))
          case .ok(let version):
            // The handoff ack comes after the committed state on the same socket.
            let confirmed = self.server.map { $0.version >= version && $0.session.activeDeviceId == target } ?? false
            pending.resume(returning: confirmed ? .ok : .failed("output_changed"))
          }
        }
      }
    } onCancel: { [weak self] in
      Task { @MainActor in
        guard let self, self.epoch == epoch, self.connection == .online else { return }
        self.transport.emit("session:handoffCancel", HandoffID(id: id))
      }
    }
  }

  /// Position of the current entry now: the engine's while this device plays it, else from the anchor. Poll it.
  public func positionMs() -> Double {
    if isActive(), let status = player?.engine.status, status.entryId == local.current?.id, status.state != .loading, status.state != .error {
      return status.positionMs
    }
    return positionAt(local, serverNow())
  }

  /// Current server time in epoch milliseconds, estimated from `time:sync` round trips.
  public func serverNow() -> Double {
    scheduler.now() + offset
  }

  /// The session as `restore` takes it.
  public func save() -> SavedSession {
    let session = server?.session ?? .initial
    return SavedSession(
      version: server?.version ?? 0, state: session.state, queue: session.queue,
      pending: pending.map { .init(commandId: $0.commandId, command: $0.command, at: $0.at, ackVersion: $0.ackVersion) },
      savedAt: serverNow(), detached: detached
    )
  }

  /**
   * Forgets resolved playback descriptors, so entries resolve again when they next load: for when
   * where an entry plays from changed (a download finished or was removed).
   */
  public func forgetPlayback(trackId: String? = nil) {
    forgotten += 1
    if let trackId {
      forgottenAt.removeAll { $0.trackId == trackId }
      forgottenAt.append((trackId, forgotten))
      if forgottenAt.count > forgottenTracksSize {
        let oldest = forgottenAt.removeFirst()
        allForgottenAt = max(allForgottenAt, oldest.at)
      }
      descriptors.removeAll { $0.key.hasPrefix("\(trackId):") }
    } else {
      allForgottenAt = forgotten
      forgottenAt = []
      descriptors = []
    }
    let affectsPreload = trackId == nil || trackId == preloadTarget?.trackId
    if affectsPreload {
      setPreloadTarget(nil)
      prediction = nil
    }
    guard isActive(), let current = local.current else { return }
    let affectsCurrent = trackId == nil || trackId == current.trackId
    if affectsCurrent && refusedEntryId == current.id { refusedEntryId = nil }
    let engineStatus = player?.engine.status
    let currentNeedsLoad = affectsCurrent && current.state == .ready && current.blocked != true && (
      loadingEntryId == current.id || engineStatus?.entryId != current.id || engineStatus?.state == .error
    )
    if currentNeedsLoad {
      load(current)
    } else if affectsPreload {
      preloadNext()
    }
  }

  public func invalidateDescriptors(forTrackIds ids: some Sequence<String>) {
    for id in ids { forgetPlayback(trackId: id) }
  }

  public func invalidateAllDescriptors() { forgetPlayback() }

  /// Renames this device; the server learns it from a fresh hello.
  public func rename(_ name: String) {
    guard name != device.name else { return }
    device.name = name
    if transport.isConnected { connect() }
  }

  /// Has the engine buffer the current entry so a transfer here starts at once ("Play here" is likely next).
  public func prepareTakeover() {
    guard let player, !isActive(), let current = local.current, current.state == .ready, current.blocked != true,
          !preparingTakeover || preloadTarget?.id != current.id else { return }
    setPreloadTarget(current)
    preparingTakeover = true
    let token = preloadToken
    let resolving = describe(current)
    Task { @MainActor [weak self] in
      guard let self else { return }
      do {
        let descriptor = try await resolving()
        guard token == self.preloadToken, !self.isActive(), self.local.current?.id == current.id, let url = self.streamURL(descriptor) else { return }
        player.engine.preload(EnginePreload(entryId: current.id, url: url, gain: self.gainOf(current, descriptor, self.local), media: EngineMedia(descriptor), continuesAlbum: false))
      } catch {
        if token == self.preloadToken { self.setPreloadTarget(nil) }
      }
    }
  }

  public func setNormalization(_ mode: NormalizationMode) {
    normalization = mode
    if isActive(), let current = local.current { applyGain(current) }
    publish()
  }

  public func setNormalizationTarget(_ target: Double) {
    guard target != normalizationTarget else { return }
    normalizationTarget = target
    if isActive(), let current = local.current { applyGain(current) }
    publish()
  }

  /// Applies the current volume and normalization again (the device's volume changed outside the session).
  public func refreshGain() {
    if isActive(), let current = local.current { applyGain(current) }
  }

  // MARK: Sync

  private func restore(_ saved: SavedSession) {
    server = (saved.version, Session(state: saved.state, queue: saved.queue))
    detached = saved.detached
    pending = saved.pending.filter { $0.command.isValid }.map { Pending(commandId: $0.commandId, command: $0.command, at: $0.at, ackVersion: $0.ackVersion) }
    let session = rebase()
    if session.playing && session.activeDeviceId == device.id {
      let commands = [
        Pending(commandId: newCommandId(), command: .pause, at: saved.savedAt),
        Pending(commandId: newCommandId(), command: .seek(positionMs: positionAt(session, saved.savedAt)), at: saved.savedAt),
      ]
      pending.append(contentsOf: commands)
      restored = (commands, saved.version, saved.savedAt)
    }
    local = rebase()
  }

  private func connect() {
    attempt += 1
    let attempt = self.attempt
    setConnection(.connecting)
    let sentAt = scheduler.now()
    let hello = SessionHello(
      device: device, canPlay: player != nil, detached: detached, prepareHandoff: player != nil ? true : nil, playing: playingHere()
    )
    transport.request("session:hello", hello, timeoutMs: options.requestTimeoutMs) { [weak self] result in
      guard let self, attempt == self.attempt else { return }
      if case .success(let args) = result, let reply = try? args.decode(SessionHelloAck.self) {
        return self.onHello(reply, sentAt: sentAt, attempt: attempt)
      }
      self.scheduler.after(self.options.retryMs) { [weak self] in
        guard let self, attempt == self.attempt, self.transport.isConnected else { return }
        self.connect()
      }
    }
  }

  private func onHello(_ reply: SessionHelloAck, sentAt: Double, attempt: Int) {
    bestRtt = .infinity
    addClockSample(sentAt: sentAt, serverTime: reply.serverTime, receivedAt: scheduler.now())
    epoch += 1
    let previousId = greeted && isActive() ? server?.session.current?.id : nil
    let wasPlayingHere = isActive() && engineIsPlaying()
    let wasDetached = detached
    adopt(reply)
    connection = .online

    // The server says which session this device is in. When it is not the one held here,
    // what waits to be sent was made for the other one.
    let moved = detached != wasDetached
    let asked = move
    if let asked, moved || asked.sent {
      // This hello settles a sent move. A rename can also greet while the move is still queued.
      move = nil
      if moved { pending.removeAll { asked.before.contains($0.commandId) } }
      asked.resolve(moved ? .ok : .failed(asked.timedOut ? "timeout" : "disconnected"))
    } else if moved {
      pending = []
    }

    let restored = self.restored
    self.restored = nil
    // A server that changed the session after the save holds a later position: seeking back to the save would rewind every device.
    if let restored {
      let later = reply.snapshot.version > restored.version && reply.snapshot.state.anchorAt > restored.savedAt
      if moved || later { pending.removeAll { item in restored.commands.contains { $0 === item } } }
    }
    let active = reply.snapshot.state.activeDeviceId
    if let active, active != device.id {
      pending.removeAll { playbackCommands.contains($0.command.type) }
    }
    // A sent advance can have put our entry in history even if its reply was lost.
    // Check before prune removes an acknowledged command with a delayed state.
    let awaitingAdvance = pending.contains { item in
      guard item.sentEpoch != nil else { return false }
      switch item.command {
      case .next, .trackEnded, .playTracks, .playQueueEntry: return true
      default: return false
      }
    }
    prune()
    // After a change of session there is nothing to take back.
    if !moved && active == nil {
      // A forward selection moves the old playable entry to history. A server
      // skip drops a blocked or failed entry, even when the next ID is new.
      if !awaitingAdvance, let previousId, let current = reply.snapshot.state.current,
        previousId != current.id, reply.snapshot.queue.history.contains(where: { $0.id == previousId }) {
        discardReplacedPlayback(wasPlaying: wasPlayingHere)
      } else {
        reclaim(wasPlaying: wasPlayingHere)
      }
    } else if !moved, active == device.id, wasPlayingHere, pending.contains(where: { playbackCommands.contains($0.command.type) }) {
      sendEnginePosition()
    }
    recompute()
    flush()
    syncClock(attempt: attempt, remaining: clockSamples - 1)
    if moved && wasDetached && asked == nil { onDetachedEnded?(reply.detachedEnded ?? .missing) }
  }

  /// Makes a hello's answer (or a move's) the server state held here.
  private func adopt(_ reply: SessionHelloAck) {
    let snapshot = reply.snapshot
    server = (snapshot.version, Session(state: snapshot.state, queue: snapshot.queue))
    heldQueue = nil
    queueVersion = snapshot.queueVersion
    outOfSync = false
    syncing = false
    setDevices(reply.devices)
    detached = { if case .device = snapshot.scope { return true } else { return false } }()
    greeted = true
    remoteSignal = reply.signal
    // The server may have restarted, or this device moved session: it hears it again.
    sentSignal = nil
    lastReport = nil
    offlineExpiredTimer = nil
  }

  private func onMoved(_ reply: SessionHelloAck) {
    adopt(reply)
    pending.removeAll { $0.ackVersion != nil }
    recompute()
    flush()
  }

  private func requestMove<P: Encodable & Sendable>(_ event: String, _ payload: P, detached target: Bool) async -> SessionMoveResult {
    if move != nil { return .failed("busy") }
    if detached == target { return .ok }
    if connection != .online { return .failed("offline") }
    if !canDetach() { return .failed("unsupported") }
    return await withCheckedContinuation { continuation in
      move = Move(event: event, payload: payload, before: pending) { continuation.resume(returning: $0) }
      flush()
    }
  }

  private func send(_ move: Move) {
    move.sent = true
    let epoch = self.epoch
    transport.request(move.event, move.payload, timeoutMs: options.requestTimeoutMs) { [weak self] result in
      guard let self, self.move === move else { return }
      guard case .success(let args) = result, let reply = try? args.decode(SessionMoveAck.self) else {
        // A disconnect or a timeout leaves the outcome unknown until the next hello.
        if case .failure(.disconnected) = result { return }
        guard epoch == self.epoch, self.connection == .online else { return }
        move.timedOut = true
        return self.connect()
      }
      self.move = nil
      switch reply {
      case .failed(let error):
        move.resolve(.failed(error))
        self.flush()
      case .ok(let hello):
        self.pending.removeAll { move.before.contains($0.commandId) }
        self.onMoved(hello)
        move.resolve(.ok)
      }
    }
  }

  private func settleMove(_ result: SessionMoveResult) {
    let move = self.move
    self.move = nil
    move?.resolve(result)
  }

  private func canDetach() -> Bool { player != nil && greeted }

  /// A device playback cannot be moved to: the session held here does not include it.
  private func outOfSession(_ deviceId: String) -> Bool {
    if detached { return deviceId != device.id }
    return devices.contains { $0.id == deviceId && $0.detached != nil }
  }

  /// Another device replaced the song and disconnected. Previous, seeks and
  /// automatic ends still refer to our old queue. Keep queue edits and any new
  /// playback the listener explicitly started after going offline.
  private func discardReplacedPlayback(wasPlaying: Bool) {
    let selection = pending.firstIndex { item in
      switch item.command {
      case .playTracks, .playQueueEntry, .play, .next, .transfer: true
      default: false
      }
    }
    let oldCommands = ..<(selection ?? pending.endIndex)
    let edits = pending[oldCommands].filter { !playbackCommands.contains($0.command.type) }
    pending.replaceSubrange(oldCommands, with: edits)
    if selection != nil { reclaim(wasPlaying: wasPlaying) }
  }

  /// Takes the session back after the server gave up on this device while it kept playing offline, or ended tracks there.
  private func reclaim(wasPlaying: Bool) {
    guard player != nil else { return }
    let ended = pending.firstIndex { if case .trackEnded = $0.command { return true } else { return false } }
    if !wasPlaying && ended == nil { return }
    if let ended {
      pending.insert(Pending(commandId: newCommandId(), command: .transfer(deviceId: device.id, play: true), at: pending[ended].at), at: ended)
    }
    if wasPlaying { enqueue(.transfer(deviceId: device.id, play: true), newCommandId()) }
    sendEnginePosition()
  }

  /// Commands made offline replay as they arrive; the engine's position follows them so the music does not jump back.
  private func sendEnginePosition() {
    guard let status = player?.engine.status, status.entryId == rebase().current?.id,
          status.state != .idle, status.state != .loading, status.state != .error, status.positionMs.isFinite else { return }
    enqueue(.seek(positionMs: max(0, status.positionMs)), newCommandId())
  }

  private func disconnected() {
    if preparation != nil { stopEngine() }
    // Only a move already on the wire needs a hello to discover its outcome.
    if move?.sent == false { settleMove(.failed("disconnected")) }
    flushTimer?.cancel()
    flushTimer = nil
    attempt += 1
    setConnection(.offline)
  }

  private func syncClock(attempt: Int, remaining: Int) {
    guard remaining > 0 else { return }
    transport.request("time:sync", scheduler.now(), timeoutMs: options.requestTimeoutMs) { [weak self] result in
      guard let self, attempt == self.attempt, case .success(let args) = result, let reply = try? args.decode(TimeSyncReply.self) else { return }
      self.addClockSample(sentAt: reply.clientTime, serverTime: reply.serverTime, receivedAt: self.scheduler.now())
      self.syncClock(attempt: attempt, remaining: remaining - 1)
    }
  }

  /// Keeps the offset from the round trip with the lowest RTT, the least skewed by asymmetry.
  private func addClockSample(sentAt: Double, serverTime: Double, receivedAt: Double) {
    let rtt = receivedAt - sentAt
    guard rtt.isFinite, serverTime.isFinite else { return }
    if rtt < 0 {
      if bestRtt == .infinity { offset = serverTime - receivedAt }
      return
    }
    guard rtt < bestRtt else { return }
    bestRtt = rtt
    offset = serverTime - (sentAt + rtt / 2)
  }

  private func onQueue(_ update: QueueUpdate) {
    guard connection == .online else { return }
    if let server, update.version <= server.version { return }
    if let heldQueue, update.version < heldQueue.version { return }
    heldQueue = (update.version, update.queue)
    queueVersion = update.queueVersion
    outOfSync = false
  }

  private func onQueueOps(_ update: SessionQueueOps?, raw: SocketArguments) {
    guard connection == .online, let server, !outOfSync else { return }
    guard let update else {
      // Unreadable: ask for the queue rather than guess.
      outOfSync = true
      return requestSync()
    }
    if update.version <= server.version { return }
    if let heldQueue, update.version < heldQueue.version { return }
    let base = heldQueue?.queue ?? server.session.queue
    let queue = update.baseQueueVersion == queueVersion && holdsScope(update.scope) ? applyQueueOps(base, update.ops, lengths: update.lengths) : nil
    guard let queue else {
      outOfSync = true
      return requestSync()
    }
    heldQueue = (update.version, queue)
    queueVersion = update.queueVersion
  }

  private func holdsScope(_ scope: SessionScope) -> Bool {
    switch scope {
    case .shared: !detached
    case .device(let id): detached && id == device.id
    }
  }

  /// Asks for the whole session after operations did not apply, again every few seconds until it comes.
  private func requestSync() {
    guard !syncing, connection == .online else { return }
    syncing = true
    let epoch = self.epoch
    transport.request("session:sync", EmptyPayload(), timeoutMs: options.requestTimeoutMs) { [weak self] result in
      guard let self, epoch == self.epoch else { return }
      self.syncing = false
      if case .failure(.disconnected) = result { return }
      guard self.outOfSync else { return }
      if case .success(let args) = result, case .ok(let snapshot) = try? args.decode(SessionSyncAck.self), self.adoptSync(snapshot) { return }
      self.scheduler.after(self.options.retryMs) { [weak self] in
        guard let self, epoch == self.epoch, self.outOfSync else { return }
        self.requestSync()
      }
    }
  }

  private func adoptSync(_ snapshot: SessionSnapshot) -> Bool {
    guard let server, holdsScope(snapshot.scope), snapshot.version >= server.version else { return false }
    self.server = (snapshot.version, Session(state: snapshot.state, queue: snapshot.queue))
    if let heldQueue, heldQueue.version <= snapshot.version { self.heldQueue = nil }
    queueVersion = snapshot.queueVersion
    outOfSync = false
    prune()
    recompute()
    return true
  }

  private func onState(_ update: StateUpdate) {
    guard connection == .online, let server, update.version > server.version else { return }
    var queue = server.session.queue
    if let heldQueue, heldQueue.version <= update.version {
      queue = heldQueue.queue
      self.heldQueue = nil
    }
    self.server = (update.version, Session(state: update.state, queue: queue))
    prune()
    recompute()
  }

  private func onServerEvent(_ event: ServerEvent) {
    switch event {
    case .playbackFailed(let trackId, let failure):
      failures.removeAll { $0.trackId == trackId }
      failures.append((trackId, failure))
      if failures.count > failuresKept { failures.removeFirst(failures.count - failuresKept) }
      onEvent?(event)
    case .playbackUnavailable(let trackId, let reason, let kind):
      told = (SessionOutage(trackId: trackId, kind: kind, reason: reason), false)
      publish()
    default:
      onEvent?(event)
    }
  }

  private func enqueue(_ command: SessionCommand, _ commandId: String) {
    pending.append(Pending(commandId: commandId, command: command, at: serverNow()))
  }

  private func flush() {
    guard connection == .online, flushTimer == nil, move?.sent != true else { return }
    // Eight immediate commands, then sixteen per second across dispatches and reconnects.
    let now = scheduler.now()
    if let lastRefill { flushTokens = min(8, flushTokens + max(0, now - lastRefill) / 62.5) }
    lastRefill = now
    for item in pending where item.sentEpoch != epoch {
      if let move, !move.before.contains(item.commandId) { continue }
      guard flushTokens >= 1 else {
        flushTimer = scheduler.after(max(1, (1 - flushTokens) * 62.5)) { [weak self] in
          self?.flushTimer = nil
          self?.flush()
        }
        return
      }
      flushTokens -= 1
      send(item)
      if connection != .online { return }
    }
    if let move, !move.sent { send(move) }
  }

  private func send(_ item: Pending) {
    let epoch = self.epoch
    item.sentEpoch = epoch
    transport.request("session:command", CommandEnvelope(commandId: item.commandId, command: item.command), timeoutMs: options.requestTimeoutMs) { [weak self] result in
      guard let self, epoch == self.epoch else { return }
      if case .failure(.disconnected) = result { return }
      if case .success(let args) = result, let ack = try? args.decode(CommandAck.self) { return self.onAck(item, ack) }
      // Lost while still connected: give up on it. Lost to a disconnect: it is re-sent after the next hello.
      if epoch == self.epoch && self.connection == .online { self.drop(item) }
    }
  }

  private func onAck(_ item: Pending, _ ack: CommandAck) {
    guard pending.contains(where: { $0 === item }) else { return }
    switch ack {
    case .failed: drop(item)
    case .ok(let version):
      item.ackVersion = version
      let count = pending.count
      prune()
      if pending.count != count { recompute() }
    }
  }

  private func drop(_ item: Pending) {
    pending.removeAll { $0 === item }
    recompute()
  }

  /// Forgets commands the server state already includes.
  private func prune() {
    guard let version = server?.version else { return }
    pending.removeAll { item in item.ackVersion.map { $0 <= version } ?? false }
  }

  private func rebase() -> Session {
    applying(pending[...], to: server?.session ?? .initial)
  }

  private func applying(_ commands: ArraySlice<Pending>, to base: Session) -> Session {
    commands.reduce(base) { state, item in
      reduceSession(
        state,
        SessionInput(item.command, now: item.at, commandId: item.commandId, deviceId: playDeviceId(), activeDeviceAway: isAway(state.activeDeviceId))
      )
    }
  }

  private func recompute(appendingFrom start: Int? = nil, seek: Bool = false) {
    let previous = local
    if let start { local = applying(pending[start...], to: previous) } else { local = rebase() }
    // Keep the session clock at the speed an AirPlay or fixed-speed output actually plays.
    let resetRate = greeted && local.rate != 1 && isActive() && (airPlay || !(player?.engine.canSetRate ?? false))
    if resetRate {
      enqueue(.setRate(1), newCommandId())
      local = applying(pending.suffix(1), to: local)
    }
    publish()
    syncEngine(previous, forceSeek: seek)
    if resetRate { flush() }
  }

  // MARK: Store

  private func publish() {
    let isActiveDevice = isActive()
    let canUndo = greeted
    let canSetRate = greeted && !airPlay && (player == nil || player!.engine.canSetRate || !isActiveDevice)
    let signal = currentSignal()
    sendSignal(signal)
    let next = SessionClientSnapshot(
      session: local.state, queue: local.queue, devices: devices, connection: connection, isActiveDevice: isActiveDevice, detached: detached,
      canDetach: canDetach(), canUndo: canUndo, canSetSleepTimer: greeted, canSetRate: canSetRate,
      outage: outage(), away: away(), signal: signal
    )
    updateFields(next)
    updatePeriodicTimers()
    guard next != snapshot else { return }
    snapshot = next
    changes.emit(next)
  }

  private func updateFields(_ next: SessionClientSnapshot) {
    if connectionStatus != next.connection { connectionStatus = next.connection }
    if currentTrackId != next.session.current?.trackId { currentTrackId = next.session.current?.trackId }
    if currentEntryId != next.session.current?.id { currentEntryId = next.session.current?.id }
    if isPlaying != next.session.playing { isPlaying = next.session.playing }
    if hasPendingCommands != !pending.isEmpty { hasPendingCommands = !pending.isEmpty }
    if next.queue != snapshot.queue { queueRevision &+= 1 }
    if next.devices != snapshot.devices { devicesRevision &+= 1 }
    if next.session.activeDeviceId != snapshot.session.activeDeviceId || next.session.volumes != snapshot.session.volumes
      || next.signal != snapshot.signal || next.away != snapshot.away || next.detached != snapshot.detached
      || next.isActiveDevice != snapshot.isActiveDevice { outputRevision &+= 1 }
  }

  private func cancelPeriodicTimers() {
    reportTimer?.cancel()
    reportTimer = nil
  }

  private func updatePeriodicTimers() {
    guard !cleanup.isEmpty, connection == .online, isActive(), local.playing, local.current != nil else {
      return cancelPeriodicTimers()
    }
    if reportTimer == nil {
      reportTimer = scheduler.every(options.reportIntervalMs) { [weak self] in
        guard let self, let player = self.player else { return }
        self.report(player.engine.status, periodic: true)
      }
    }
  }

  /// This device's signal path while it plays the current entry, else the active device's report about it.
  private func currentSignal() -> SignalReport? {
    let current = local.current
    if isActive() {
      guard let current, let descriptor = inEngine[current.id] else { return nil }
      let gain = appliedGain(normalization, descriptor.normalization, gainContext(albumContext: inAlbumContext(current, local)))
      var signal = signalReport(entryId: current.id, descriptor: descriptor, mode: normalization, targetLufs: normalizationTarget, gain: gain, local: descriptor.url.hasPrefix("file:"))
      signal.deviceId = device.id
      return signal
    }
    if let remote = remoteSignal, remote.entryId == current?.id, remote.deviceId == local.activeDeviceId { return remote }
    return nil
  }

  /// Tells the server what this device plays, once its own state has the entry current on this device.
  private func sendSignal(_ signal: SignalReport?) {
    guard var signal, signal.deviceId == device.id, connection == .online else { return }
    guard let held = server?.session, held.current?.id == signal.entryId, held.activeDeviceId == device.id else { return }
    signal.deviceId = nil
    guard signal != sentSignal else { return }
    sentSignal = signal
    transport.emit("session:signal", signal)
  }

  private func setDevices(_ list: [DeviceInfo]) {
    devices = list
    for item in list {
      seen.removeAll { $0.id == item.id }
      seen.append((item.id, item))
    }
    if seen.count > rememberedDevices { seen.removeFirst(seen.count - rememberedDevices) }
  }

  private func isAway(_ deviceId: String?) -> Bool {
    guard connection == .online, let deviceId, deviceId != device.id else { return false }
    return !devices.contains { $0.id == deviceId }
  }

  private func away() -> AwayDevice? {
    guard let id = local.activeDeviceId, isAway(id) else { return nil }
    return AwayDevice(id: id, device: seen.last { $0.id == id }?.device)
  }

  /// The outage told by the server while the session is still paused on it.
  private func outage() -> SessionOutage? {
    guard let told else { return nil }
    let current = local.current
    let on = told.outage.trackId == nil || current?.trackId == told.outage.trackId
    if on && !local.playing && current?.state == .failed {
      self.told = (told.outage, true)
      return told.outage
    }
    if !told.shown && on { return nil }
    self.told = nil
    return nil
  }

  private func setConnection(_ status: ConnectionStatus) {
    connection = status
    publish()
  }

  private func isActive() -> Bool { player != nil && local.activeDeviceId == device.id }

  private func playDeviceId() -> String? { player != nil ? device.id : nil }

  private func newCommandId() -> String {
    serial += 1
    let random = String(UInt32.random(in: 0..<UInt32.max), radix: 36).prefix(6)
    return "\(String(Int64(scheduler.now()), radix: 36))-\(random)-\(String(serial, radix: 36))"
  }

  // MARK: Engine

  private func syncEngine(_ previous: Session, forceSeek: Bool) {
    guard let player else { return }
    let engine = player.engine
    let session = local
    defer { followFade(isActive() && local.playing && local.sleepTimer != nil) }
    guard isActive(), let current = session.current, current.state == .ready, current.blocked != true else {
      if !isActive(), let preparation, let current = session.current,
         current.id == preparation.entry.id, current.state == .ready, current.blocked != true { return }
      return stopEngine(keepingTakeover: !isActive())
    }
    preparation = nil
    preparingTakeover = false

    let status = engine.status
    applyRate()
    if status.entryId != current.id {
      // As for an engine error below: only play or a seek tries a refused entry again.
      let retry = refusedEntryId != current.id || forceSeek || (session.playing && !previous.playing)
      if retry && loadingEntryId != current.id { load(current) }
      return
    }
    if status.state == .error {
      // The engine cannot recover a failed entry; play or a seek retries it with a fresh descriptor.
      let retry = forceSeek || (session.playing && !previous.playing)
      if retry && loadingEntryId != current.id { load(current) }
      return
    }
    let moved = previous.current?.id != current.id || previous.positionMs != session.positionMs || previous.anchorAt != session.anchorAt
    if forceSeek || moved {
      let expected = positionAt(session, serverNow())
      if forceSeek || abs(expected - status.positionMs) > options.driftThresholdMs { engine.seek(expected) }
    }
    let running = status.state == .playing || status.state == .buffering || status.state == .loading
    if session.playing && !running { engine.play() }
    // Activation of an already prepared item can still report paused until audio starts.
    if !session.playing && (running || status.state == .paused) { engine.pause() }
    applyGain(current)
    preloadNext()
  }

  private func applyRate() {
    guard let engine = player?.engine, engine.canSetRate else { return }
    let rate = airPlay ? 1 : local.rate
    guard rate != engineRate else { return }
    engineRate = rate
    engine.setRate(rate)
  }

  private func stopEngine(keepingTakeover: Bool = false) {
    preparation = nil
    guard let player else { return }
    // What was buffered for a takeover is dropped once another entry plays elsewhere.
    if !(keepingTakeover && preparingTakeover && preloadTarget?.id == local.current?.id) {
      setPreloadTarget(nil)
    }
    loadToken += 1
    loadingEntryId = nil
    refusedEntryId = nil
    prediction = nil
    gain = nil
    fade = nil
    inEngine = [:]
    sentSignal = nil
    lastReport = nil
    if player.engine.status.state != .idle { player.engine.stop() }
  }

  /// Plays at zero gain until the server commits the handoff or tells us to discard it.
  private func prepareHandoff(_ request: HandoffPrepare) {
    guard let player, connection == .online, !isActive(), local.current?.id == request.entry.id else { return }
    if preparation != nil { stopEngine() }
    preparation = request
    prepareToken += 1
    let token = prepareToken
    let entry = request.entry
    let resolving = describe(entry)
    Task { @MainActor [weak self] in
      guard let self else { return }
      let descriptor = try? await resolving()
      // The server asks again with the same id when the song changes: only the latest ask loads.
      guard token == self.prepareToken, self.preparation?.id == request.id, self.preparation?.entry.id == entry.id, self.serverNow() < request.deadlineAt else { return }
      guard let descriptor, let url = self.streamURL(descriptor) else {
        self.reportPreparation(request, status: .error, positionMs: 0)
        return
      }
      self.hold(entry.id, descriptor)
      self.gain = 0
      self.applyRate()
      let elapsed = request.playing && !request.stalled ? max(0, self.serverNow() - request.anchorAt) * request.rate : 0
      let position = request.positionMs + elapsed
      let startMs = entry.durationMs > 0 ? min(Double(entry.durationMs), position) : position
      player.engine.load(EngineLoad(
        entryId: entry.id, url: url, startMs: startMs, autoplay: request.playing, gain: 0, media: EngineMedia(descriptor)
      ))
    }
  }

  private func reportPreparation(_ request: HandoffPrepare, status: EngineReport.Status, positionMs: Double) {
    guard connection == .online else { return }
    transport.emit("session:report", EngineReport(
      entryId: request.entry.id, status: status, positionMs: positionMs, at: serverNow(), handoffId: request.id
    ))
  }

  private func load(_ entry: QueueEntry) {
    guard let player else { return }
    loadToken += 1
    let token = loadToken
    loadingEntryId = entry.id
    refusedEntryId = nil
    let asked = local
    let startMs = startPosition(asked)
    let resolving = describe(entry)
    Task { @MainActor [weak self] in
      guard let self else { return }
      let descriptor: PlaybackDescriptor
      do {
        descriptor = try await resolving()
      } catch {
        guard token == self.loadToken else { return }
        self.loadingEntryId = nil
        let willRetry = !error.asAPIError.isRefusal
        if willRetry && self.unloaded?.entryId != entry.id {
          self.unloaded = (entry.id, asked.anchorAt, asked.positionMs, startMs)
        }
        if !willRetry {
          self.refusedEntryId = entry.id
        }
        // Whatever the engine still holds is the entry before this one; it must not go on playing.
        if player.engine.status.entryId != entry.id && player.engine.status.state != .idle { player.engine.stop() }
        self.reportLoadFailure(entry, status: willRetry ? .buffering : .error)
        if willRetry {
          self.scheduler.after(self.options.retryMs) { [weak self] in
            guard let self, token == self.loadToken else { return }
            self.syncEngine(self.local, forceSeek: false)
          }
        }
        player.onLoadError?(entry, error, willRetry)
        return
      }
      guard token == self.loadToken else { return }
      self.loadingEntryId = nil
      let session = self.local
      guard session.current?.id == entry.id, let url = self.streamURL(descriptor) else { return }
      self.hold(entry.id, descriptor)
      let gain = self.gainOf(entry, descriptor, session)
      self.gain = gain
      // Time spent unable to load (offline) is not time played: a retry starts where the first try would have.
      let unloaded = self.unloaded
      self.unloaded = nil
      let waited = unloaded.map { $0.entryId == entry.id && $0.anchorAt == session.anchorAt && $0.anchorMs == session.positionMs } ?? false
      self.applyFade()
      player.engine.load(EngineLoad(
        entryId: entry.id, url: url, startMs: waited ? unloaded!.startMs : self.startPosition(session), autoplay: session.playing, gain: gain, media: EngineMedia(descriptor)
      ))
      self.preloadNext()
      // The signal path follows what the engine now holds.
      self.publish()
    }
  }

  /// Where a load starts: the session clock, except for an entry that has only just started (an exact seek that short drops a streaming player's buffer).
  private func startPosition(_ session: Session) -> Double {
    let expected = positionAt(session, serverNow())
    return session.positionMs == 0 && expected < options.driftThresholdMs ? 0 : expected
  }

  /// Preloads the entry `trackEnded` would start, so the engine can continue without a gap.
  private func preloadNext() {
    guard let player, let current = local.current else { return }
    let session = local
    let key = PredictionKey(revision: queueRevision, current: current, fromManual: session.fromManual, context: session.context,
                            repeatMode: session.repeat, playing: session.playing, shuffle: session.shuffle, autoplay: session.autoplay, timer: session.sleepTimer)
    if prediction == key { return }
    prediction = key
    let predicted = reduceSession(session, SessionInput(.trackEnded(entryId: current.id), now: serverNow(), commandId: endCommandId(current.id), deviceId: device.id))
    let next: QueueEntry? = predicted.playing && predicted.current != nil && predicted.current!.id != current.id && predicted.current!.state == .ready && predicted.current!.blocked != true
      ? predicted.current : nil
    if next?.id == preloadTarget?.id { return }
    setPreloadTarget(next)
    let token = preloadToken
    guard let next else { return }
    let resolving = describe(next)
    Task { @MainActor [weak self] in
      guard let self else { return }
      do {
        let descriptor = try await resolving()
        guard token == self.preloadToken, self.isActive(), let url = self.streamURL(descriptor) else { return }
        self.hold(next.id, descriptor)
        player.engine.preload(EnginePreload(
          entryId: next.id, url: url, gain: self.gainOf(next, descriptor, predicted), media: EngineMedia(descriptor),
          continuesAlbum: self.followsInAlbum(current, next, session, predicted)
        ))
      } catch {
        // A refusal stays the target, so only a new target or `forgetPlayback` asks again.
        if error.asAPIError.isRefusal { return }
        if token == self.preloadToken {
          self.setPreloadTarget(nil)
          self.prediction = nil
        }
      }
    }
  }

  private func setPreloadTarget(_ target: QueueEntry?) {
    guard target != nil || preloadTarget != nil else { return }
    if preloadTarget != nil { player?.engine.preload(nil) }
    preparingTakeover = false
    preloadTarget = target
    preloadToken += 1
  }

  private func hold(_ entryId: String, _ descriptor: PlaybackDescriptor) {
    inEngine[entryId] = descriptor
    for id in inEngine.keys where id != entryId && id != local.current?.id && id != preloadTarget?.id {
      inEngine[id] = nil
    }
  }

  private func endCommandId(_ entryId: String) -> String {
    if endCommand?.entryId != entryId { endCommand = (entryId, newCommandId()) }
    return endCommand!.commandId
  }

  /**
   * Starts resolving `entry`; await the function it returns for the descriptor. The cache is
   * read and the forget count noted when it is called, as client-core does before its first
   * `await`, not when the task awaiting it first runs: a `forgetPlayback` in between must
   * keep the answer out of the cache.
   */
  private func describe(_ entry: QueueEntry) -> @MainActor () async throws -> PlaybackDescriptor {
    let key = descriptorKey(entry)
    if let cached = descriptors.last(where: { $0.key == key })?.descriptor, cached.expiresAtMs - descriptorMarginMs > serverNow() {
      return { cached }
    }
    let begun = forgotten
    return { [weak self] in
      guard let self, let player = self.player else { throw APIError.cancelled }
      let descriptor = try await player.resolvePlayback(entry)
      // Where it plays from may have changed while it was asked: good for this load, not for the next.
      if self.allForgottenAt > begun || (self.forgottenAt.last { $0.trackId == entry.trackId }?.at ?? 0) > begun { return descriptor }
      self.descriptors.removeAll { $0.key == key }
      self.descriptors.append((key, descriptor))
      if self.descriptors.count > descriptorCacheSize { self.descriptors.removeFirst() }
      return descriptor
    }
  }

  private func descriptorKey(_ entry: QueueEntry) -> String {
    "\(entry.trackId):\(entry.albumId ?? "")"
  }

  private func streamURL(_ descriptor: PlaybackDescriptor) -> URL? {
    guard let player else { return nil }
    return resolveStreamURL(base: player.baseUrl, descriptor.url)
  }

  private func gainOf(_ entry: QueueEntry, _ descriptor: PlaybackDescriptor?, _ session: Session) -> Double {
    let volume = player?.systemVolume == true ? 1 : session.volumes[device.id] ?? 1
    let fade = entry.id == session.current?.id && !(player?.engine.canFade ?? false) ? fadeOf(session) : 1
    return volume * fade * appliedGain(normalization, descriptor?.normalization, gainContext(albumContext: inAlbumContext(entry, session))).gain
  }

  private func gainContext(albumContext: Bool) -> GainContext {
    GainContext(albumContext: albumContext, canBoost: player?.canBoost ?? false, limiter: player?.limiter ?? false, targetLufs: normalizationTarget)
  }

  private func inAlbumContext(_ entry: QueueEntry, _ session: Session) -> Bool {
    !session.shuffle && session.context?.type == .album && session.context?.id == entry.albumId
  }

  private func followsInAlbum(_ current: QueueEntry, _ next: QueueEntry, _ session: Session, _ predicted: Session) -> Bool {
    !session.fromManual && !predicted.fromManual && current.albumId != nil && current.albumId == next.albumId && inAlbumContext(current, session) && inAlbumContext(next, predicted)
  }

  private func fadeOf(_ session: Session) -> Double {
    guard let remaining = remainingSleep(session) else { return 1 }
    return min(1, max(0, remaining / sleepFadeMs))
  }

  private func remainingSleep(_ session: Session) -> Double? {
    guard let timer = session.sleepTimer else { return nil }
    if case .time(let endsAt, _) = timer, offlineExpiredTimer == endsAt { return nil }
    let status = player?.engine.status
    let engineMs = status.flatMap { $0.entryId == session.current?.id && $0.state != .loading && $0.state != .error ? $0.positionMs : nil }
    func queued() -> Double? {
      if local.queue != session.queue { return sleepQueueDuration(session.queue) }
      if queueDuration?.revision != queueRevision { queueDuration = (queueRevision, sleepQueueDuration(session.queue)) }
      return queueDuration?.ms
    }
    return remainingSleepTime(session, now: serverNow(), positionMs: engineMs, queuedDuration: queued())
  }

  private func followFade(_ on: Bool) {
    guard on, let remaining = remainingSleep(local) else {
      fadeTimer?.cancel()
      fadeTimer = nil
      fadeWakeAt = nil
      return
    }
    if remaining > 12_000 {
      let delay = max(1, remaining - 12_000)
      let wake = scheduler.now() + delay
      if let fadeWakeAt, abs(fadeWakeAt - wake) < 1 { return }
      fadeTimer?.cancel()
      fadeWakeAt = wake
      fadeTimer = scheduler.after(delay) { [weak self] in
        guard let self else { return }
        self.fadeTimer = nil
        self.fadeWakeAt = nil
        self.followFade(self.isActive() && self.local.playing)
      }
      return
    }
    if fadeTimer != nil && fadeWakeAt == nil { return }
    fadeTimer?.cancel()
    fadeWakeAt = nil
    fadeTimer = scheduler.every(fadeTickMs) { [weak self] in
      guard let self, self.isActive(), let current = self.local.current, current.state == .ready else { return }
      self.applyGain(current)
      if self.connection != .online, self.local.playing, case .time(let endsAt, _) = self.local.sleepTimer, self.serverNow() >= endsAt + sleepOfflineGraceMs {
        self.offlineExpiredTimer = endsAt
        self.dispatch(.pause)
      }
    }
  }

  private func applyGain(_ entry: QueueEntry) {
    applyFade()
    let key = descriptorKey(entry)
    let descriptor = inEngine[entry.id] ?? descriptors.last { $0.key == key }?.descriptor
    let gain = gainOf(entry, descriptor, local)
    guard gain != self.gain else { return }
    self.gain = gain
    player?.engine.setGain(gain)
  }

  private func applyFade() {
    guard let engine = player?.engine, engine.canFade else { return }
    let fade = fadeOf(local)
    guard fade != self.fade else { return }
    self.fade = fade
    engine.setFade(fade)
  }

  /// What this device's player plays for the session, for a hello: an active device back within
  /// the server's grace period resumes from it when its music played on, else where it stopped.
  private func playingHere() -> SessionHello.Playing? {
    guard isActive(), let status = player?.engine.status, let entryId = status.entryId,
          status.state == .playing || status.state == .buffering else { return nil }
    return SessionHello.Playing(entryId: entryId, positionMs: max(0, status.positionMs), at: serverNow())
  }

  private func engineIsPlaying() -> Bool {
    guard let status = player?.engine.status else { return false }
    if status.state == .playing || status.state == .buffering { return true }
    // A song another device just switched to is still loading here, but it is the one this device plays.
    return status.state == .loading && local.playing && status.entryId == local.current?.id
  }

  private func onEngineEvent(_ event: EngineEvent) {
    switch event {
    case .ended(let entryId):
      // At the end of the queue the stopped entry stays current. Ignore a second callback
      // until playback has actually resumed, even if another song has since been queued.
      guard isActive(), local.playing, entryId == local.current?.id else { return }
      if let nextEntryId = player?.engine.status.entryId, nextEntryId != entryId {
        // The new slot still has the gain from preload. Reapply the current level even
        // if it matches the one we last sent to the previous slot.
        gain = nil
      }
      let start = pending.count
      enqueue(.trackEnded(entryId: entryId), endCommandId(entryId))
      // The enqueued command keeps its ID for retries. Play can restart this same entry.
      endCommand = nil
      followStart(entryId)
      recompute(appendingFrom: start)
      flush()
    case .error(let entryId, _):
      // A stale signed URL is the likeliest cause; resolve afresh on the next load.
      if let current = local.current, current.id == entryId {
        let key = descriptorKey(current)
        descriptors.removeAll { $0.key == key }
      }
    case .status(let status):
      if status.airPlay != airPlay {
        airPlay = status.airPlay
        recompute()
      }
      let finishedLoading = engineState == .loading && status.state != .loading && status.state != .idle
      engineState = status.state
      report(status, periodic: false)
      if local.sleepTimer != nil { followFade(isActive() && local.playing) }
      // A command may have arrived while the engine was loading with the old play state.
      if finishedLoading { syncEngine(local, forceSeek: false) }
    }
  }

  /// A song started past its leading silence: the session starts it there too.
  private func followStart(_ endedId: String) {
    guard let status = player?.engine.status else { return }
    if status.entryId == endedId || status.entryId != preloadTarget?.id || status.positionMs < skippedStartMs { return }
    enqueue(.seek(positionMs: status.positionMs.rounded()), newCommandId())
  }

  /// Nothing is loaded for `entry`, so the engine cannot report: say it here, so other devices' clocks stop.
  private func reportLoadFailure(_ entry: QueueEntry, status: EngineReport.Status) {
    let session = local
    guard isActive(), connection == .online, session.current?.id == entry.id, session.playing else { return }
    let key = "\(entry.id):\(status.rawValue)"
    guard key != lastReport else { return }
    lastReport = key
    transport.emit("session:report", EngineReport(entryId: entry.id, status: status, positionMs: positionAt(session, serverNow()), at: serverNow()))
  }

  private func report(_ status: EngineStatus, periodic: Bool) {
    let reported: EngineReport.Status? = switch status.state {
    case .playing: .playing
    case .paused: .paused
    case .loading, .buffering: .buffering
    case .error: .error
    case .idle, .ended: nil
    }
    if let preparation, status.entryId == preparation.entry.id, let reported {
      let result = reported == .paused && preparation.playing ? .error : reported
      if result != .buffering { reportPreparation(preparation, status: result, positionMs: status.positionMs) }
      return
    }
    guard let reported, let entryId = status.entryId, isActive(), connection == .online, entryId == local.current?.id else { return }
    let key = "\(entryId):\(reported.rawValue)"
    if !periodic && key == lastReport { return }
    lastReport = key
    transport.emit("session:report", EngineReport(entryId: entryId, status: reported, positionMs: status.positionMs, at: serverNow()))
  }
}

struct EmptyPayload: Codable, Sendable {}

struct HandoffPayload: Codable, Sendable {
  var deviceId: String
  var deadlineAt: Double
  var id: String
}

private struct HandoffID: Codable, Sendable {
  let id: String
}

struct HandoffPrepare: Codable, Sendable {
  let id: String
  let entry: QueueEntry
  let positionMs: Double
  let anchorAt: Double
  let rate: Double
  let playing: Bool
  let stalled: Bool
  let deadlineAt: Double
}

struct AttachPayload: Codable, Sendable {
  var bringQueue: Bool?
}
