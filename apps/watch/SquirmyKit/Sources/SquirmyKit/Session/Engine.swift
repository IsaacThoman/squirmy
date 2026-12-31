import Foundation

/**
 * The audio output a device that plays implements, as client-core's `engine.ts` describes it.
 * `SessionClient` is its only caller and drives it only while this device is the active one.
 *
 * The engine knows nothing of sessions or queues. It holds at most two entries: the loaded one,
 * which it plays, and the preloaded one, which follows it. Entries are named by the session's
 * queue entry id, never by track id. It never plays, pauses or seeks on its own, apart from moving
 * to the preloaded entry at a natural end: when the loaded entry ends with a preload set, it starts
 * the preload at 0, playing, and only then emits `ended` for the finished entry (so `status`
 * already reports the new one), followed by `status`. Without a preload it emits `ended` and stays
 * on the finished entry in state `ended`.
 */
public enum EngineState: String, Sendable {
  case idle, loading, playing, paused, buffering, ended, error
}

public struct EngineStatus: Sendable, Equatable {
  public var entryId: String?
  public var state: EngineState
  public var positionMs: Double
  /// Playing to an output that sets its own pace (AirPlay); the session keeps 1x.
  public var airPlay: Bool

  public init(entryId: String? = nil, state: EngineState = .idle, positionMs: Double = 0, airPlay: Bool = false) {
    self.entryId = entryId
    self.state = state
    self.positionMs = positionMs
    self.airPlay = airPlay
  }
}

public enum EngineEvent: Sendable {
  /// The entry played to its natural end.
  case ended(entryId: String)
  /// The entry cannot play (a stale URL, an undecodable stream).
  case error(entryId: String, message: String)
  case status(EngineStatus)
}

/// What the engine needs to know of a stream besides its URL.
public struct EngineMedia: Sendable, Equatable {
  public var transcoded: Bool
  public var profile: StreamProfile
  public var mime: String
  public var codec: String
  public var durationMs: Int
  public var gapless: Gapless?

  public init(_ descriptor: PlaybackDescriptor) {
    transcoded = descriptor.transcoded
    profile = descriptor.profile
    mime = descriptor.mime
    codec = descriptor.codec
    durationMs = descriptor.durationMs
    gapless = descriptor.gapless
  }
}

public struct EngineLoad: Sendable, Equatable {
  public var entryId: String
  public var url: URL
  public var startMs: Double
  public var autoplay: Bool
  public var gain: Double
  public var media: EngineMedia
}

public struct EnginePreload: Sendable, Equatable {
  public var entryId: String
  public var url: URL
  public var gain: Double
  public var media: EngineMedia
  /// Follows the loaded entry on its album, in album order: never crossfaded.
  public var continuesAlbum: Bool
}

@MainActor
public protocol PlayerEngine: AnyObject {
  func load(_ request: EngineLoad)
  func preload(_ request: EnginePreload?)
  func play()
  func pause()
  func seek(_ positionMs: Double)
  /// Linear gain of the loaded entry, immediately.
  func setGain(_ gain: Double)
  /// Unloads both entries and goes `idle`.
  func stop()
  /// The current status, with the position read now.
  var status: EngineStatus { get }
  func subscribe(_ listener: @escaping @MainActor (EngineEvent) -> Void) -> Cancellable
  /// Pitch-preserving speed; engines that cannot return false from `canSetRate`.
  var canSetRate: Bool { get }
  func setRate(_ rate: Double)
  /// A level over everything the engine plays (the sleep timer's fade); engines that cannot return false from `canFade`.
  var canFade: Bool { get }
  func setFade(_ level: Double)
}

extension PlayerEngine {
  public var canSetRate: Bool { false }
  public func setRate(_ rate: Double) {}
  public var canFade: Bool { false }
  public func setFade(_ level: Double) {}
}

/// A list of listeners an engine or client notifies.
@MainActor
public final class Listeners<Value> {
  private final class Entry: Cancellable {
    let call: @MainActor (Value) -> Void
    weak var owner: Listeners?
    var cancelled = false
    init(_ call: @escaping @MainActor (Value) -> Void, owner: Listeners) {
      self.call = call
      self.owner = owner
    }
    func cancel() {
      cancelled = true
      owner?.remove(self)
    }
  }

