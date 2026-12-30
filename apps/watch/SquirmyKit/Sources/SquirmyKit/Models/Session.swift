import Foundation

/// Mirrors `packages/contracts/src/session.ts`. Its comments are the protocol's reference.

public enum RepeatMode: String, TolerantEnum {
  case off, all, one
  public static let fallback = RepeatMode.off
}

public enum QueueEntryState: String, TolerantEnum {
  case ready, preparing, failed
  public static let fallback = QueueEntryState.failed
}

/// Why a track could not be fetched (`playback.failed`).
public enum EntryFailure: String, TolerantEnum {
  case unavailable, outage, error
  public static let fallback = EntryFailure.error
}

public struct QueueEntry: Codable, Sendable, Hashable, Identifiable {
  public var id: String
  public var trackId: String
  public var albumId: String?
  public var durationMs: Int
  public var state: QueueEntryState
  public var addedBy: String?
  public var blocked: Bool?
  /// One of the server's suggestions (`setAutoplayQueue` or `appendAutoplayQueue`): it keeps the mark as it plays, so a player says it plays from Autoplay.
  public var autoplay: Bool?
  /// A context entry placed in `playedInCycle` without being heard (before `startIndex` or `continueFrom`, jumped past in `queue`, or moved behind by `shuffleOff`).
  public var skipped: Bool?

  public init(id: String, trackId: String, albumId: String? = nil, durationMs: Int, state: QueueEntryState = .ready, addedBy: String? = nil, blocked: Bool? = nil, autoplay: Bool? = nil, skipped: Bool? = nil) {
    self.id = id
    self.trackId = trackId
    self.albumId = albumId
    self.durationMs = durationMs
    self.state = state
    self.addedBy = addedBy
    self.blocked = blocked
    self.autoplay = autoplay
    self.skipped = skipped
  }

  // `albumId` is sent as null rather than left out, as the server sends it.
  public func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: CodingKeys.self)
    try c.encode(id, forKey: .id)
    try c.encode(trackId, forKey: .trackId)
    try c.encode(albumId, forKey: .albumId)
    try c.encode(durationMs, forKey: .durationMs)
    try c.encode(state, forKey: .state)
    try c.encodeIfPresent(addedBy, forKey: .addedBy)
    try c.encodeIfPresent(blocked, forKey: .blocked)
    if autoplay == true { try c.encode(true, forKey: .autoplay) }
    if skipped == true { try c.encode(true, forKey: .skipped) }
  }

  /// Neither failed nor blocked: playback may start it.
  public var isPlayable: Bool { state != .failed && blocked != true }
}

/// What a client sends when it adds tracks.
public struct QueueSeed: Codable, Sendable, Hashable {
  public var trackId: String
  public var albumId: String?
  public var durationMs: Int
  /// Absent means `ready`; `preparing` for `on_demand` tracks.
  public var state: QueueEntryState?
  public var addedBy: String?
  public var blocked: Bool?

  public init(trackId: String, albumId: String? = nil, durationMs: Int, state: QueueEntryState? = nil, addedBy: String? = nil, blocked: Bool? = nil) {
    self.trackId = trackId
    self.albumId = albumId
    self.durationMs = durationMs
    self.state = state
    self.addedBy = addedBy
    self.blocked = blocked
  }

  /// The seed a track is queued with: tracks the server fetches when played start out preparing.
  public init(track: TrackSummary) {
    self.init(trackId: track.id, albumId: track.album?.id, durationMs: track.durationMs, state: track.availability == .onDemand || track.availability == .remote ? .preparing : .ready)
  }
}

public enum PlaybackContextType: String, TolerantEnum {
  case album, playlist, artist, liked, search, mix, history, other
  public static let fallback = PlaybackContextType.other
}

/// Where playback was started from. Pages send their own for Play, Shuffle and their rows.
public struct PlaybackContext: Codable, Sendable, Hashable {
  /// Maximum `title` length accepted by the server contract, in UTF-16 code units.
  public static let maxTitleUTF16Count = 512

  public var type: PlaybackContextType
  public var id: String?
  public var title: String?

  public init(type: PlaybackContextType, id: String? = nil, title: String? = nil) {
    self.type = type
    self.id = id
    self.title = title.map { Self.truncateTitle($0) }
  }

  public func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: CodingKeys.self)
    try c.encode(type, forKey: .type)
    try c.encode(id, forKey: .id)
    try c.encode(title.map { Self.truncateTitle($0) }, forKey: .title)
  }

  static func truncateTitle(_ value: String, maxUTF16: Int = maxTitleUTF16Count) -> String {
    guard value.utf16.count > maxUTF16 else { return value }
    var end = value.startIndex
    var units = 0
    while end < value.endIndex {
      let next = value.index(after: end)
      let step = value[end..<next].utf16.count
      if units + step > maxUTF16 { break }
      units += step
      end = next
    }
    if end == value.startIndex {
      var scalarEnd = value.unicodeScalars.startIndex
      var scalarUnits = 0
      while scalarEnd < value.unicodeScalars.endIndex {
        let step = value.unicodeScalars[scalarEnd].utf16.count
        if scalarUnits + step > maxUTF16 { break }
        scalarUnits += step
        scalarEnd = value.unicodeScalars.index(after: scalarEnd)
      }
      return String(value.unicodeScalars[..<scalarEnd])
    }
    return String(value[..<end])
  }

  public static func album(_ album: AlbumSummary) -> PlaybackContext { .init(type: .album, id: album.id, title: album.title) }
  public static func playlist(_ playlist: PlaylistSummary) -> PlaybackContext { .init(type: .playlist, id: playlist.id, title: playlist.name) }
  public static func artist(_ artist: ArtistSummary) -> PlaybackContext { .init(type: .artist, id: artist.id, title: artist.name) }
  public static func mix(_ mix: MixSummary) -> PlaybackContext { .init(type: .mix, id: mix.id, title: mix.name) }
  public static let liked = PlaybackContext(type: .liked, id: nil, title: "Liked Songs")
  public static func search(_ query: String) -> PlaybackContext {
    let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
    return .init(type: .search, id: nil, title: trimmed.isEmpty ? nil : trimmed)
  }

  /**
   * Whether the list a song's row is in is another one than the session plays from, compared by
   * type and id (client-core's `isOtherContext`): the row of the song playing there starts that
   * list, and "Continue from here" moves the session onto it, rather than the row pausing what
   * plays. A list without a context is never another one.
   */
  public static func isOther(_ list: PlaybackContext?, than session: PlaybackContext?) -> Bool {
    guard let list else { return false }
    guard let session else { return true }
    return list.type != session.type || list.id != session.id
  }
}

