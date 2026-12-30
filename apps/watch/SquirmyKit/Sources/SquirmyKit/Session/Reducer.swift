import Foundation

/**
 * The session reducer, ported from `packages/client-core/src/session/reducer.ts`. Every client
 * and the server run the same one, so a command applied here optimistically lands exactly as
 * the server will apply it. Keep the two in step: the tests in `ReducerTests` are ported from
 * `reducer.test.ts`.
 *
 * Where the TypeScript returns the same object for a no-op, this returns an equal value;
 * callers compare with `==` (arrays compare their buffers first, so an unchanged queue is cheap).
 */

/// Most entries kept in `history`.
public let historyLimit = 50
/// Most entries kept in `playedInCycle`; matches the largest `playTracks`.
public let cycleLimit = 5000
/// Most entries of `playedInCycle` shown above the song playing in a queue view.
public let previousDisplayLimit = 30
/// `previous` restarts the current entry when at least this far in.
public let previousRestartMs: Double = 3000
/// Ids of entries that left the session may linger in `playOrder`; past this many extra it is pruned.
private let playOrderSlack = 200

/// The whole session as the reducer sees it: both halves of the wire format, flattened.
public struct Session: Sendable, Hashable {
  public var state: SessionState
  public var queue: SessionQueue

  public init(state: SessionState = SessionState(), queue: SessionQueue = SessionQueue()) {
    self.state = state
    self.queue = queue
  }

  /// An empty, paused session with no active device.
  public static let initial = Session()

  // Flattened accessors, so the port reads like the original.
  public var current: QueueEntry? { get { state.current } set { state.current = newValue } }
  public var playing: Bool { get { state.playing } set { state.playing = newValue } }
  public var positionMs: Double { get { state.positionMs } set { state.positionMs = newValue } }
  public var anchorAt: Double { get { state.anchorAt } set { state.anchorAt = newValue } }
  public var rate: Double { get { state.rate } set { state.rate = newValue } }
  public var stalled: Bool { get { state.stalled } set { state.stalled = newValue } }
  public var activeDeviceId: String? { get { state.activeDeviceId } set { state.activeDeviceId = newValue } }
  public var shuffle: Bool { get { state.shuffle } set { state.shuffle = newValue } }
  public var `repeat`: RepeatMode { get { state.repeat } set { state.repeat = newValue } }
  public var autoplay: Bool { get { state.autoplay } set { state.autoplay = newValue } }
  public var context: PlaybackContext? { get { state.context } set { state.context = newValue } }
  public var fromManual: Bool { get { state.fromManual } set { state.fromManual = newValue } }
  public var volumes: [String: Double] { get { state.volumes } set { state.volumes = newValue } }
  public var sleepTimer: SleepTimer? { get { state.sleepTimer } set { state.sleepTimer = newValue } }
  public var manual: [QueueEntry] { get { queue.manual } set { queue.manual = newValue } }
  public var upcoming: [QueueEntry] { get { queue.queue } set { queue.queue = newValue } }
  public var history: [QueueEntry] { get { queue.history } set { queue.history = newValue } }
  public var autoplayQueue: [QueueEntry] { get { queue.autoplayQueue } set { queue.autoplayQueue = newValue } }
  public var playOrder: [String] { get { queue.playOrder } set { queue.playOrder = newValue } }
  public var playedInCycle: [QueueEntry] { get { queue.playedInCycle } set { queue.playedInCycle = newValue } }

  public subscript(list: QueueMoveList) -> [QueueEntry] {
    get {
      switch list {
      case .manual: manual
      case .queue: upcoming
      case .autoplayQueue: autoplayQueue
      }
    }
    set {
      switch list {
      case .manual: manual = newValue
      case .queue: upcoming = newValue
      case .autoplayQueue: autoplayQueue = newValue
      }
    }
  }

  /// What plays after the current entry before any repeat or suggestion: `manual`, then `queue`.
  public var upcomingEntries: [QueueEntry] { manual.isEmpty ? upcoming : manual + upcoming }

}

/// The input of one reduction.
public struct SessionInput: Sendable {
  public var command: AnySessionCommand
  /// Server epoch milliseconds at which the command takes effect.
  public var now: Double
  /// Entries the command creates get ids `<commandId>.<n>`.
  public var commandId: String
  /// The device that sent it; pass it only for devices that can play.
  public var deviceId: String?
  /// True when the session's current active device is away (disconnected, within its grace
  /// period). Commands from `deviceId` that start playback then take over instead of leaving
  /// playback on a device that is not there.
  public var activeDeviceAway: Bool

  public init(command: AnySessionCommand, now: Double, commandId: String, deviceId: String? = nil, activeDeviceAway: Bool = false) {
    self.command = command
    self.now = now
    self.commandId = commandId
    self.deviceId = deviceId
    self.activeDeviceAway = activeDeviceAway
  }

