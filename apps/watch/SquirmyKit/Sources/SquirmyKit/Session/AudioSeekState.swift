import Foundation

/// Seek and initial-preparation state machine for `AudioEngine`.
///
/// Tracks whether the loaded item is still awaiting readiness, running an initial load seek, or
/// prepared, and tags every in-flight seek with a monotonic token so superseded, stale or
/// interrupted seeks never strand loading or replay playback.
public struct AudioSeekState: Sendable, Equatable {
  public struct ActiveSeek: Sendable, Equatable {
    public var token: Int
    public var targetMs: Double
    /// Start playback once this seek settles (replay from `.ended`, or `play()` while seeking).
    public var playOnComplete: Bool

    public init(token: Int, targetMs: Double, playOnComplete: Bool) {
      self.token = token
      self.targetMs = targetMs
      self.playOnComplete = playOnComplete
    }
  }

  public enum Phase: Sendable, Equatable {
    /// Waiting for `AVPlayerItem.status == .readyToPlay` before finishing preparation.
    case awaitingReady(pendingSeekMs: Double?)
    /// Initial load seek is in flight; preparation finishes when `token` completes.
    case seekingInitial(token: Int, targetMs: Double)
    /// Initial preparation finished; an optional post-ready seek may be in flight.
    case prepared(activeSeek: ActiveSeek?)
  }

  public enum ReadyAction: Sendable, Equatable {
    case ignore
    case startInitialSeek(token: Int, targetMs: Double)
    case finishPreparation
  }

  public enum SeekAction: Sendable, Equatable {
    case deferUntilReady
    case startSeek(token: Int, targetMs: Double)
  }

  public enum PlayAction: Sendable, Equatable {
    case playNow
    case startReplaySeek(token: Int)
    case waitForActiveSeek
  }

  public enum CompletionAction: Sendable, Equatable {
    case ignore
    case finishPreparation
    case resumePlayback
    case settle
  }

  public private(set) var phase: Phase = .awaitingReady(pendingSeekMs: nil)
  private var nextToken = 0

  public init() {}

  public var isPrepared: Bool {
    if case .prepared = phase { return true }
    return false
  }

  public var pendingSeekMs: Double? {
    if case .awaitingReady(let ms) = phase { return ms }
    return nil
  }

  /// Target position of a deferred or in-flight seek, if any.
  public var activeTargetMs: Double? {
    switch phase {
    case .awaitingReady(let ms): ms
    case .seekingInitial(_, let targetMs): targetMs
    case .prepared(let active): active?.targetMs
    }
  }

  /// True while a post-ready seek must finish before `player.play()` starts audio.
  public var awaitingPlaybackStart: Bool {
    if case .prepared(let active?) = phase { return active.playOnComplete }
    return false
  }

  public func matchesActiveSeek(token: Int) -> Bool {
    switch phase {
    case .seekingInitial(let expected, _): expected == token
    case .prepared(let active?): active.token == token
    default: false
    }
  }

  public mutating func beginLoad(startMs: Double) {
    nextToken += 1
    phase = .awaitingReady(pendingSeekMs: startMs > 0 ? startMs : nil)
  }

  public mutating func reset(prepared: Bool = false) {
    nextToken += 1
    phase = prepared ? .prepared(activeSeek: nil) : .awaitingReady(pendingSeekMs: nil)
  }

  public mutating func setPendingSeek(_ ms: Double?) {
    if case .awaitingReady = phase {
      phase = .awaitingReady(pendingSeekMs: ms.map { max(0, $0) })
    }
  }

  public mutating func itemBecameReady() -> ReadyAction {
    guard case .awaitingReady(let startMs) = phase else { return .ignore }
    if let startMs {
      let token = issueToken()
      phase = .seekingInitial(token: token, targetMs: startMs)
      return .startInitialSeek(token: token, targetMs: startMs)
    }
    phase = .prepared(activeSeek: nil)
    return .finishPreparation
  }

  public mutating func seek(to rawTargetMs: Double, itemReady: Bool, wantsPlay: Bool) -> SeekAction {
    let targetMs = max(0, rawTargetMs)
    switch phase {
    case .awaitingReady, .seekingInitial:
      guard itemReady else {
        nextToken += 1
        phase = .awaitingReady(pendingSeekMs: targetMs)
        return .deferUntilReady
      }
      let token = issueToken()
      phase = .seekingInitial(token: token, targetMs: targetMs)
      return .startSeek(token: token, targetMs: targetMs)
    case .prepared(let existing):
      guard itemReady else {
        nextToken += 1
        phase = .awaitingReady(pendingSeekMs: targetMs)
        return .deferUntilReady
      }
      let token = issueToken()
      let playOnComplete = (existing?.playOnComplete ?? false) && wantsPlay
      phase = .prepared(activeSeek: ActiveSeek(token: token, targetMs: targetMs, playOnComplete: playOnComplete))
      return .startSeek(token: token, targetMs: targetMs)
    }
  }

  public mutating func beginPlayback(fromEnded: Bool) -> PlayAction {
    guard case .prepared(let active) = phase else { return .playNow }
    if fromEnded {
      let token = issueToken()
      phase = .prepared(activeSeek: ActiveSeek(token: token, targetMs: 0, playOnComplete: true))
      return .startReplaySeek(token: token)
    }
    if var existing = active {
      existing.playOnComplete = true
      phase = .prepared(activeSeek: existing)
      return .waitForActiveSeek
    }
    return .playNow
  }

  public mutating func pause() {
    if case .prepared(var active?) = phase {
      active.playOnComplete = false
      phase = .prepared(activeSeek: active)
    }
  }

  public mutating func completeSeek(token: Int) -> CompletionAction {
    switch phase {
    case .seekingInitial(let expected, _) where expected == token:
      phase = .prepared(activeSeek: nil)
      return .finishPreparation
    case .prepared(let active?) where active.token == token:
      phase = .prepared(activeSeek: nil)
      return active.playOnComplete ? .resumePlayback : .settle
    default:
      return .ignore
    }
  }

  private mutating func issueToken() -> Int {
    nextToken += 1
    return nextToken
  }
}