public enum SleepTimer: Codable, Sendable, Hashable {
  /// Pauses at `endsAt` (server epoch milliseconds).
  case time(endsAt: Double, durationMs: Int)
  case track
  case queue

  enum CodingKeys: String, CodingKey { case kind, endsAt, durationMs }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    switch try c.decode(String.self, forKey: .kind) {
    case "time": self = .time(endsAt: try c.decode(Double.self, forKey: .endsAt), durationMs: try c.decode(Int.self, forKey: .durationMs))
    case "track": self = .track
    case "queue": self = .queue
    case let kind:
      throw DecodingError.dataCorruptedError(forKey: .kind, in: c, debugDescription: "Unknown sleep timer kind \(kind)")
    }
  }

  public func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: CodingKeys.self)
    switch self {
    case .time(let endsAt, let durationMs):
      try c.encode("time", forKey: .kind)
      try c.encode(endsAt, forKey: .endsAt)
      try c.encode(durationMs, forKey: .durationMs)
    case .track: try c.encode("track", forKey: .kind)
    case .queue: try c.encode("queue", forKey: .kind)
    }
  }

  public var kind: String {
    switch self {
    case .time: "time"
    case .track: "track"
    case .queue: "queue"
    }
  }
}

/// Longest `time` sleep timer `setSleepTimer` takes.
public let sleepTimerMaxMs = 24 * 60 * 60_000
/// How long before a sleep timer stops playback the playing device starts fading out.
public let sleepFadeMs: Double = 10_000

public enum SleepTimerRequest: Codable, Sendable, Hashable {
  case time(durationMs: Int)
  case track
  case queue

  enum CodingKeys: String, CodingKey { case kind, durationMs }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    switch try c.decode(String.self, forKey: .kind) {
    case "time": self = .time(durationMs: try c.decode(Int.self, forKey: .durationMs))
    case "track": self = .track
    case "queue": self = .queue
    case let kind:
      throw DecodingError.dataCorruptedError(forKey: .kind, in: c, debugDescription: "Unknown sleep timer request kind \(kind)")
    }
  }

  public func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: CodingKeys.self)
    switch self {
    case .time(let durationMs):
      try c.encode("time", forKey: .kind)
      try c.encode(durationMs, forKey: .durationMs)
    case .track: try c.encode("track", forKey: .kind)
    case .queue: try c.encode("queue", forKey: .kind)
    }
  }
}

/// The small, frequently changing half of the session.
public struct SessionState: Codable, Sendable, Hashable {
  public var current: QueueEntry?
  /// Desired state. The active device makes it so.
  public var playing: Bool
  public var positionMs: Double
  /// Server epoch milliseconds at which `positionMs` was true.
  public var anchorAt: Double
  /// Track milliseconds per wall-clock millisecond.
  public var rate: Double
  /// The active device is buffering, or the current entry is preparing. Time does not advance.
  public var stalled: Bool
  public var activeDeviceId: String?
  public var shuffle: Bool
  public var `repeat`: RepeatMode
  public var autoplay: Bool
  public var context: PlaybackContext?
  public var fromManual: Bool
  /// Per-device volume, 0...1, keyed by device id.
  public var volumes: [String: Double]
  public var sleepTimer: SleepTimer?

  public init(
    current: QueueEntry? = nil, playing: Bool = false, positionMs: Double = 0, anchorAt: Double = 0, rate: Double = 1, stalled: Bool = false,
    activeDeviceId: String? = nil, shuffle: Bool = false, repeat: RepeatMode = .off, autoplay: Bool = true, context: PlaybackContext? = nil,
    fromManual: Bool = false, volumes: [String: Double] = [:], sleepTimer: SleepTimer? = nil
  ) {
    self.current = current
    self.playing = playing
    self.positionMs = positionMs
    self.anchorAt = anchorAt
    self.rate = rate
    self.stalled = stalled
    self.activeDeviceId = activeDeviceId
    self.shuffle = shuffle
    self.repeat = `repeat`
    self.autoplay = autoplay
    self.context = context
    self.fromManual = fromManual
    self.volumes = volumes
    self.sleepTimer = sleepTimer
  }

