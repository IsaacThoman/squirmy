import AVFoundation
import XCTest
@testable import SquirmyAudioCore

final class AudioSessionTests: XCTestCase {
  private final class Session: EngineSession {
    var route = OutputRoute(airPlay: false, sampleRate: Fixtures.rate)
    private(set) var calls: [String] = []

    func activate() -> Bool {
      calls.append("activate")
      return true
    }
    func deactivate() { calls.append("deactivate") }
    func invalidateConfiguration() { calls.append("invalidate") }
  }

  private let pair = Fixtures.pair("flac", "flac")

  private func transitions(_ harness: Harness) -> [String] {
    harness.events.compactMap {
      switch $0 {
      case .interrupted(let id): return "interrupted \(id)"
      case .resumed(let id): return "resumed \(id)"
      case .status(let status): return status.state.rawValue
      default: return nil
      }
    }
  }

  func testInterruptionBeforeFirstFramePausesBeforeTheClientReconcilesLoading() throws {
    let harness = Harness()
    let gate = try GatedSource(url: pair.a, allowed: 0)
    defer { gate.allow(Int64.max) }
    harness.factory.gates[pair.a] = gate
    harness.engine.load(harness.item("a", pair.a, startMs: 200), autoplay: true)
    harness.engine.tickNow()
    XCTAssertEqual(harness.status.state, .loading)
    harness.engine.interruptionBegan()
    // SessionClient pauses a still-running engine and syncs again on leaving loading.
    let status = harness.status
    XCTAssertEqual(status.state, .paused)
    XCTAssertFalse(status.playing)
    if status.state == .loading { harness.engine.pause() }
    XCTAssertEqual(harness.output.rate, 0)
    XCTAssertEqual(transitions(harness), ["loading", "interrupted a", "paused"])
    gate.allow(Int64.max)
    harness.settle()
    harness.engine.interruptionEnded(shouldResume: true)
    harness.settle()
    XCTAssertEqual(transitions(harness).last, "resumed a")
    XCTAssertEqual(harness.status.positionMs, 200, accuracy: 0.1)
    XCTAssertEqual(harness.output.rate, 0)
    harness.engine.play()
    harness.settle()
    harness.run(seconds: 0.2)
    XCTAssertEqual(harness.status.positionMs, 400, accuracy: 1)
  }

  func testAutoplayResolvingDuringACallWaitsForResumeOfThatEntry() {
    let harness = Harness()
    let session = Session()
    harness.engine.session = session
    harness.engine.holdAudioSession(true)
    harness.settle()
    XCTAssertEqual(session.calls, ["activate"])
    harness.engine.interruptionBegan()
    harness.engine.load(harness.item("a", pair.a), autoplay: true)
    harness.settle()
    XCTAssertEqual(session.calls, ["activate"], "must not compete with the call")
    XCTAssertEqual(harness.status.state, .paused)
    XCTAssertEqual(harness.output.rate, 0)
    XCTAssertTrue(transitions(harness).contains("interrupted a"))
    harness.engine.holdAudioSession(false)
    harness.engine.interruptionEnded(shouldResume: true)
    harness.settle()
    XCTAssertEqual(transitions(harness).last, "resumed a")
    XCTAssertEqual(harness.output.rate, 0)
    harness.engine.play()
    harness.settle()
    XCTAssertEqual(harness.output.rate, 1)
  }

  func testRefusedResumeWhilePreparingDoesNotActivateWhenTheDescriptorArrives() {
    let harness = Harness()
    let session = Session()
    harness.engine.session = session
    harness.engine.holdAudioSession(true)
    harness.engine.interruptionBegan()
    harness.engine.interruptionEnded(shouldResume: false)
    harness.engine.load(harness.item("a", pair.a), autoplay: true)
    harness.settle()
    XCTAssertEqual(session.calls, ["activate"])
    XCTAssertEqual(harness.output.rate, 0)
    XCTAssertEqual(harness.status.state, .paused)
    XCTAssertTrue(transitions(harness).contains("interrupted a"))
    harness.engine.interruptionEnded(shouldResume: true)
    harness.settle()
    XCTAssertFalse(transitions(harness).contains("resumed a"))
  }

