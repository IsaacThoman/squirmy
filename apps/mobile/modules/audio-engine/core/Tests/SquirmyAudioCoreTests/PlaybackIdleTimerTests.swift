import XCTest
@testable import SquirmyAudioCore

final class PlaybackIdleTimerTests: XCTestCase {
  func testPlaybackFollowsFocusAndPause() {
    var timer = PlaybackIdleTimer()
    timer.playing = true
    XCTAssertNil(timer.update(currentlyDisabled: false))
    timer.active = true
    XCTAssertEqual(timer.update(currentlyDisabled: false), true)
    timer.active = false
    XCTAssertEqual(timer.update(currentlyDisabled: true), false)
    timer.active = true
    XCTAssertEqual(timer.update(currentlyDisabled: false), true)
    timer.playing = false
    XCTAssertEqual(timer.update(currentlyDisabled: true), false)
  }

  func testClosingVisualizerDoesNotReleasePlaybackOrViceVersa() {
    var timer = PlaybackIdleTimer()
    timer.active = true
    timer.visualizers = 1
    XCTAssertEqual(timer.update(currentlyDisabled: false), true)
    timer.playing = true
    timer.visualizers = 0
    XCTAssertNil(timer.update(currentlyDisabled: true))
    timer.visualizers = 1
    timer.playing = false
    XCTAssertNil(timer.update(currentlyDisabled: true))
    timer.visualizers = 0
    XCTAssertEqual(timer.update(currentlyDisabled: true), false)
  }

  func testPreservesExistingIdleTimerSetting() {
    var timer = PlaybackIdleTimer()
    timer.active = true
    timer.playing = true
    XCTAssertNil(timer.update(currentlyDisabled: true))
    timer.playing = false
    XCTAssertNil(timer.update(currentlyDisabled: true))
  }
}