  enum CodingKeys: String, CodingKey {
    case current, playing, positionMs, anchorAt, rate, stalled, activeDeviceId, shuffle, `repeat`, autoplay, context, fromManual, volumes, sleepTimer
  }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    current = try c.decodeIfPresent(QueueEntry.self, forKey: .current)
    playing = try c.decode(Bool.self, forKey: .playing)
    positionMs = try c.decodeIfPresent(Double.self, forKey: .positionMs) ?? 0
    anchorAt = try c.decodeIfPresent(Double.self, forKey: .anchorAt) ?? 0
    // Sessions stored before it was kept read as 1x.
    rate = try c.decodeIfPresent(Double.self, forKey: .rate) ?? 1
    stalled = try c.decodeIfPresent(Bool.self, forKey: .stalled) ?? false
    activeDeviceId = try c.decodeIfPresent(String.self, forKey: .activeDeviceId)
    shuffle = try c.decodeIfPresent(Bool.self, forKey: .shuffle) ?? false
    `repeat` = try c.decodeIfPresent(RepeatMode.self, forKey: .repeat) ?? .off
    autoplay = try c.decodeIfPresent(Bool.self, forKey: .autoplay) ?? true
    context = try? c.decodeIfPresent(PlaybackContext.self, forKey: .context)
    fromManual = try c.decodeIfPresent(Bool.self, forKey: .fromManual) ?? false
    volumes = try c.decodeIfPresent([String: Double].self, forKey: .volumes) ?? [:]
    sleepTimer = try? c.decodeIfPresent(SleepTimer.self, forKey: .sleepTimer)
  }

  public func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: CodingKeys.self)
    try c.encode(current, forKey: .current)
    try c.encode(playing, forKey: .playing)
    try c.encode(positionMs, forKey: .positionMs)
    try c.encode(anchorAt, forKey: .anchorAt)
    try c.encode(rate, forKey: .rate)
    try c.encode(stalled, forKey: .stalled)
    try c.encode(activeDeviceId, forKey: .activeDeviceId)
    try c.encode(shuffle, forKey: .shuffle)
    try c.encode(`repeat`, forKey: .repeat)
    try c.encode(autoplay, forKey: .autoplay)
    try c.encode(context, forKey: .context)
    try c.encode(fromManual, forKey: .fromManual)
    try c.encode(volumes, forKey: .volumes)
    try c.encodeIfPresent(sleepTimer, forKey: .sleepTimer)
  }
}

/// The large, rarely changing half.
public struct SessionQueue: Codable, Sendable, Hashable {
  public var manual: [QueueEntry]
  public var queue: [QueueEntry]
  public var history: [QueueEntry]
  public var autoplayQueue: [QueueEntry]
  public var playOrder: [String]
  public var playedInCycle: [QueueEntry]

  public init(manual: [QueueEntry] = [], queue: [QueueEntry] = [], history: [QueueEntry] = [], autoplayQueue: [QueueEntry] = [], playOrder: [String] = [], playedInCycle: [QueueEntry] = []) {
    self.manual = manual
    self.queue = queue
    self.history = history
    self.autoplayQueue = autoplayQueue
    self.playOrder = playOrder
    self.playedInCycle = playedInCycle
  }

  enum CodingKeys: String, CodingKey { case manual, queue, history, autoplayQueue, playOrder, playedInCycle }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    manual = try c.decodeIfPresent([QueueEntry].self, forKey: .manual) ?? []
    queue = try c.decodeIfPresent([QueueEntry].self, forKey: .queue) ?? []
    history = try c.decodeIfPresent([QueueEntry].self, forKey: .history) ?? []
    autoplayQueue = try c.decodeIfPresent([QueueEntry].self, forKey: .autoplayQueue) ?? []
    playOrder = try c.decodeIfPresent([String].self, forKey: .playOrder) ?? []
    playedInCycle = try c.decodeIfPresent([QueueEntry].self, forKey: .playedInCycle) ?? []
  }

  public var lengths: QueueLengths {
    QueueLengths(manual: manual.count, queue: queue.count, history: history.count, autoplayQueue: autoplayQueue.count, playOrder: playOrder.count, playedInCycle: playedInCycle.count)
  }
}

public enum SessionScope: Codable, Sendable, Hashable {
  case shared
  case device(String)

  enum CodingKeys: String, CodingKey { case type, deviceId }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    if try c.decode(String.self, forKey: .type) == "device" {
      self = .device(try c.decode(String.self, forKey: .deviceId))
    } else {
      self = .shared
    }
  }

  public func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: CodingKeys.self)
    switch self {
    case .shared: try c.encode("shared", forKey: .type)
    case .device(let id):
      try c.encode("device", forKey: .type)
      try c.encode(id, forKey: .deviceId)
    }
  }
}

public struct SessionSnapshot: Codable, Sendable, Hashable {
  public var version: Int
  public var queueVersion: Int
  public var state: SessionState
  public var queue: SessionQueue
  public var scope: SessionScope

  public init(version: Int, queueVersion: Int, state: SessionState, queue: SessionQueue, scope: SessionScope = .shared) {
    self.version = version
    self.queueVersion = queueVersion
    self.state = state
    self.queue = queue
    self.scope = scope
  }

  enum CodingKeys: String, CodingKey { case version, queueVersion, state, queue, scope }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    version = try c.decode(Int.self, forKey: .version)
    queueVersion = try c.decodeIfPresent(Int.self, forKey: .queueVersion) ?? 0
    state = try c.decode(SessionState.self, forKey: .state)
    queue = try c.decode(SessionQueue.self, forKey: .queue)
    scope = (try? c.decodeIfPresent(SessionScope.self, forKey: .scope)) ?? .shared
  }
}

/// The lists of `SessionQueue` a queue operation names.
public enum QueueListName: String, Codable, Sendable, CaseIterable {
  case manual, queue, history, autoplayQueue, playOrder, playedInCycle
}