  func testFreshHoldAfterUnpairedInterruptionCanActivateButExistingHoldCannot() {
    let harness = Harness()
    harness.engine.holdAudioSession(true)
    harness.engine.interruptionBegan()
    harness.engine.holdAudioSession(true)
    harness.settle()
    XCTAssertEqual(harness.output.rate, 0)
    harness.engine.holdAudioSession(false)
    harness.engine.holdAudioSession(true)
    harness.settle()
    XCTAssertEqual(harness.output.rate, 1)
    XCTAssertEqual(harness.status.state, .idle)
  }

  func testFreshSelectionAfterUnpairedInterruptionPlaysCachedAsyncAndPreparingEntries() {
    enum Mode { case cached, cachedAfterPause, asyncReady, preparing }
    for mode in [Mode.cached, .cachedAfterPause, .asyncReady, .preparing] {
      let harness = Harness()
      let session = Session()
      harness.engine.session = session
      harness.engine.holdAudioSession(true)
      harness.engine.load(harness.item("a", pair.a), autoplay: true)
      harness.settle()
      XCTAssertEqual(harness.status.state, .playing)
      XCTAssertEqual(harness.output.rate, 1)

      // Unpaired interruption pauses A and the client releases the background hold.
      harness.engine.interruptionBegan()
      if mode == .cachedAfterPause { harness.engine.pause() }
      harness.engine.holdAudioSession(false)
      harness.settle()
      XCTAssertEqual(harness.status.state, .paused)
      XCTAssertEqual(harness.output.rate, 0)
      harness.clearEvents()
      let activationsBeforeSelection = session.calls.filter { $0 == "activate" }.count

      // SessionClient.publish() raises holdAudioSession(true) before syncEngine() loads or stops,
      // so the previous entry A is still current when the fresh hold arrives.
      harness.engine.holdAudioSession(true)
      switch mode {
      case .cached, .cachedAfterPause:
        harness.engine.load(harness.item("b", pair.b), autoplay: true)
      case .asyncReady:
        harness.settle()
        XCTAssertEqual(harness.status.entryId, "a")
        XCTAssertEqual(harness.status.state, .paused)
        XCTAssertEqual(harness.output.rate, 0)
        XCTAssertEqual(session.calls.filter { $0 == "activate" }.count, activationsBeforeSelection)
        harness.engine.load(harness.item("b", pair.b), autoplay: true)
      case .preparing:
        harness.engine.stop()
        harness.settle()
        XCTAssertEqual(harness.status.state, .idle)
        XCTAssertEqual(harness.output.rate, 1, "fresh preparing hold should keep the session active")
        harness.engine.load(harness.item("b", pair.b), autoplay: true)
      }
      harness.settle()
      XCTAssertEqual(harness.status.entryId, "b", "mode=\(mode)")
      XCTAssertEqual(harness.status.state, .playing, "mode=\(mode)")
      XCTAssertTrue(harness.status.playing, "mode=\(mode)")
      XCTAssertEqual(harness.output.rate, 1, "mode=\(mode)")
      XCTAssertFalse(transitions(harness).contains("interrupted b"), "mode=\(mode)")
      harness.run(seconds: 0.1)
      XCTAssertEqual(harness.status.positionMs, 100, accuracy: 2, "mode=\(mode)")

      // A stale end notification from the earlier unpaired interruption must not emit a bogus resume.
      harness.engine.interruptionEnded(shouldResume: true)
      harness.settle()
      XCTAssertFalse(transitions(harness).contains { $0.hasPrefix("resumed") }, "mode=\(mode)")
    }
  }