  public init(_ command: SessionCommand, now: Double, commandId: String, deviceId: String? = nil, activeDeviceAway: Bool = false) {
    self.init(command: .client(command), now: now, commandId: commandId, deviceId: deviceId, activeDeviceAway: activeDeviceAway)
  }

  public init(_ command: ServerSessionCommand, now: Double, commandId: String, deviceId: String? = nil, activeDeviceAway: Bool = false) {
    self.init(command: .server(command), now: now, commandId: commandId, deviceId: deviceId, activeDeviceAway: activeDeviceAway)
  }
}

/// True when the queue half differs: the server bumps `queueVersion`.
public func queueChanged(_ previous: Session, _ next: Session) -> Bool {
  previous.queue != next.queue
}

/// How many entries count toward `queueLimit`: those of `manual` and `queue`.
public func queuedCount(_ queue: SessionQueue) -> Int {
  queue.manual.count + queue.queue.count
}

/**
 * Position of the current entry at server time `now`. Advances only while
 * `playing && !stalled`, and is capped at the entry's duration when it is known.
 */
public func positionAt(_ state: SessionState, _ now: Double) -> Double {
  guard let current = state.current else { return 0 }
  let elapsed = state.playing && !state.stalled ? max(0, now - state.anchorAt) : 0
  return capPosition(current, state.positionMs + elapsed * state.rate)
}

public func positionAt(_ session: Session, _ now: Double) -> Double {
  positionAt(session.state, now)
}

/// A random seed for `setShuffle` and `playTracks`.
public func randomSeed() -> Int {
  // On arm64_32, the exclusive upper bound 2^31 would overflow Int.
  Int.random(in: 0...Int(Int32.max))
}

/**
 * What a queue view shows above the song playing: `history` without entries already shown in
 * `previous`, then the tail of `playedInCycle`.
 */
public func queueBehind<T: Identifiable>(history: [T], playedInCycle: [T], limit: Int = previousDisplayLimit) -> (history: [T], previous: [T]) where T.ID == String {
  let previous = limit > 0 ? Array(playedInCycle.suffix(limit)) : []
  if previous.isEmpty { return (history, previous) }
  let shown = Set(previous.map(\.id))
  return (history.filter { !shown.contains($0.id) }, previous)
}

/**
 * Applies one command. Pure and deterministic. Returns the session unchanged when the command
 * is invalid, unknown or changes nothing.
 */
public func reduceSession(_ session: Session, _ input: SessionInput) -> Session {
  if case .client(let command) = input.command, !command.isValid { return session }
  guard input.now.isFinite else { return session }
  var serial = 0
  let context = ReduceContext(now: input.now, deviceId: input.deviceId, activeDeviceAway: input.activeDeviceAway) {
    defer { serial += 1 }
    return "\(input.commandId).\(String(serial, radix: 36))"
  }
  var playHere = false
  if case .client(let command) = input.command { playHere = command.playHere }
  if playHere {
    guard let deviceId = input.deviceId else { return session }
    if case .client(.play) = input.command, session.playing, let active = session.activeDeviceId, active != deviceId { return session }
  }
  var changed = false
  var next = apply(session, input.command, context, changed: &changed)
  if !changed && next == session { return session }
  if next.playOrder.count > next.upcoming.count + next.playedInCycle.count + 1 + playOrderSlack { next = prunePlayOrder(next) }
  let takeOver = next.activeDeviceId == nil
    || playHere
    || (context.activeDeviceAway && isPlaybackStart(input.command))
  if next.playing, let deviceId = input.deviceId, next.activeDeviceId != deviceId, takeOver {
    next.activeDeviceId = deviceId
    next.stalled = isPreparing(next.current)
  }
  return next
}

/// Commands that take over playback for `deviceId` when the active device is away.
private func isPlaybackStart(_ command: AnySessionCommand) -> Bool {
  guard case .client(let client) = command else { return false }
  switch client {
  case .play, .playTracks, .playQueueEntry, .next, .previous: return true
  default: return false
  }
}

/// The session without its sleep timer.
public func withoutSleepTimer(_ s: Session) -> Session {
  var next = s
  next.sleepTimer = nil
  return next
}

private final class ReduceContext {
  let now: Double
  let deviceId: String?
  let activeDeviceAway: Bool
  private let makeId: () -> String

  init(now: Double, deviceId: String?, activeDeviceAway: Bool, makeId: @escaping () -> String) {
    self.now = now
    self.deviceId = deviceId
    self.activeDeviceAway = activeDeviceAway
    self.makeId = makeId
  }

  func nextId() -> String { makeId() }
}

