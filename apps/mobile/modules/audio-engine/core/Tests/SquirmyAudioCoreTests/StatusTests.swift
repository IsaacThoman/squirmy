import XCTest
@testable import SquirmyAudioCore

/// `status()` from another thread while the feed queue is busy, as JavaScript reads it.
final class StatusTests: XCTestCase {
  /// Holds the feed queue until `release`.
  private final class Hold {
    private let gate = DispatchSemaphore(value: 0)
    private let held = DispatchSemaphore(value: 0)

    init(_ engine: Engine) {
      engine.queue.async { [gate, held] in
        held.signal()
        gate.wait()
      }
      held.wait()
    }

    func release() { gate.signal() }
  }

  private func playing() -> Harness {
    let harness = Harness()
    let pair = Fixtures.pair("flac", "flac")
    harness.engine.load(harness.item("a", pair.a), autoplay: true)
    harness.engine.preload(harness.item("b", pair.b))
    harness.settle()
    harness.run(seconds: 0.5)
    XCTAssertEqual(harness.status.state, .playing)
    return harness
  }

  func testReadsTheClockWithoutWaitingForTheQueue() {
    let harness = playing()
    let before = harness.status
    let hold = Hold(harness.engine)
    defer { hold.release() }
    // The queue is held, so the clock moves here rather than on it.
    harness.output.advance(Int(Fixtures.rate / 10))
    let status = harness.status
    XCTAssertEqual(status.entryId, "a")
    XCTAssertEqual(status.state, .playing)
    XCTAssertEqual(status.positionMs - before.positionMs, 100, accuracy: 0.1)
  }

  func testShowsALoadAtOnceAndThenWhatTheQueueMadeOfIt() {
    let harness = playing()
    let hold = Hold(harness.engine)
    harness.engine.load(harness.item("c", Fixtures.pair("flac", "flac").a, startMs: 500), autoplay: true)
    harness.engine.setGain(0.5)
    harness.engine.preload(nil)
    XCTAssertEqual(harness.status, EngineStatus(entryId: "c", state: .loading, positionMs: 500, playing: true, airPlay: false))
    hold.release()
    harness.settle()
    harness.run(seconds: 0.2)
    let status = harness.status
    XCTAssertEqual(status.entryId, "c")
    XCTAssertEqual(status.state, .playing)
    XCTAssertGreaterThan(status.positionMs, 500)
  }

  func testWaitsForACommandThatChangesTheStatus() {
    let harness = playing()
    let hold = Hold(harness.engine)
    harness.engine.pause()
    DispatchQueue.global().asyncAfter(deadline: .now() + 0.05) { hold.release() }
    // Never the status from before the pause it was told.
    XCTAssertEqual(harness.status.state, .paused)
    XCTAssertFalse(harness.status.playing)
  }

  func testALoadNeedNotWaitForTheCommandsBeforeIt() {
    let harness = playing()
    let hold = Hold(harness.engine)
    defer { hold.release() }
    harness.engine.stop()
    harness.engine.holdAudioSession(true)
    harness.engine.load(harness.item("c", Fixtures.pair("flac", "flac").a, startMs: 250), autoplay: false)
    harness.engine.holdAudioSession(false)
    XCTAssertEqual(harness.status, EngineStatus(entryId: "c", state: .loading, positionMs: 250, playing: false, airPlay: false))
  }

  func testWaitsForACommandAfterALoad() {
    let harness = playing()
    let hold = Hold(harness.engine)
    harness.engine.load(harness.item("c", Fixtures.pair("flac", "flac").a), autoplay: true)
    harness.engine.stop()
    DispatchQueue.global().asyncAfter(deadline: .now() + 0.05) { hold.release() }
    XCTAssertEqual(harness.status.state, .idle)
  }
}