  func testLateLoadBelongingToInterruptionStillPausesWhilePreviousEntryRemainsLoaded() {
    // 1. Active call while skipping from playing A to async B (holding stays true; A still loaded).
    do {
      let harness = Harness()
      let session = Session()
      harness.engine.session = session
      harness.engine.holdAudioSession(true)
      harness.engine.load(harness.item("a", pair.a), autoplay: true)
      harness.settle()
      let activations = session.calls.filter { $0 == "activate" }.count

      harness.engine.interruptionBegan()
      harness.engine.holdAudioSession(true)
      harness.settle()
      harness.clearEvents()
      harness.engine.load(harness.item("b", pair.b), autoplay: true)
      harness.settle()
      XCTAssertEqual(session.calls.filter { $0 == "activate" }.count, activations, "must not compete with the active call")
      XCTAssertEqual(harness.status.entryId, "b")
      XCTAssertEqual(harness.status.state, .paused)
      XCTAssertEqual(harness.output.rate, 0)
      XCTAssertTrue(transitions(harness).contains("interrupted b"))

      harness.engine.holdAudioSession(false)
      harness.engine.interruptionEnded(shouldResume: true)
      harness.settle()
      XCTAssertEqual(transitions(harness).last, "resumed b")
      XCTAssertEqual(harness.output.rate, 0)
      harness.engine.holdAudioSession(true)
      harness.engine.play()
      harness.settle()
      XCTAssertEqual(harness.output.rate, 1)
    }

    // 2. Declined resumption while async B is still resolving with A loaded.
    do {
      let harness = Harness()
      let session = Session()
      harness.engine.session = session
      harness.engine.holdAudioSession(true)
      harness.engine.load(harness.item("a", pair.a), autoplay: true)
      harness.settle()
      let activations = session.calls.filter { $0 == "activate" }.count

      harness.engine.interruptionBegan()
      harness.engine.interruptionEnded(shouldResume: false)
      harness.settle()
      harness.clearEvents()
      harness.engine.load(harness.item("b", pair.b), autoplay: true)
      harness.settle()
      XCTAssertEqual(session.calls.filter { $0 == "activate" }.count, activations)
      XCTAssertEqual(harness.status.entryId, "b")
      XCTAssertEqual(harness.status.state, .paused)
      XCTAssertEqual(harness.output.rate, 0)
      XCTAssertTrue(transitions(harness).contains("interrupted b"))

      harness.engine.holdAudioSession(false)
      harness.engine.interruptionEnded(shouldResume: true)
      harness.settle()
      XCTAssertFalse(transitions(harness).contains("resumed b"))
    }

    // 3. Output lost while async B is still resolving with A loaded.
    do {
      let harness = Harness()
      let session = Session()
      harness.engine.session = session
      harness.engine.holdAudioSession(true)
      harness.engine.load(harness.item("a", pair.a), autoplay: true)
      harness.settle()
      let activations = session.calls.filter { $0 == "activate" }.count

      harness.engine.routeChanged(airPlay: false, sampleRate: Fixtures.rate, change: .oldDeviceUnavailable)
      harness.settle()
      harness.clearEvents()
      harness.engine.load(harness.item("b", pair.b), autoplay: true)
      harness.settle()
      XCTAssertEqual(session.calls.filter { $0 == "activate" }.count, activations)
      XCTAssertEqual(harness.status.entryId, "b")
      XCTAssertEqual(harness.status.state, .paused)
      XCTAssertEqual(harness.output.rate, 0)
      XCTAssertTrue(transitions(harness).contains("interrupted b"))

      // Releasing the interrupted hold and starting a fresh selection plays normally.
      harness.engine.holdAudioSession(false)
      harness.clearEvents()
      harness.engine.holdAudioSession(true)
      harness.engine.load(harness.item("b", pair.b), autoplay: true)
      harness.settle()
      XCTAssertEqual(harness.status.state, .playing)
      XCTAssertEqual(harness.output.rate, 1)
      XCTAssertFalse(transitions(harness).contains("interrupted b"))
    }
  }