private func apply(_ s: Session, _ command: AnySessionCommand, _ context: ReduceContext, changed: inout Bool) -> Session {
  let now = context.now
  switch command {
  case .client(let command):
    switch command {
    case .play:
      guard let current = s.current, current.isPlayable else { return advance(s, context, .manual) }
      if s.playing {
        guard context.activeDeviceAway, let deviceId = context.deviceId, s.activeDeviceId != deviceId else { return s }
        changed = true
        return reanchor(s, now)
      }
      let atEnd = current.durationMs > 0 && s.positionMs >= Double(current.durationMs)
      var next = s
      next.playing = true
      next.positionMs = atEnd ? 0 : s.positionMs
      next.anchorAt = now
      return next
    case .pause:
      guard s.playing else { return s }
      var next = reanchor(s, now)
      next.playing = false
      return next
    case .next:
      return advance(s, context, .manual)
    case .previous(let restart):
      return previous(s, now, restart ?? true, changed: &changed)
    case .seek(let positionMs):
      guard let current = s.current, current.state != .preparing else { return s }
      var next = s
      next.positionMs = capPosition(current, positionMs)
      next.anchorAt = now
      return next
    case .setRate(let rate):
      if rate == s.rate { return s }
      var next = s.playing ? reanchor(s, now) : s
      next.rate = rate
      return next
    case .setShuffle(let value, let seed):
      if value == s.shuffle { return s }
      return value ? shuffleOn(s, seed) : shuffleOff(s, context)
    case .setRepeat(let value):
      if value == s.repeat { return s }
      var next = s
      next.repeat = value
      return next
    case .setAutoplay(let value):
      if value == s.autoplay { return s }
      var next = s
      next.autoplay = value
      return next
    case .playTracks(let tracks, let startIndex, let shuffleOverride, let seed, let playContext, _, _):
      let entries = tracks.map { toEntry($0, context.nextId()) }
      let shuffle = shuffleOverride ?? s.shuffle
      let order = shuffle ? shuffleEntries(entries, seed: seed) : entries
      let requested: QueueEntry? = startIndex == nil ? order.first(where: \.isPlayable) : entries[min(startIndex!, entries.count - 1)]
      let requestedAt = requested.flatMap { r in order.firstIndex { $0.id == r.id } } ?? -1
      let start: QueueEntry?
      if let requested, requested.isPlayable {
        start = requested
      } else {
        start = (requestedAt >= 0 ? order[requestedAt...].first(where: \.isPlayable) : nil) ?? order.first(where: \.isPlayable)
      }
      guard let start, let at = order.firstIndex(where: { $0.id == start.id }) else { return s }
      let upcoming = shuffle ? Array(order[(at + 1)...]) + Array(order[..<at]) : Array(order[(at + 1)...])
      var next = startEntry(s, start, now, playing: true, fromManual: false)
      next.upcoming = upcoming
      next.shuffle = shuffle
      next.playOrder = shuffle ? entries.map(\.id) : []
      next.playedInCycle = shuffle ? [] : order[..<at].map(markSkipped)
      next.autoplayQueue = []
      next.context = playContext
      return next
    case .continueFrom(let tracks, let index, let seed, let playContext):
      return continueFrom(s, tracks: tracks, index: index, seed: seed, playContext: playContext, context)
    case .enqueue(let tracks, let placement):
      // Refused whole rather than cut short, so the client and the server agree on it.
      if queuedCount(s.queue) + tracks.count > queueLimit { return s }
      let entries = tracks.map { toEntry($0, context.nextId()) }
      var next = s
      next.manual = placement == .next ? entries + s.manual : s.manual + entries
      return next
    case .playQueueEntry(let entryId, _):
      return jump(s, entryId, now)
    case .removeFromQueue(let entryId):
      let manual = s.manual.filter { $0.id != entryId }
      let queue = s.upcoming.filter { $0.id != entryId }
      let autoplayQueue = s.autoplayQueue.filter { $0.id != entryId }
      let history = s.history.filter { $0.id != entryId }
      let playedInCycle = s.playedInCycle.filter { $0.id != entryId }
      if manual.count == s.manual.count
        && queue.count == s.upcoming.count
        && autoplayQueue.count == s.autoplayQueue.count
        && history.count == s.history.count
        && playedInCycle.count == s.playedInCycle.count
      {
        return s
      }
      var next = s
      next.manual = manual
      next.upcoming = queue
      next.autoplayQueue = autoplayQueue
      next.history = history
      next.playedInCycle = playedInCycle
      if queue.count != s.upcoming.count || playedInCycle.count != s.playedInCycle.count {
        next.playOrder = s.playOrder.filter { $0 != entryId }
      }
      return next
    case .moveInQueue(let entryId, let toIndex, let toList):
      return moveInQueue(s, entryId, toIndex, toList)
    case .clearQueue:
      if s.manual.isEmpty { return s }
      var next = s
      next.manual = []
      return next
    case .clearHistory:
      if s.history.isEmpty { return s }
      var next = s
      next.history = []
      return next
    case .undo:
      // Only the server keeps what an edit replaced; its answer brings the change.
      return s
    case .transfer(let deviceId, let play):
      let playing = (play ?? s.playing) && s.current != nil && s.current!.isPlayable
      if deviceId == s.activeDeviceId && playing == s.playing { return s }
      var next = reanchor(s, now)
      next.activeDeviceId = deviceId
      next.playing = playing
      next.stalled = isPreparing(s.current)
      return next
    case .setVolume(let deviceId, let value):
      if s.volumes[deviceId] == value { return s }
      var next = s
      next.volumes[deviceId] = value
      return next
    case .setSleepTimer(let timer):
      guard let timer else { return withoutSleepTimer(s) }
      var next = s
      switch timer {
      case .time(let durationMs):
        next.sleepTimer = .time(endsAt: now + Double(durationMs), durationMs: durationMs)
      case .track:
        if s.sleepTimer == .track { return s }
        next.sleepTimer = .track
      case .queue:
        if s.sleepTimer == .queue { return s }
        next.sleepTimer = .queue
      }
      return next
    case .trackEnded(let entryId):
      guard let current = s.current, entryId == current.id else { return s }
      if let deviceId = context.deviceId, let active = s.activeDeviceId, deviceId != active { return s }
      let ended = advance(s, context, .ended)
      // The sleep timer stops here: on what would play next, paused. Repeat one gives way to it too.
      if sleepsAtEnd(s) {
        var next = withoutSleepTimer(ended)
        next.playing = false
        return next
      }
      return ended
    }
  case .server(let command):
    switch command {
    case .endSleepTimer:
      guard case .time(let endsAt, _) = s.sleepTimer, now >= endsAt else { return s }
      if s.playing {
        var paused = reanchor(s, now)
        paused.playing = false
        return withoutSleepTimer(paused)
      }
      return withoutSleepTimer(s)
    case .setEntryState(let trackId, let state):
      return setEntryState(s, trackId, state, context)
    case .setBlockedTracks(let trackIds, let blocked):
      return setBlockedTracks(s, trackIds, blocked, context)
    case .updateTracks(let tracks, let albums):
      return updateTracks(s, tracks, albums)
    case .setAutoplayQueue(let tracks):
      if tracks.isEmpty && s.autoplayQueue.isEmpty { return s }
      var next = s
      next.autoplayQueue = tracks.prefix(queueLimit).map {
        var entry = toEntry($0, context.nextId())
        entry.autoplay = true
        return entry
      }
      return next
    case .appendAutoplayQueue(let tracks):
      let space = queueLimit - s.autoplayQueue.count
      if tracks.isEmpty || space <= 0 { return s }
      var next = s
      next.autoplayQueue.append(contentsOf: tracks.prefix(space).map {
        var entry = toEntry($0, context.nextId())
        entry.autoplay = true
        return entry
      })
      return next
    case .deviceLost(let deviceId):
      guard s.activeDeviceId == deviceId else { return s }
      var next = reanchor(s, now)
      next.playing = false
      next.activeDeviceId = nil
      next.stalled = isPreparing(s.current)
      return next
    case .syncPosition(let entryId, let positionMs, let stalled):
      guard let current = s.current, current.id == entryId, current.state != .preparing else { return s }
      var next = s
      next.positionMs = capPosition(current, positionMs)
      next.anchorAt = now
      next.stalled = stalled
      return next
    }
  }
}