/// An item a queue operation inserts: an entry, a ref to one the client holds, or an id for `playOrder`.
public enum QueueOpItem: Codable, Sendable, Hashable {
  case entry(QueueEntry)
  case ref(String, skipped: Bool? = nil)
  case id(String)

  enum RefKeys: String, CodingKey { case ref, skipped }

  public init(from decoder: Decoder) throws {
    if let single = try? decoder.singleValueContainer(), let id = try? single.decode(String.self) {
      self = .id(id)
      return
    }
    let c = try decoder.container(keyedBy: RefKeys.self)
    if let ref = try c.decodeIfPresent(String.self, forKey: .ref) {
      self = .ref(ref, skipped: try c.decodeIfPresent(Bool.self, forKey: .skipped))
    } else {
      self = .entry(try QueueEntry(from: decoder))
    }
  }

  public func encode(to encoder: Encoder) throws {
    switch self {
    case .entry(let entry): try entry.encode(to: encoder)
    case .ref(let ref, let skipped):
      var c = encoder.container(keyedBy: RefKeys.self)
      try c.encode(ref, forKey: .ref)
      try c.encodeIfPresent(skipped, forKey: .skipped)
    case .id(let id):
      var c = encoder.singleValueContainer()
      try c.encode(id)
    }
  }
}

public enum QueueOp: Codable, Sendable, Hashable {
  case splice(list: QueueListName, at: Int, remove: Int, insert: [QueueOpItem])
  case removeIds(list: QueueListName, ids: [String])
  case permute(list: QueueListName, at: Int, from: [Int])
  case patch(list: QueueListName, at: Int, entry: QueueOpItem)

  enum CodingKeys: String, CodingKey { case op, list, at, remove, insert, ids, from, entry }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    let list = try c.decode(QueueListName.self, forKey: .list)
    switch try c.decode(String.self, forKey: .op) {
    case "splice":
      self = .splice(list: list, at: try c.decode(Int.self, forKey: .at), remove: try c.decode(Int.self, forKey: .remove), insert: try c.decode([QueueOpItem].self, forKey: .insert))
    case "removeIds":
      self = .removeIds(list: list, ids: try c.decode([String].self, forKey: .ids))
    case "permute":
      self = .permute(list: list, at: try c.decode(Int.self, forKey: .at), from: try c.decode([Int].self, forKey: .from))
    case "patch":
      self = .patch(list: list, at: try c.decode(Int.self, forKey: .at), entry: try c.decode(QueueOpItem.self, forKey: .entry))
    case let op:
      throw DecodingError.dataCorruptedError(forKey: .op, in: c, debugDescription: "Unknown queue operation \(op)")
    }
  }

  public func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: CodingKeys.self)
    switch self {
    case .splice(let list, let at, let remove, let insert):
      try c.encode("splice", forKey: .op); try c.encode(list, forKey: .list); try c.encode(at, forKey: .at); try c.encode(remove, forKey: .remove); try c.encode(insert, forKey: .insert)
    case .removeIds(let list, let ids):
      try c.encode("removeIds", forKey: .op); try c.encode(list, forKey: .list); try c.encode(ids, forKey: .ids)
    case .permute(let list, let at, let from):
      try c.encode("permute", forKey: .op); try c.encode(list, forKey: .list); try c.encode(at, forKey: .at); try c.encode(from, forKey: .from)
    case .patch(let list, let at, let entry):
      try c.encode("patch", forKey: .op); try c.encode(list, forKey: .list); try c.encode(at, forKey: .at); try c.encode(entry, forKey: .entry)
    }
  }
}

public struct QueueLengths: Codable, Sendable, Hashable {
  public var manual: Int
  public var queue: Int
  public var history: Int
  public var autoplayQueue: Int
  public var playOrder: Int
  public var playedInCycle: Int
}

/// `session:queueOps`.
public struct SessionQueueOps: Codable, Sendable {
  public var version: Int
  public var queueVersion: Int
  public var baseQueueVersion: Int
  public var scope: SessionScope
  public var lengths: QueueLengths
  public var ops: [QueueOp]
}

/// Most tracks one `playTracks`, `continueFrom` or `enqueue` carries.
public let commandTrackLimit = 5000
/// Most entries `manual` and `queue` hold together.
public let queueLimit = 10_000

public enum EnqueuePlacement: String, Codable, Sendable {
  case next, last
}

/// The lists `moveInQueue` can move an entry within or between.
public enum QueueMoveList: String, Codable, CaseIterable, Sendable {
  case manual, queue, autoplayQueue
}

public enum StartedFrom: String, Codable, Sendable {
  case song, collection
}

/**
 * Commands any of the user's clients may send. The semantics are the reducer's
 * (`reduceSession`); see `SessionCommand` in the contract.
 */
public enum SessionCommand: Codable, Sendable, Hashable {
  case play(playHere: Bool = false)
  case pause
  case next
  case previous(restart: Bool? = nil)
  case seek(positionMs: Double)
  case setRate(Double)
  case setShuffle(Bool, seed: Int)
  case setRepeat(RepeatMode)
  case setAutoplay(Bool)
  case playTracks(tracks: [QueueSeed], startIndex: Int? = nil, shuffle: Bool? = nil, seed: Int, context: PlaybackContext? = nil, startedFrom: StartedFrom? = nil, playHere: Bool = false)
  case continueFrom(tracks: [QueueSeed], index: Int, seed: Int, context: PlaybackContext)
  case enqueue(tracks: [QueueSeed], placement: EnqueuePlacement)
  case playQueueEntry(entryId: String, playHere: Bool = false)
  case removeFromQueue(entryId: String)
  /// `toList` absent moves it within the list it is in.
  case moveInQueue(entryId: String, toIndex: Int, toList: QueueMoveList? = nil)
  case clearQueue
  case clearHistory
  case undo(commandId: String)
  case transfer(deviceId: String, play: Bool? = nil)
  case setVolume(deviceId: String, value: Double)
  case setSleepTimer(SleepTimerRequest?)
  case trackEnded(entryId: String)

