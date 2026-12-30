import XCTest
@testable import SquirmyAudioCore

final class EmptyPreloadTests: XCTestCase {
  func testFullyTrimmedPreloadIsDroppedAndAnExplicitLoadReportsTheFailure() {
    let harness = Harness()
    let url = Fixtures.pair("aac_256", "aac").b
    // The stream opens normally, but its priming consumes every decoded frame.
    let trim = Gapless(sampleRate: Fixtures.rate, primingFrames: 1_000_000, frames: 0)
    let empty = harness.item("empty", url, decoder: .stream, gapless: trim)
    harness.engine.load(harness.item("a", Fixtures.pair("flac", "flac").a), autoplay: true)
    harness.engine.preload(empty)
    harness.settle()
    harness.run(seconds: 2)
    XCTAssertEqual(harness.ended, ["a"])
    XCTAssertEqual(harness.status.state, .ended)
    XCTAssertFalse(harness.events.contains { if case .error = $0 { return true } else { return false } })
    harness.engine.load(empty, autoplay: true)
    harness.settle()
    XCTAssertEqual(harness.status.state, .error)
    XCTAssertEqual(harness.output.rate, 0)
    XCTAssertEqual(harness.events.compactMap { if case .error(let id, _) = $0 { return id } else { return nil } }, ["empty"])
  }
}