/// The sleep timer stops playback when the current entry ends.
private func sleepsAtEnd(_ s: Session) -> Bool {
  switch s.sleepTimer {
  case .track: true
  case .queue: !s.manual.contains(where: \.isPlayable) && !s.upcoming.contains(where: \.isPlayable)
  default: false
  }
}

private func continueFrom(_ s: Session, tracks: [QueueSeed], index: Int, seed: Int, playContext: PlaybackContext, _ context: ReduceContext) -> Session {
  guard let current = s.current, index < tracks.count, tracks[index].trackId == current.trackId else { return s }
  let entries = tracks.enumerated().map { offset, seed in offset == index ? current : toEntry(seed, context.nextId()) }
  let before = Array(entries[..<index])
  let after = Array(entries[(index + 1)...])
  var base = s
  base.fromManual = false
  base.context = playContext
  base.autoplayQueue = []
  // Shuffled, the rest of the list is queued in a new order, as playTracks with shuffle would.
  if s.shuffle {
    base.upcoming = shuffleEntries(after + before, seed: seed)
    base.playedInCycle = []
    base.playOrder = entries.map(\.id)
    return base
  }
  base.upcoming = after
  base.playedInCycle = before.suffix(cycleLimit).map(markSkipped)
  base.playOrder = []
  return base
}

/// Why playback moves on: `manual` (next, or play with nothing current), `ended` (honors repeat one) or `failed` (keeps the play state).
private enum AdvanceReason { case manual, ended, failed }