  public var type: String {
    switch self {
    case .play: "play"
    case .pause: "pause"
    case .next: "next"
    case .previous: "previous"
    case .seek: "seek"
    case .setRate: "setRate"
    case .setShuffle: "setShuffle"
    case .setRepeat: "setRepeat"
    case .setAutoplay: "setAutoplay"
    case .playTracks: "playTracks"
    case .continueFrom: "continueFrom"
    case .enqueue: "enqueue"
    case .playQueueEntry: "playQueueEntry"
    case .removeFromQueue: "removeFromQueue"
    case .moveInQueue: "moveInQueue"
    case .clearQueue: "clearQueue"
    case .clearHistory: "clearHistory"
    case .undo: "undo"
    case .transfer: "transfer"
    case .setVolume: "setVolume"
    case .setSleepTimer: "setSleepTimer"
    case .trackEnded: "trackEnded"
    }
  }

  /// `playHere` asks for the sending device to become the output.
  public var playHere: Bool {
    switch self {
    case .play(let playHere), .playQueueEntry(_, let playHere): playHere
    case .playTracks(_, _, _, _, _, _, let playHere): playHere
    default: false
    }
  }

  /// Whether the contract's schema accepts the command (the reducer ignores one it does not).
  public var isValid: Bool {
    func seedsValid(_ seeds: [QueueSeed]) -> Bool {
      !seeds.isEmpty && seeds.count <= commandTrackLimit && seeds.allSatisfy { $0.durationMs >= 0 && $0.state != .failed }
    }
    switch self {
    case .seek(let positionMs): return positionMs >= 0 && positionMs.isFinite
    case .setRate(let rate): return rate >= 0.5 && rate <= 2
    case .playTracks(let tracks, let startIndex, _, _, _, _, _): return seedsValid(tracks) && (startIndex ?? 0) >= 0
    case .continueFrom(let tracks, let index, _, _): return seedsValid(tracks) && index >= 0
    case .enqueue(let tracks, _): return seedsValid(tracks)
    case .moveInQueue(_, let toIndex, _): return toIndex >= 0
    case .undo(let commandId): return !commandId.isEmpty && commandId.count <= 64
    case .setVolume(_, let value): return value >= 0 && value <= 1
    case .setSleepTimer(.time(let durationMs)): return durationMs > 0 && durationMs <= sleepTimerMaxMs
    default: return true
    }
  }

