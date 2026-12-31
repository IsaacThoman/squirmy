import Foundation
import Testing
@testable import SquirmyKit

@Suite("audio engine seek state")
struct AudioSeekStateTests {
  @Test("initial seek superseded by a second seek completes preparation on the latest token only")
  func supersededInitialSeekCompletesOnLatest() {
    var state = AudioSeekState()
    state.beginLoad(startMs: 3_000)
    #expect(!state.isPrepared)
    #expect(state.activeTargetMs == 3_000)

    guard case .startInitialSeek(let firstToken, let firstTarget) = state.itemBecameReady() else {
      Issue.record("expected initial seek to start")
      return
    }
    #expect(firstTarget == 3_000)
    #expect(!state.isPrepared)
    #expect(state.activeTargetMs == 3_000)

    guard case .startSeek(let secondToken, let secondTarget) = state.seek(to: 900, itemReady: true, wantsPlay: false) else {
      Issue.record("expected superseding seek to start")
      return
    }
    #expect(secondToken != firstToken)
    #expect(secondTarget == 900)
    #expect(!state.isPrepared)
    #expect(state.activeTargetMs == 900)

    // Cancelled or late completion from the first seek must not finish preparation early.
    #expect(!state.matchesActiveSeek(token: firstToken))
    #expect(state.completeSeek(token: firstToken) == .ignore)
    #expect(!state.isPrepared)

    // Latest seek completes preparation.
    #expect(state.matchesActiveSeek(token: secondToken))
    #expect(state.completeSeek(token: secondToken) == .finishPreparation)
    #expect(state.isPrepared)
    #expect(state.activeTargetMs == nil)
  }

  @Test("repeated ready notifications do not prematurely finish an in-flight initial seek")
  func repeatedReadyNotificationsAreIgnored() {
    var state = AudioSeekState()
    state.beginLoad(startMs: 3_000)

    guard case .startInitialSeek(let token, _) = state.itemBecameReady() else {
      Issue.record("expected initial seek")
      return
    }
    #expect(state.itemBecameReady() == .ignore)
    #expect(!state.isPrepared)
    #expect(state.activeTargetMs == 3_000)

    #expect(state.completeSeek(token: token) == .finishPreparation)
    #expect(state.isPrepared)
    #expect(state.itemBecameReady() == .ignore)
  }

  @Test("seek arriving when item is already ready before KVO blocks late ready notification")
  func seekBeforeReadyCallbackSuppressesPrematureReady() {
    var state = AudioSeekState()
    state.beginLoad(startMs: 0)

    guard case .startSeek(let token, let targetMs) = state.seek(to: 12_500, itemReady: true, wantsPlay: true) else {
      Issue.record("expected seek to start as initial seek")
      return
    }
    #expect(targetMs == 12_500)
    #expect(!state.isPrepared)

    // Late KVO ready notification must not finish preparation before the seek settles.
    #expect(state.itemBecameReady() == .ignore)
    #expect(!state.isPrepared)

    #expect(state.completeSeek(token: token) == .finishPreparation)
    #expect(state.isPrepared)
  }

  @Test("replay seek from ended superseded by a second seek still resumes playback on latest")
  func supersededReplaySeekResumesPlayback() {
    var state = AudioSeekState()
    state.reset(prepared: true)

    guard case .startReplaySeek(let replayToken) = state.beginPlayback(fromEnded: true) else {
      Issue.record("expected replay seek")
      return
    }
    #expect(state.awaitingPlaybackStart)
    #expect(state.activeTargetMs == 0)

    guard case .startSeek(let scrubToken, let targetMs) = state.seek(to: 900, itemReady: true, wantsPlay: true) else {
      Issue.record("expected superseding seek")
      return
    }
    #expect(scrubToken != replayToken)
    #expect(targetMs == 900)
    #expect(state.awaitingPlaybackStart)

    // Cancelled replay seek is ignored without stranding.
    #expect(state.completeSeek(token: replayToken) == .ignore)
    #expect(state.awaitingPlaybackStart)

    // Superseding seek finishes and resumes playback.
    #expect(state.completeSeek(token: scrubToken) == .resumePlayback)
    #expect(!state.awaitingPlaybackStart)
    #expect(state.activeTargetMs == nil)
  }