  func testNewInterruptionDeclineOrLostRouteDuringAsyncFreshSelectionStillPausesLoad() {
    enum Disruption { case activeCall, declined, lostRoute }
    for disruption in [Disruption.activeCall, .declined, .lostRoute] {
      let harness = Harness()
      let session = Session()
      harness.engine.session = session
      harness.engine.holdAudioSession(true)
      harness.engine.load(harness.item("a", pair.a), autoplay: true)
      harness.settle()

      // First interruption is unpaired; client pauses and releases hold.
      harness.engine.interruptionBegan()
      harness.engine.holdAudioSession(false)
      harness.settle()

      // User starts a fresh async selection of B; A is still loaded while B resolves.
      harness.engine.holdAudioSession(true)
      harness.settle()
      let activations = session.calls.filter { $0 == "activate" }.count
      harness.clearEvents()

      switch disruption {
      case .activeCall:
        harness.engine.interruptionBegan()
      case .declined:
        harness.engine.interruptionBegan()
        harness.engine.interruptionEnded(shouldResume: false)
      case .lostRoute:
        harness.engine.routeChanged(airPlay: false, sampleRate: Fixtures.rate, change: .oldDeviceUnavailable)
      }
      harness.engine.load(harness.item("b", pair.b), autoplay: true)
      harness.settle()

      XCTAssertEqual(session.calls.filter { $0 == "activate" }.count, activations, "disruption=\(disruption)")
      XCTAssertEqual(harness.status.entryId, "b", "disruption=\(disruption)")
      XCTAssertEqual(harness.status.state, .paused, "disruption=\(disruption)")
      XCTAssertEqual(harness.output.rate, 0, "disruption=\(disruption)")
      XCTAssertTrue(transitions(harness).contains("interrupted b"), "disruption=\(disruption)")

      harness.engine.holdAudioSession(false)
      harness.engine.interruptionEnded(shouldResume: true)
      harness.settle()
      if disruption == .activeCall {
        XCTAssertEqual(transitions(harness).last, "resumed b")
        harness.engine.holdAudioSession(true)
        harness.engine.play()
        harness.settle()
        XCTAssertEqual(harness.output.rate, 1)
      } else {
        XCTAssertFalse(transitions(harness).contains("resumed b"), "disruption=\(disruption)")
      }
    }
  }

  func testPairedInterruptionStillResumesCurrentEntryAfterReleasingHold() {
    let harness = Harness()
    harness.engine.holdAudioSession(true)
    harness.engine.load(harness.item("a", pair.a), autoplay: true)
    harness.settle()
    harness.engine.interruptionBegan()
    harness.engine.holdAudioSession(false)
    harness.settle()
    harness.engine.interruptionEnded(shouldResume: true)
    harness.settle()
    XCTAssertEqual(transitions(harness).last, "resumed a")
    harness.engine.holdAudioSession(true)
    harness.engine.play()
    harness.settle()
    XCTAssertEqual(harness.status.state, .playing)
    XCTAssertEqual(harness.output.rate, 1)
  }

  func testLosingTheOutputDuringPreparationPausesThePendingLoad() {
    let harness = Harness()
    harness.engine.holdAudioSession(true)
    harness.engine.routeChanged(airPlay: false, sampleRate: Fixtures.rate, change: .oldDeviceUnavailable)
    harness.engine.load(harness.item("a", pair.a), autoplay: true)
    harness.settle()
    XCTAssertEqual(harness.status.state, .paused)
    XCTAssertTrue(transitions(harness).contains("interrupted a"))
    XCTAssertEqual(harness.output.rate, 0)
  }

  func testFailedLoadCannotResumeAfterTheInterruptionEnds() {
    let harness = Harness()
    harness.factory.failing = [pair.a]
    harness.engine.holdAudioSession(true)
    harness.engine.interruptionBegan()
    harness.engine.load(harness.item("a", pair.a), autoplay: true)
    harness.settle()
    XCTAssertEqual(harness.status.state, .error)
    harness.engine.interruptionEnded(shouldResume: true)
    harness.settle()
    XCTAssertFalse(transitions(harness).contains("resumed a"))
  }