private func advance(_ s: Session, _ context: ReduceContext, _ reason: AdvanceReason) -> Session {
  let now = context.now
  let playing = reason == .failed ? s.playing : true

  if reason == .ended, s.repeat == .one, let current = s.current, current.isPlayable {
    // Under a fresh id, from the same list as before.
    let clean = clearSkipped(current)
    var again = clean
    again.id = context.nextId()
    var next = s
    next.current = again
    if let rank = s.playOrder.firstIndex(of: current.id) {
      next.playOrder[rank] = again.id
    }
    next.positionMs = 0
    next.anchorAt = now
    next.stalled = isPreparing(again)
    next.queue.history.append(clean)
    if next.history.count > historyLimit { next.queue.history.removeFirst(next.history.count - historyLimit) }
    return next
  }

  // What the user queued by hand comes first. Failed entries at the front of a list are dropped on the way past.
  if let manualAt = s.manual.firstIndex(where: \.isPlayable) {
    var next = startEntry(s, s.manual[manualAt], now, playing: playing, fromManual: true)
    next.manual = Array(s.manual[(manualAt + 1)...])
    return next
  }
  let manual: [QueueEntry] = []

  // Ids stay in playOrder as the entries go behind the current one: shuffle-off needs to know where the current entry is.
  if let queued = s.upcoming.firstIndex(where: \.isPlayable) {
    var next = startEntry(s, s.upcoming[queued], now, playing: playing, fromManual: false)
    next.manual = manual
    next.upcoming = Array(s.upcoming[(queued + 1)...])
    return next
  }
  let queue: [QueueEntry] = []

  if s.repeat == .all {
    // The context comes round again; what was queued by hand is not part of it.
    let played = s.current.map { $0.isPlayable && !s.fromManual } == true ? s.playedInCycle + [s.current!] : s.playedInCycle
    let again = played.filter(\.isPlayable)
    let cycle = again.map { entry -> QueueEntry in
      var copy = clearSkipped(entry)
      copy.id = context.nextId()
      return copy
    }
    if let first = cycle.first {
      let rank = ranks(s.playOrder)
      let order = again.enumerated().map { index, entry in (id: cycle[index].id, rank: rank[entry.id] ?? rank.count) }
      var next = startEntry(s, first, now, playing: playing, fromManual: false)
      next.manual = manual
      next.upcoming = Array(cycle.dropFirst())
      next.playOrder = s.shuffle ? stableSorted(order, by: { $0.rank < $1.rank }).map(\.id) : []
      next.playedInCycle = []
      return next
    }
  }

  if s.autoplay, let suggested = s.autoplayQueue.firstIndex(where: \.isPlayable) {
    var next = startEntry(s, s.autoplayQueue[suggested], now, playing: playing, fromManual: false)
    next.manual = manual
    next.upcoming = queue
    next.playOrder = []
    next.autoplayQueue = Array(s.autoplayQueue[(suggested + 1)...])
    return next
  }

  guard let current = s.current else { return s }
  var next = s
  next.manual = manual
  next.upcoming = queue
  // Stopping in place keeps the context. Shuffle off still needs the last song's rank.
  next.playing = false
  if isPreparing(current) { return next }
  next.positionMs = reason == .failed ? 0 : (current.durationMs > 0 ? Double(current.durationMs) : positionAt(s, now))
  next.anchorAt = now
  next.stalled = false
  return next
}

/// Steps back through what lies behind the current entry in this cycle.
private func previous(_ s: Session, _ now: Double, _ restart: Bool, changed: inout Bool) -> Session {
  let index = s.playedInCycle.lastIndex(where: \.isPlayable)
  if index == nil && (s.current == nil || !restart) { return s }
  if let current = s.current, restart, index == nil || positionAt(s, now) >= previousRestartMs {
    if current.state == .preparing { return s }
    changed = true
    var next = s
    next.positionMs = 0
    next.anchorAt = now
    return next
  }
  guard let index else { return s }
  let entry = clearSkipped(s.playedInCycle[index])
  let back = s.current.flatMap { $0.isPlayable ? clearSkipped($0) : nil }
  // The current entry goes back to the list it came from.
  let toManual = s.fromManual ? back : nil
  let toQueue = s.fromManual ? nil : back
  var next = s
  next.current = entry
  next.fromManual = false
  next.positionMs = 0
  next.anchorAt = now
  next.stalled = isPreparing(entry)
  if let toManual { next.manual = [toManual] + s.manual }
  if let toQueue { next.upcoming = [toQueue] + s.upcoming }
  if s.shuffle, let toQueue, !s.playOrder.contains(toQueue.id) { next.playOrder = [toQueue.id] + s.playOrder }
  next.playedInCycle = Array(s.playedInCycle[..<index])
  // Entry ids are unique outside playedInCycle: one heard before is current again.
  next.history = s.history.filter { $0.id != entry.id }
  return next
}