  @Test("pause during replay seek cancels automatic resume even across another seek")
  func pauseCancelsReplayResume() {
    var state = AudioSeekState()
    state.reset(prepared: true)

    guard case .startReplaySeek(let replayToken) = state.beginPlayback(fromEnded: true) else {
      Issue.record("expected replay seek")
      return
    }
    state.pause()
    #expect(!state.awaitingPlaybackStart)

    // Finishing the paused replay seek settles without resuming playback.
    #expect(state.completeSeek(token: replayToken) == .settle)

    // Pausing then seeking also keeps playback paused.
    guard case .startReplaySeek(let secondReplay) = state.beginPlayback(fromEnded: true) else {
      Issue.record("expected second replay seek")
      return
    }
    state.pause()
    guard case .startSeek(let scrubToken, _) = state.seek(to: 1_500, itemReady: true, wantsPlay: false) else {
      Issue.record("expected scrub seek")
      return
    }
    #expect(state.completeSeek(token: secondReplay) == .ignore)
    #expect(state.completeSeek(token: scrubToken) == .settle)
    #expect(!state.awaitingPlaybackStart)
  }

  @Test("play arriving during an in-flight seek waits for it before starting audio")
  func playWaitsForInFlightSeek() {
    var state = AudioSeekState()
    state.reset(prepared: true)

    guard case .startSeek(let seekToken, _) = state.seek(to: 4_000, itemReady: true, wantsPlay: false) else {
      Issue.record("expected seek")
      return
    }
    #expect(!state.awaitingPlaybackStart)

    #expect(state.beginPlayback(fromEnded: false) == .waitForActiveSeek)
    #expect(state.awaitingPlaybackStart)

    // Calling play a second time still waits instead of starting audio early.
    #expect(state.beginPlayback(fromEnded: false) == .waitForActiveSeek)

    #expect(state.completeSeek(token: seekToken) == .resumePlayback)
    #expect(!state.awaitingPlaybackStart)
  }

  @Test("reload, stop, and failure invalidate in-flight seek tokens")
  func reloadStopAndFailureInvalidateTokens() {
    var state = AudioSeekState()
    state.beginLoad(startMs: 5_000)
    guard case .startInitialSeek(let initialToken, _) = state.itemBecameReady() else {
      Issue.record("expected initial seek")
      return
    }

    // Reload invalidates old token.
    state.beginLoad(startMs: 1_000)
    #expect(!state.matchesActiveSeek(token: initialToken))
    #expect(state.completeSeek(token: initialToken) == .ignore)
    #expect(state.pendingSeekMs == 1_000)

    guard case .startInitialSeek(let reloadToken, let reloadTarget) = state.itemBecameReady() else {
      Issue.record("expected reload initial seek")
      return
    }
    #expect(reloadTarget == 1_000)
    #expect(reloadToken != initialToken)

    // Stop / failure reset invalidates the reload token.
    state.reset(prepared: false)
    #expect(!state.isPrepared)
    #expect(!state.matchesActiveSeek(token: reloadToken))
    #expect(state.completeSeek(token: reloadToken) == .ignore)
  }

  @Test("deferred seek before item is ready keeps only the latest target and clamps negatives")
  func deferredSeekKeepsLatestTarget() {
    var state = AudioSeekState()
    state.beginLoad(startMs: 2_000)
    #expect(state.seek(to: 8_000, itemReady: false, wantsPlay: true) == .deferUntilReady)
    #expect(state.pendingSeekMs == 8_000)
    #expect(state.seek(to: -50, itemReady: false, wantsPlay: true) == .deferUntilReady)
    #expect(state.pendingSeekMs == 0)

    guard case .startInitialSeek(let token, let targetMs) = state.itemBecameReady() else {
      Issue.record("expected initial seek to clamped 0ms")
      return
    }
    #expect(targetMs == 0)
    #expect(state.completeSeek(token: token) == .finishPreparation)
  }
}