  func testManualPauseAndReplacementCancelTheResumeRequest() {
    for replace in [false, true] {
      let harness = Harness()
      harness.engine.load(harness.item("a", pair.a), autoplay: true)
      harness.settle()
      harness.engine.interruptionBegan()
      if replace { harness.engine.load(harness.item("b", pair.b), autoplay: false) }
      else { harness.engine.pause() }
      harness.engine.interruptionEnded(shouldResume: true)
      harness.settle()
      XCTAssertFalse(transitions(harness).contains { $0.hasPrefix("resumed") })
      XCTAssertEqual(harness.status.state, .paused)
      XCTAssertEqual(harness.output.rate, 0)
    }
  }

  func testResetInvalidatesBeforeReactivationOnlyWhenAudioIsWanted() {
    let harness = Harness()
    let session = Session()
    harness.engine.session = session
    harness.engine.mediaServicesReset()
    harness.settle()
    XCTAssertEqual(session.calls, ["invalidate"])
    harness.engine.load(harness.item("a", pair.a), autoplay: true)
    harness.settle()
    harness.run(seconds: 0.2)
    let position = harness.status.positionMs
    harness.engine.mediaServicesReset()
    harness.settle()
    XCTAssertEqual(session.calls.suffix(2), ["invalidate", "activate"])
    XCTAssertEqual(harness.status.positionMs, position)
    XCTAssertEqual(harness.output.rate, 1)
    harness.engine.interruptionBegan()
    harness.engine.mediaServicesReset()
    harness.settle()
    XCTAssertEqual(session.calls.last, "invalidate")
    XCTAssertEqual(harness.output.rate, 0)
  }
}

#if os(iOS)
extension AudioSessionTests {
  func testBluetoothHandoffKeepsTheCarPlayingButDisconnectingToSpeakerPauses() {
    for rate in [Fixtures.rate, 48_000] {
      let harness = Harness()
      let session = Session()
      harness.engine.session = session
      harness.engine.load(harness.item("a", pair.a), autoplay: true)
      harness.settle()
      harness.run(seconds: 0.2)
      let position = harness.status.positionMs
      // Bluetooth has gone away and the new receiver has none of its queued audio.
      harness.engine.queue.sync { harness.output.flush() }
      session.route.sampleRate = rate
      harness.engine.routeChanged(airPlay: false, sampleRate: rate,
                                  change: AudioSessionController.disconnectChange(outputs: [.carAudio]))
      harness.settle()
      XCTAssertEqual(harness.status.positionMs, position, accuracy: 0.1)
      harness.run(seconds: 0.2)
      XCTAssertEqual(harness.output.starved, 0)
      XCTAssertEqual(harness.status.positionMs, position + 200, accuracy: 1)
      XCTAssertFalse(transitions(harness).contains("interrupted a"))
      harness.engine.routeChanged(airPlay: false, sampleRate: rate,
                                  change: AudioSessionController.disconnectChange(outputs: [.builtInSpeaker]))
      harness.settle()
      XCTAssertEqual(harness.output.rate, 0)
      XCTAssertEqual(harness.status.state, .paused)
      XCTAssertTrue(transitions(harness).contains("interrupted a"))
    }
    XCTAssertEqual(AudioSessionController.disconnectChange(outputs: []), .oldDeviceUnavailable)
    XCTAssertEqual(AudioSessionController.disconnectChange(outputs: [.bluetoothA2DP]), .oldDeviceUnavailable)
  }

  func testResetNotificationReachesTheEngineQueueWithoutActivatingAnIdleSession() {
    let harness = Harness()
    let session = Session()
    harness.engine.session = session
    let controller = AudioSessionController(engine: harness.engine, log: { _ in })
    withExtendedLifetime(controller) {
      NotificationCenter.default.post(name: AVAudioSession.mediaServicesWereResetNotification,
                                      object: AVAudioSession.sharedInstance())
      harness.settle()
      XCTAssertEqual(session.calls, ["invalidate"])
      XCTAssertEqual(harness.output.rebuilt, 1)
      XCTAssertEqual(harness.output.rate, 0)
    }
  }
}
#endif