/// Plays an entry of `manual`, `queue`, `autoplayQueue` or `playedInCycle` now.
private func jump(_ s: Session, _ entryId: String, _ now: Double) -> Session {
  if let inManual = s.manual.firstIndex(where: { $0.id == entryId }) {
    let entry = s.manual[inManual]
    guard entry.isPlayable else { return s }
    var next = startEntry(s, entry, now, playing: true, fromManual: true)
    next.manual = s.manual.enumerated().filter { $0.offset != inManual }.map(\.element)
    return next
  }
  if let inPrevious = s.playedInCycle.firstIndex(where: { $0.id == entryId }) {
    let raw = s.playedInCycle[inPrevious]
    guard raw.isPlayable else { return s }
    let entry = clearSkipped(raw)
    let back = s.current.flatMap { $0.isPlayable ? clearSkipped($0) : nil }
    let toManual = s.fromManual ? back : nil
    let toQueue = s.playedInCycle[(inPrevious + 1)...].filter(\.isPlayable).map(clearSkipped) + (s.fromManual || back == nil ? [] : [back!])
    let returned = Set([entry.id] + toQueue.map(\.id))
    let existingOrder = s.shuffle ? Set(s.playOrder) : nil
    let missingFromOrder = existingOrder.map { order in toQueue.map(\.id).filter { !order.contains($0) } } ?? []
    var next = s
    next.current = entry
    next.fromManual = false
    next.playing = true
    next.positionMs = 0
    next.anchorAt = now
    next.stalled = isPreparing(entry)
    if let toManual { next.manual = [toManual] + s.manual }
    if !toQueue.isEmpty { next.upcoming = toQueue + s.upcoming }
    if !missingFromOrder.isEmpty { next.playOrder = missingFromOrder + s.playOrder }
    next.playedInCycle = Array(s.playedInCycle[..<inPrevious])
    next.history = s.history.filter { !returned.contains($0.id) }
    return next
  }
  let inQueue = s.upcoming.firstIndex { $0.id == entryId }
  let inAutoplay = inQueue == nil ? s.autoplayQueue.firstIndex { $0.id == entryId } : nil
  let entry = inQueue.map { s.upcoming[$0] } ?? inAutoplay.map { s.autoplayQueue[$0] }
  guard let entry, entry.isPlayable else { return s }
  let skipped = inQueue.map { Array(s.upcoming[..<$0]) } ?? s.upcoming
  let passed = skipped.filter(\.isPlayable).map(markSkipped)
  var next = startEntry(s, entry, now, playing: true, fromManual: false)
  next.upcoming = inQueue.map { Array(s.upcoming[($0 + 1)...]) } ?? []
  if !passed.isEmpty { next.playedInCycle = Array((next.playedInCycle + passed).suffix(cycleLimit)) }
  if let inAutoplay { next.autoplayQueue = Array(s.autoplayQueue[(inAutoplay + 1)...]) }
  return next
}

/// Shuffles what is still to come of the context: `queue`, and entries behind the current one skipped rather than heard.
private func shuffleOn(_ s: Session, _ seed: Int) -> Session {
  let unheard = s.playedInCycle.filter { $0.isPlayable && $0.skipped == true }
  let pulled = Set(unheard.map(\.id))
  let current: [QueueEntry] = s.current.map { s.fromManual ? [] : [$0] } ?? []
  let order = (s.playedInCycle + current + s.upcoming).map(\.id)
  var seen = Set<String>()
  var next = s
  next.shuffle = true
  next.playOrder = order.filter { seen.insert($0).inserted }
  next.upcoming = shuffleEntries(unheard.map(clearSkipped) + s.upcoming, seed: seed)
  if !pulled.isEmpty { next.playedInCycle = s.playedInCycle.filter { !pulled.contains($0.id) } }
  return next
}

/// Puts the context back in order around the current entry.
private func shuffleOff(_ s: Session, _ context: ReduceContext) -> Session {
  let rank = ranks(s.playOrder)
  let at = s.current.flatMap { s.fromManual ? nil : rank[$0.id] }
  func sorted(_ entries: [QueueEntry]) -> [QueueEntry] {
    stableSorted(entries) { (rank[$0.id] ?? rank.count) < (rank[$1.id] ?? rank.count) }
  }
  var next = s
  next.shuffle = false
  next.playOrder = []
  guard let at else {
    next.upcoming = sorted(s.upcoming)
    return next
  }
  func ranked(_ entry: QueueEntry) -> Bool { rank[entry.id] != nil && entry.isPlayable }
  let behindRanked = s.playedInCycle.filter(ranked)
  let fromBehind = Set(behindRanked.map(\.id))
  let collection = sorted(behindRanked + s.upcoming)
  func isBefore(_ entry: QueueEntry) -> Bool { (rank[entry.id] ?? rank.count) < at }
  // An entry coming back from behind may be in history, so it is queued under a fresh id.
  next.upcoming = collection.filter { !isBefore($0) }.map { entry in
    var clean = clearSkipped(entry)
    guard fromBehind.contains(entry.id) else { return clean }
    clean.id = context.nextId()
    return clean
  }
  let movedBefore = collection.filter(isBefore).map { entry in
    fromBehind.contains(entry.id) ? entry : markSkipped(entry)
  }
  next.playedInCycle = Array((s.playedInCycle.filter { !ranked($0) } + movedBefore).suffix(cycleLimit))
  return next
}

