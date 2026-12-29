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