  enum CodingKeys: String, CodingKey {
    case type, playHere, restart, positionMs, rate, value, seed, tracks, startIndex, shuffle, context, startedFrom, index, placement
    case entryId, toIndex, toList, commandId, deviceId, play, timer
  }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    let playHere = try c.decodeIfPresent(Bool.self, forKey: .playHere) ?? false
    switch try c.decode(String.self, forKey: .type) {
    case "play": self = .play(playHere: playHere)
    case "pause": self = .pause
    case "next": self = .next
    case "previous": self = .previous(restart: try c.decodeIfPresent(Bool.self, forKey: .restart))
    case "seek": self = .seek(positionMs: try c.decode(Double.self, forKey: .positionMs))
    case "setRate": self = .setRate(try c.decode(Double.self, forKey: .rate))
    case "setShuffle": self = .setShuffle(try c.decode(Bool.self, forKey: .value), seed: try c.decode(Int.self, forKey: .seed))
    case "setRepeat": self = .setRepeat(try c.decode(RepeatMode.self, forKey: .value))
    case "setAutoplay": self = .setAutoplay(try c.decode(Bool.self, forKey: .value))
    case "playTracks":
      self = .playTracks(
        tracks: try c.decode([QueueSeed].self, forKey: .tracks), startIndex: try c.decodeIfPresent(Int.self, forKey: .startIndex),
        shuffle: try c.decodeIfPresent(Bool.self, forKey: .shuffle), seed: try c.decode(Int.self, forKey: .seed),
        context: try c.decodeIfPresent(PlaybackContext.self, forKey: .context), startedFrom: try c.decodeIfPresent(StartedFrom.self, forKey: .startedFrom),
        playHere: playHere
      )
    case "continueFrom":
      self = .continueFrom(tracks: try c.decode([QueueSeed].self, forKey: .tracks), index: try c.decode(Int.self, forKey: .index), seed: try c.decode(Int.self, forKey: .seed), context: try c.decode(PlaybackContext.self, forKey: .context))
    case "enqueue": self = .enqueue(tracks: try c.decode([QueueSeed].self, forKey: .tracks), placement: try c.decode(EnqueuePlacement.self, forKey: .placement))
    case "playQueueEntry": self = .playQueueEntry(entryId: try c.decode(String.self, forKey: .entryId), playHere: playHere)
    case "removeFromQueue": self = .removeFromQueue(entryId: try c.decode(String.self, forKey: .entryId))
    case "moveInQueue": self = .moveInQueue(entryId: try c.decode(String.self, forKey: .entryId), toIndex: try c.decode(Int.self, forKey: .toIndex),
                                               toList: try c.decodeIfPresent(QueueMoveList.self, forKey: .toList))
    case "clearQueue": self = .clearQueue
    case "clearHistory": self = .clearHistory
    case "undo": self = .undo(commandId: try c.decode(String.self, forKey: .commandId))
    case "transfer": self = .transfer(deviceId: try c.decode(String.self, forKey: .deviceId), play: try c.decodeIfPresent(Bool.self, forKey: .play))
    case "setVolume": self = .setVolume(deviceId: try c.decode(String.self, forKey: .deviceId), value: try c.decode(Double.self, forKey: .value))
    case "setSleepTimer": self = .setSleepTimer(try c.decodeIfPresent(SleepTimerRequest.self, forKey: .timer))
    case "trackEnded": self = .trackEnded(entryId: try c.decode(String.self, forKey: .entryId))
    case let type: throw DecodingError.dataCorruptedError(forKey: .type, in: c, debugDescription: "Unknown command \(type)")
    }
  }

  public func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: CodingKeys.self)
    try c.encode(type, forKey: .type)
    switch self {
    case .play(let playHere):
      if playHere { try c.encode(true, forKey: .playHere) }
    case .pause, .next, .clearQueue, .clearHistory:
      break
    case .previous(let restart):
      try c.encodeIfPresent(restart, forKey: .restart)
    case .seek(let positionMs):
      try c.encode(positionMs, forKey: .positionMs)
    case .setRate(let rate):
      try c.encode(rate, forKey: .rate)
    case .setShuffle(let value, let seed):
      try c.encode(value, forKey: .value)
      try c.encode(seed, forKey: .seed)
    case .setRepeat(let value):
      try c.encode(value, forKey: .value)
    case .setAutoplay(let value):
      try c.encode(value, forKey: .value)
    case .playTracks(let tracks, let startIndex, let shuffle, let seed, let context, let startedFrom, let playHere):
      try c.encode(tracks, forKey: .tracks)
      try c.encodeIfPresent(startIndex, forKey: .startIndex)
      try c.encodeIfPresent(shuffle, forKey: .shuffle)
      try c.encode(seed, forKey: .seed)
      try c.encodeIfPresent(context, forKey: .context)
      try c.encodeIfPresent(startedFrom, forKey: .startedFrom)
      if playHere { try c.encode(true, forKey: .playHere) }
    case .continueFrom(let tracks, let index, let seed, let context):
      try c.encode(tracks, forKey: .tracks)
      try c.encode(index, forKey: .index)
      try c.encode(seed, forKey: .seed)
      try c.encode(context, forKey: .context)
    case .enqueue(let tracks, let placement):
      try c.encode(tracks, forKey: .tracks)
      try c.encode(placement, forKey: .placement)
    case .playQueueEntry(let entryId, let playHere):
      try c.encode(entryId, forKey: .entryId)
      if playHere { try c.encode(true, forKey: .playHere) }
    case .removeFromQueue(let entryId), .trackEnded(let entryId):
      try c.encode(entryId, forKey: .entryId)
    case .moveInQueue(let entryId, let toIndex, let toList):
      try c.encode(entryId, forKey: .entryId)
      try c.encode(toIndex, forKey: .toIndex)
      try c.encodeIfPresent(toList, forKey: .toList)
    case .undo(let commandId):
      try c.encode(commandId, forKey: .commandId)
    case .transfer(let deviceId, let play):
      try c.encode(deviceId, forKey: .deviceId)
      try c.encodeIfPresent(play, forKey: .play)
    case .setVolume(let deviceId, let value):
      try c.encode(deviceId, forKey: .deviceId)
      try c.encode(value, forKey: .value)
    case .setSleepTimer(let timer):
      try c.encode(timer, forKey: .timer)
    }
  }
}

/// Commands only the server issues. They go through the same reducer.
public enum ServerSessionCommand: Sendable, Hashable {
  case setEntryState(trackId: String, state: QueueEntryState)
  case setBlockedTracks(trackIds: [String], blocked: Bool)
  case updateTracks(tracks: [TrackUpdate], albums: [AlbumUpdate])
  case setAutoplayQueue([QueueSeed])
  case appendAutoplayQueue([QueueSeed])
  case endSleepTimer
  case deviceLost(deviceId: String)
  case syncPosition(entryId: String, positionMs: Double, stalled: Bool)

  public struct TrackUpdate: Sendable, Hashable {
    public var trackId: String
    public var id: String
    public var durationMs: Int
    public init(trackId: String, id: String, durationMs: Int) {
      self.trackId = trackId
      self.id = id
      self.durationMs = durationMs
    }
  }

  public struct AlbumUpdate: Sendable, Hashable {
    public var albumId: String
    public var id: String
    public init(albumId: String, id: String) {
      self.albumId = albumId
      self.id = id
    }
  }
}

/// Anything the reducer accepts.
public enum AnySessionCommand: Sendable, Hashable {
  case client(SessionCommand)
  case server(ServerSessionCommand)
}

/// Ground truth from the active device's audio engine (`session:report`).
public struct EngineReport: Codable, Sendable, Hashable {
  public enum Status: String, Codable, Sendable {
    case playing, paused, buffering, error
  }

  public var entryId: String
  public var status: Status
  public var positionMs: Double
  /// Sender's estimate of server time when the position was read.
  public var at: Double
  public var handoffId: String? = nil
}

/// What the active device plays, as it plays it (`session:signal`).
public struct SignalReport: Codable, Sendable, Hashable {
  public struct Delivery: Codable, Sendable, Hashable {
    public var profile: StreamProfile
    public var transcoded: Bool
    public var codec: String
    public var lossless: Bool
    public var bitrate: Int?
    public var sampleRate: Int?
    public var bitDepth: Int?
    /// Channels delivered: a transcode is stereo (mono stays mono); the file's own otherwise.
    public var channels: Int?
    public var reason: TranscodeReason?
    public var local: Bool