private func ranks(_ order: [String]) -> [String: Int] {
  var result: [String: Int] = [:]
  result.reserveCapacity(order.count)
  // As a JavaScript Map built from pairs: a repeated id keeps its last index.
  for (index, id) in order.enumerated() { result[id] = index }
  return result
}

/// `Array.prototype.sort` is stable; Swift's `sorted` is too, but this says so where it matters.
private func stableSorted<T>(_ items: [T], by less: (T, T) -> Bool) -> [T] {
  items.enumerated().sorted { a, b in
    if less(a.element, b.element) { return true }
    if less(b.element, a.element) { return false }
    return a.offset < b.offset
  }.map(\.element)
}

/// `playOrder` without the ids of entries no longer behind, current or queued.
private func prunePlayOrder(_ s: Session) -> Session {
  var live = Set((s.playedInCycle + s.upcoming).map(\.id))
  if let current = s.current { live.insert(current.id) }
  var next = s
  next.playOrder = s.playOrder.filter { live.contains($0) }
  return next
}

/// Follows catalog changes of tracks and albums into every entry.
private func updateTracks(_ s: Session, _ trackUpdates: [ServerSessionCommand.TrackUpdate], _ albumUpdates: [ServerSessionCommand.AlbumUpdate]) -> Session {
  var tracks: [String: ServerSessionCommand.TrackUpdate] = [:]
  for update in trackUpdates { tracks[update.trackId] = update }
  var albums: [String: String] = [:]
  for update in albumUpdates { albums[update.albumId] = update.id }
  func update(_ entry: QueueEntry) -> QueueEntry {
    let track = tracks[entry.trackId]
    let trackId = track?.id ?? entry.trackId
    let durationMs = track?.durationMs ?? entry.durationMs
    let albumId = entry.albumId.map { albums[$0] ?? $0 }
    if trackId == entry.trackId && durationMs == entry.durationMs && albumId == entry.albumId { return entry }
    var copy = entry
    copy.trackId = trackId
    copy.durationMs = durationMs
    copy.albumId = albumId
    return copy
  }
  var next = s
  next.current = s.current.map(update)
  mapAllLists(&next, update)
  if next.current == s.current { return next }
  // A shorter length than the position the session holds is the end.
  if let current = next.current { next.positionMs = capPosition(current, s.positionMs) }
  return next
}

private func mapAllLists(_ s: inout Session, _ update: (QueueEntry) -> QueueEntry) {
  s.manual = s.manual.map(update)
  s.upcoming = s.upcoming.map(update)
  s.history = s.history.map(update)
  s.autoplayQueue = s.autoplayQueue.map(update)
  s.playedInCycle = s.playedInCycle.map(update)
}

private func setEntryState(_ s: Session, _ trackId: String, _ state: QueueEntryState, _ context: ReduceContext) -> Session {
  func update(_ entry: QueueEntry) -> QueueEntry {
    guard entry.trackId == trackId, entry.state != state else { return entry }
    var copy = entry
    copy.state = state
    return copy
  }
  // A current entry that is ready has its file and may be playing it: a late failure is for its future plays.
  let current = s.current.map { state == .failed && $0.state == .ready ? $0 : update($0) }
  var next = s
  next.current = current
  mapAllLists(&next, update)
  if current == s.current && !queueChanged(s, next) { return s }
  guard let current, current != s.current else { return next }
  if state == .failed { return advance(next, context, .failed) }
  if state == .preparing || s.current?.state == .preparing {
    next.positionMs = 0
    next.anchorAt = context.now
    next.stalled = state == .preparing
  }
  return next
}

private func setBlockedTracks(_ s: Session, _ trackIds: [String], _ blocked: Bool, _ context: ReduceContext) -> Session {
  if trackIds.isEmpty { return s }
  let ids = Set(trackIds)
  func update(_ entry: QueueEntry) -> QueueEntry {
    guard ids.contains(entry.trackId), (entry.blocked == true) != blocked else { return entry }
    var copy = entry
    copy.blocked = blocked ? true : nil
    return copy
  }
  let current = s.current.map(update)
  var next = s
  next.current = current
  mapAllLists(&next, update)
  if current == s.current && !queueChanged(s, next) { return s }
  if blocked, let current, current != s.current { return advance(next, context, .failed) }
  return next
}