  private var entries: [Entry] = []

  public init() {}

  public func add(_ listener: @escaping @MainActor (Value) -> Void) -> Cancellable {
    let entry = Entry(listener, owner: self)
    entries.append(entry)
    return entry
  }

  public func emit(_ value: Value) {
    for entry in entries {
      guard !entry.cancelled else { continue }
      entry.call(value)
    }
  }

  private func remove(_ entry: Entry) {
    entries.removeAll { $0 === entry }
  }

  public var isEmpty: Bool { entries.isEmpty }
}

/// A test engine that does what the protocol says and nothing else, ported from client-core's `FakeEngine`.
@MainActor
public final class FakeEngine: PlayerEngine {
  public private(set) var loaded: EngineLoad?
  public private(set) var preloaded: EnginePreload?
  public private(set) var gain: Double = 1
  public private(set) var calls: [String] = []
  public var status: EngineStatus { current }
  private var current = EngineStatus()
  private let listeners = Listeners<EngineEvent>()

  public init() {}

  public func subscribe(_ listener: @escaping @MainActor (EngineEvent) -> Void) -> Cancellable { listeners.add(listener) }

  public func load(_ request: EngineLoad) {
    calls.append("load:\(request.entryId)")
    loaded = request
    gain = request.gain
    if preloaded?.entryId == request.entryId { preloaded = nil }
    set(EngineStatus(entryId: request.entryId, state: .loading, positionMs: request.startMs))
  }

  /// Finishes the load the way a real engine does once the stream starts.
  public func finishLoading() {
    guard let loaded, current.state == .loading else { return }
    set(EngineStatus(entryId: loaded.entryId, state: loaded.autoplay ? .playing : .paused, positionMs: current.positionMs))
  }

  public func preload(_ request: EnginePreload?) {
    calls.append("preload:\(request?.entryId ?? "nil")")
    preloaded = request
  }

  public func play() {
    calls.append("play")
    guard current.entryId != nil, current.state != .playing, current.state != .loading else { return }
    set(EngineStatus(entryId: current.entryId, state: .playing, positionMs: current.positionMs))
  }

  public func pause() {
    calls.append("pause")
    guard current.entryId != nil else { return }
    set(EngineStatus(entryId: current.entryId, state: .paused, positionMs: current.positionMs))
  }

  public func seek(_ positionMs: Double) {
    calls.append("seek:\(Int(positionMs))")
    guard current.entryId != nil else { return }
    let state: EngineState = current.state == .ended ? .paused : current.state
    set(EngineStatus(entryId: current.entryId, state: state, positionMs: max(0, positionMs)))
  }

  public func setGain(_ gain: Double) {
    self.gain = gain
  }

  public func stop() {
    calls.append("stop")
    loaded = nil
    preloaded = nil
    set(EngineStatus())
  }

  /// Moves the position on without an event, as playing does.
  public func play(for ms: Double) {
    guard current.state == .playing else { return }
    current.positionMs += ms
  }

  /// The loaded entry reaches its end: on to the preload if there is one.
  public func end() {
    guard let entryId = current.entryId else { return }
    if let next = preloaded {
      preloaded = nil
      loaded = EngineLoad(entryId: next.entryId, url: next.url, startMs: 0, autoplay: true, gain: next.gain, media: next.media)
      gain = next.gain
      current = EngineStatus(entryId: next.entryId, state: .playing, positionMs: 0)
      listeners.emit(.ended(entryId: entryId))
      listeners.emit(.status(current))
    } else {
      current = EngineStatus(entryId: entryId, state: .ended, positionMs: current.positionMs)
      listeners.emit(.ended(entryId: entryId))
      listeners.emit(.status(current))
    }
  }

  public func fail(_ message: String = "error") {
    guard let entryId = current.entryId else { return }
    current.state = .error
    listeners.emit(.error(entryId: entryId, message: message))
    listeners.emit(.status(current))
  }

  private func set(_ status: EngineStatus) {
    current = status
    listeners.emit(.status(status))
  }
}