    public func encode(to encoder: Encoder) throws {
      var c = encoder.container(keyedBy: CodingKeys.self)
      try c.encode(profile, forKey: .profile)
      try c.encode(transcoded, forKey: .transcoded)
      try c.encode(codec, forKey: .codec)
      try c.encode(lossless, forKey: .lossless)
      try c.encode(bitrate, forKey: .bitrate)
      try c.encode(sampleRate, forKey: .sampleRate)
      try c.encode(bitDepth, forKey: .bitDepth)
      try c.encode(channels, forKey: .channels)
      try c.encode(reason, forKey: .reason)
      try c.encode(local, forKey: .local)
    }
  }

  public struct NormalizationReport: Codable, Sendable, Hashable {
    public var mode: NormalizationMode
    public var applied: String?
    public var gainDb: Double?
    public var targetLufs: Double?

    public func encode(to encoder: Encoder) throws {
      var c = encoder.container(keyedBy: CodingKeys.self)
      try c.encode(mode, forKey: .mode)
      try c.encode(applied, forKey: .applied)
      try c.encode(gainDb, forKey: .gainDb)
      try c.encodeIfPresent(targetLufs, forKey: .targetLufs)
    }
  }

  public var entryId: String
  public var trackId: String
  public var source: PlaybackSource
  public var delivery: Delivery
  public var normalization: NormalizationReport
  /// Set on what the server passes on: the device that sent it.
  public var deviceId: String?
}

public struct DeviceInfo: Codable, Sendable, Hashable, Identifiable {
  public struct Detached: Codable, Sendable, Hashable {
    public var playing: Bool
    public var trackId: String?
    public var albumId: String?
  }

  public var id: String
  public var name: String
  public var kind: DeviceKind
  /// The shared session can be transferred to it.
  public var canPlay: Bool
  public var isActive: Bool
  /// The device the list was sent to.
  public var isCurrent: Bool
  public var lastSeenAt: Double
  public var detached: Detached?

  public init(id: String, name: String, kind: DeviceKind, canPlay: Bool, isActive: Bool = false, isCurrent: Bool = false, lastSeenAt: Double = 0, detached: Detached? = nil) {
    self.id = id
    self.name = name
    self.kind = kind
    self.canPlay = canPlay
    self.isActive = isActive
    self.isCurrent = isCurrent
    self.lastSeenAt = lastSeenAt
    self.detached = detached
  }

  enum CodingKeys: String, CodingKey { case id, name, kind, canPlay, isActive, isCurrent, lastSeenAt, detached }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    id = try c.decode(String.self, forKey: .id)
    name = try c.decode(String.self, forKey: .name)
    kind = try c.decodeIfPresent(DeviceKind.self, forKey: .kind) ?? .other
    canPlay = try c.decodeIfPresent(Bool.self, forKey: .canPlay) ?? false
    isActive = try c.decodeIfPresent(Bool.self, forKey: .isActive) ?? false
    isCurrent = try c.decodeIfPresent(Bool.self, forKey: .isCurrent) ?? false
    lastSeenAt = try c.decodeIfPresent(Double.self, forKey: .lastSeenAt) ?? 0
    detached = try? c.decodeIfPresent(Detached.self, forKey: .detached)
  }
}

public struct SessionHello: Codable, Sendable {
  public var device: ClientDevice
  public var canPlay: Bool
  public var detached: Bool
  public var prepareHandoff: Bool? = nil
  /// What this device's player plays as it says hello (see the contract's `SessionHello.playing`).
  public var playing: Playing? = nil

  public struct Playing: Codable, Sendable, Equatable {
    public var entryId: String
    public var positionMs: Double
    public var at: Double
  }
}

public enum DetachedEnded: String, Codable, Sendable {
  case expired, missing
}

public struct SessionHelloAck: Codable, Sendable {
  public var serverTime: Double
  public var snapshot: SessionSnapshot
  @Lossy public var devices: [DeviceInfo]
  public var detachedEnded: DetachedEnded?
  public var signal: SignalReport?

  public init(serverTime: Double, snapshot: SessionSnapshot, devices: [DeviceInfo], detachedEnded: DetachedEnded? = nil, signal: SignalReport? = nil) {
    self.serverTime = serverTime
    self.snapshot = snapshot
    self.devices = devices
    self.detachedEnded = detachedEnded
    self.signal = signal
  }

  enum CodingKeys: String, CodingKey { case serverTime, snapshot, devices, detachedEnded, signal }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    serverTime = try c.decode(Double.self, forKey: .serverTime)
    snapshot = try c.decode(SessionSnapshot.self, forKey: .snapshot)
    _devices = try c.decode(Lossy<DeviceInfo>.self, forKey: .devices)
    detachedEnded = try? c.decodeIfPresent(DetachedEnded.self, forKey: .detachedEnded)
    signal = try? c.decodeIfPresent(SignalReport.self, forKey: .signal)
  }
}

/// `{ ok: true, ...hello }` or `{ ok: false, error }`, as `session:detach` and `session:attach` answer.
public enum SessionMoveAck: Decodable, Sendable {
  case ok(SessionHelloAck)
  case failed(String)

  enum CodingKeys: String, CodingKey { case ok, error }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    if try c.decode(Bool.self, forKey: .ok) {
      self = .ok(try SessionHelloAck(from: decoder))
    } else {
      self = .failed(try c.decodeIfPresent(String.self, forKey: .error) ?? "internal_error")
    }
  }
}