/// Makes `entry` current. The entry it replaces goes to `history`, and behind it in `playedInCycle` unless queued by hand.
private func startEntry(_ s: Session, _ entry: QueueEntry, _ now: Double, playing: Bool, fromManual: Bool) -> Session {
  let cleanEntry = clearSkipped(entry)
  let finished = s.current.flatMap { $0.isPlayable ? clearSkipped($0) : nil }
  var next = s
  next.current = cleanEntry
  next.fromManual = fromManual
  next.playing = playing
  next.positionMs = 0
  next.anchorAt = now
  next.stalled = isPreparing(cleanEntry)
  if let finished {
    next.history = Array((s.history + [finished]).suffix(historyLimit))
    if !s.fromManual { next.playedInCycle = Array((s.playedInCycle + [finished]).suffix(cycleLimit)) }
  }
  return next
}

private func markSkipped(_ entry: QueueEntry) -> QueueEntry {
  if entry.skipped == true { return entry }
  var copy = entry
  copy.skipped = true
  return copy
}

private func clearSkipped(_ entry: QueueEntry) -> QueueEntry {
  if entry.skipped == nil { return entry }
  var copy = entry
  copy.skipped = nil
  return copy
}

private func reanchor(_ s: Session, _ now: Double) -> Session {
  var next = s
  next.positionMs = positionAt(s, now)
  next.anchorAt = now
  return next
}

private func capPosition(_ entry: QueueEntry, _ positionMs: Double) -> Double {
  entry.durationMs > 0 ? min(Double(entry.durationMs), positionMs) : positionMs
}

private func toEntry(_ seed: QueueSeed, _ id: String) -> QueueEntry {
  QueueEntry(id: id, trackId: seed.trackId, albumId: seed.albumId, durationMs: seed.durationMs, state: seed.state ?? .ready, addedBy: seed.addedBy, blocked: seed.blocked == true ? true : nil)
}

private func isPreparing(_ entry: QueueEntry?) -> Bool {
  entry?.state == .preparing
}

private func moveInQueue(_ s: Session, _ entryId: String, _ toIndex: Int, _ target: QueueMoveList?) -> Session {
  guard let from = QueueMoveList.allCases.first(where: { s[$0].contains { $0.id == entryId } }),
        let fromIndex = s[from].firstIndex(where: { $0.id == entryId }) else { return s }
  let to = target ?? from
  var next = s
  if to == from {
    let moved = moveEntry(s[from], entryId, toIndex)
    if moved == s[from] { return s }
    next[from] = moved
    if s.shuffle && from == .queue { next.playOrder = reordered(s.playOrder, moved) }
    return next
  }
  // Moving out of autoplayQueue grows manual + queue; moving into autoplayQueue stays within its cap.
  if from == .autoplayQueue && queuedCount(s.queue) >= queueLimit { return s }
  if to == .autoplayQueue && s.autoplayQueue.count >= queueLimit { return s }
  let entry = next[from].remove(at: fromIndex)
  next[to].insert(entry, at: min(toIndex, s[to].count))
  if s.shuffle {
    if from == .queue {
      next.playOrder = s.playOrder.filter { $0 != entry.id }
    } else if to == .queue {
      next.playOrder = reordered(s.playOrder, next.upcoming)
    }
  }
  return next
}

/// The queue's new order is the one shuffle-off restores, all of it after the current entry.
private func reordered(_ playOrder: [String], _ queue: [QueueEntry]) -> [String] {
  let queued = Set(queue.map(\.id))
  return playOrder.filter { !queued.contains($0) } + queue.map(\.id)
}

private func moveEntry(_ entries: [QueueEntry], _ id: String, _ toIndex: Int) -> [QueueEntry] {
  guard let from = entries.firstIndex(where: { $0.id == id }) else { return entries }
  let destination = min(toIndex, entries.count - 1)
  if from == destination { return entries }
  var result = entries
  let entry = result.remove(at: from)
  result.insert(entry, at: destination)
  return result
}

/// Seeded Fisher-Yates with the LCG the TypeScript uses. Never returns the input order for two or more entries.
func shuffleEntries<T>(_ entries: [T], seed: Int) -> [T] {
  var order = Array(entries.indices)
  var state = UInt32(truncatingIfNeeded: seed)
  var end = order.count - 1
  while end > 0 {
    state = state &* 1_664_525 &+ 1_013_904_223
    let index = Int((Double(state) / 4_294_967_296 * Double(end + 1)).rounded(.down))
    order.swapAt(end, index)
    end -= 1
  }
  if order.count > 1 && order == Array(entries.indices) {
    order = Array(order.dropFirst()) + [order[0]]
  }
  return order.map { entries[$0] }
}