public enum SessionSyncAck: Decodable, Sendable {
  case ok(SessionSnapshot)
  case failed(String)

  enum CodingKeys: String, CodingKey { case ok, error, snapshot }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    if try c.decode(Bool.self, forKey: .ok) {
      self = .ok(try c.decode(SessionSnapshot.self, forKey: .snapshot))
    } else {
      self = .failed(try c.decodeIfPresent(String.self, forKey: .error) ?? "internal_error")
    }
  }
}

public struct CommandEnvelope: Codable, Sendable {
  public var commandId: String
  public var command: SessionCommand
}

public enum CommandAck: Decodable, Sendable, Hashable {
  case ok(version: Int)
  case failed(String)

  enum CodingKeys: String, CodingKey { case ok, version, error }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    if try c.decode(Bool.self, forKey: .ok) {
      self = .ok(version: try c.decode(Int.self, forKey: .version))
    } else {
      self = .failed(try c.decodeIfPresent(String.self, forKey: .error) ?? "internal_error")
    }
  }
}

public struct StateUpdate: Codable, Sendable {
  public var version: Int
  public var state: SessionState
}

public struct QueueUpdate: Codable, Sendable {
  public var version: Int
  public var queueVersion: Int
  public var queue: SessionQueue
}

public struct TimeSyncReply: Codable, Sendable {
  public var clientTime: Double
  public var serverTime: Double
}

/// `event`: pushed so open screens refresh. Kinds the watch does not use decode as `other`.
public enum ServerEvent: Decodable, Sendable, Hashable {
  case playbackFailed(trackId: String, failure: EntryFailure)
  case playbackUnavailable(trackId: String?, reason: String?, kind: String)
  case other(String)

  enum CodingKeys: String, CodingKey { case type, trackId, failure, reason, kind }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    let type = try c.decode(String.self, forKey: .type)
    switch type {
    case "playback.failed":
      self = .playbackFailed(trackId: try c.decode(String.self, forKey: .trackId), failure: try c.decode(EntryFailure.self, forKey: .failure))
    case "playback.unavailable":
      self = .playbackUnavailable(trackId: try c.decodeIfPresent(String.self, forKey: .trackId), reason: try c.decodeIfPresent(String.self, forKey: .reason), kind: try c.decodeIfPresent(String.self, forKey: .kind) ?? "failures")
    default:
      self = .other(type)
    }
  }
}

/// What changed about entities (`changes`).
public enum EntityChange: Decodable, Sendable, Hashable {
  case availability(tracks: [(id: String, availability: TrackAvailability)], albums: [String])
  case patch(entity: String, id: String, fields: EntityFields)
  case updated(entity: String, ids: [String])
  case deleted(entity: String, ids: [String])
  case other

  public struct EntityFields: Codable, Sendable, Hashable {
    public var liked: Bool?
    public var inLibrary: Bool?
    public var blocked: Bool?
    public var rating: Int?
  }

  struct TrackChange: Decodable { var id: String; var availability: TrackAvailability }
  struct AlbumChange: Decodable { var id: String }

  enum CodingKeys: String, CodingKey { case kind, tracks, albums, entity, id, ids, fields }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    switch try c.decode(String.self, forKey: .kind) {
    case "availability":
      let tracks = (try? c.decode([TrackChange].self, forKey: .tracks)) ?? []
      let albums = (try? c.decode([AlbumChange].self, forKey: .albums)) ?? []
      self = .availability(tracks: tracks.map { ($0.id, $0.availability) }, albums: albums.map(\.id))
    case "patch":
      self = .patch(entity: try c.decode(String.self, forKey: .entity), id: try c.decode(String.self, forKey: .id), fields: try c.decode(EntityFields.self, forKey: .fields))
    case "updated":
      self = .updated(entity: try c.decode(String.self, forKey: .entity), ids: try c.decode([String].self, forKey: .ids))
    case "deleted":
      self = .deleted(entity: try c.decode(String.self, forKey: .entity), ids: try c.decode([String].self, forKey: .ids))
    default:
      self = .other
    }
  }

  public static func == (lhs: EntityChange, rhs: EntityChange) -> Bool {
    String(describing: lhs) == String(describing: rhs)
  }

  public func hash(into hasher: inout Hasher) {
    hasher.combine(String(describing: self))
  }
}

public struct EntityChanges: Decodable, Sendable {
  @Lossy public var changes: [EntityChangeBox]

  /// `EntityChange` boxed so a list of them decodes lossily.
  public struct EntityChangeBox: Codable, Sendable {
    public var change: EntityChange
    public init(from decoder: Decoder) throws { change = try EntityChange(from: decoder) }
    public func encode(to encoder: Encoder) throws {}
  }

  enum CodingKeys: String, CodingKey { case changes }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    _changes = try c.decode(Lossy<EntityChangeBox>.self, forKey: .changes)
  }

  /// The hearts of albums, artists and mixes these changes set, by "type:id" (as `AppModel.likeChanges` keys them).
  public var collectionLikes: [String: Bool] {
    var likes: [String: Bool] = [:]
    for box in changes {
      if case .patch(let entity, let id, let fields) = box.change, ["album", "artist", "mix"].contains(entity), let liked = fields.liked {
        likes["\(entity):\(id)"] = liked
      }
    }
    return likes
  }
}

/// `invalidate`: query keys of lists whose members or order changed.
public struct Invalidation: Decodable, Sendable {
  public var keys: [[JSONValue]]

  /// The first segment of each key ("home", "library", "playlists", ...).
  public var roots: Set<String> { Set(keys.compactMap { $0.first?.string }) }
}
