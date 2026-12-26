import UIKit
import XCTest
@testable import SquirmyPlaybackControls

@MainActor
final class PlaybackControlTests: XCTestCase {
  private let paused = PlaybackClock(positionMs: 1_001, at: 0, rate: 0, durationMs: 4_500)

  func testRunningClockUsesRateAndBounds() {
    let clock = PlaybackClock(positionMs: 1_000, at: 10_000, rate: 1.5, durationMs: 5_000)
    XCTAssertEqual(clock.position(at: 9_000), 1_000)
    XCTAssertEqual(clock.position(at: 11_000), 2_500)
    XCTAssertEqual(clock.fraction(at: 11_000), 0.5)
    XCTAssertEqual(clock.secondsUntil(4_000, from: 2_500), 1.002, accuracy: 0.0001)
    XCTAssertEqual(clock.position(at: 20_000), 5_000)
    XCTAssertEqual(clock.fraction(at: 20_000), 1)
    XCTAssertEqual(paused.position(at: 20_000), 1_001)
    XCTAssertFalse(paused.moving)
    let unknown = PlaybackClock(positionMs: -500, at: 0, rate: 1, durationMs: 0)
    XCTAssertEqual(unknown.position(at: 0), 0)
    XCTAssertEqual(unknown.position(at: 1_000), 500)
    XCTAssertEqual(unknown.fraction(at: 1_000), 0)
  }

  func testTimesRoundOppositeWaysAndUseMinuteTotals() {
    XCTAssertEqual(PlaybackClock.elapsedText(59_999), "0:59")
    XCTAssertEqual(PlaybackClock.remainingText(59_999, durationMs: 60_000), "−0:01")
    XCTAssertEqual(PlaybackClock.elapsedText(3_600_000), "60:00")
    XCTAssertEqual(PlaybackClock.remainingText(60_001, durationMs: 60_000), "−0:00")
    XCTAssertEqual(PlaybackClock.elapsedText(.nan), "0:00")
  }

  func testTimesInstallOnceAndStayAtTheirLeadingAndTrailingEdges() throws {
    let times = ScrubberTimesView()
    times.frame = CGRect(x: 0, y: 0, width: 312, height: 44)
    times.semanticContentAttribute = .forceLeftToRight
    times.clock = paused
    let labels = times.subviews.compactMap { $0 as? TimeText }
    XCTAssertEqual(labels.map(\.text), ["0:01", "−0:04"])
    let elapsed = try XCTUnwrap(labels.first)
    let remaining = try XCTUnwrap(labels.last)
    XCTAssertEqual(elapsed.frame.minX, 0)
    XCTAssertEqual(remaining.frame.maxX, 312, accuracy: 0.01)
    XCTAssertFalse(times.isUserInteractionEnabled)
    XCTAssertFalse(elapsed.isAccessibilityElement)
    times.semanticContentAttribute = .forceRightToLeft
    times.fontSize = 18
    XCTAssertEqual(elapsed.frame.maxX, 312, accuracy: 0.01)
    XCTAssertEqual(remaining.frame.minX, 0)
    times.activeColor = .white
    UIView.performWithoutAnimation { times.active = true }
    XCTAssertEqual(elapsed.textColor, .white)
    XCTAssertEqual(remaining.textColor, .white)
  }

  func testDragOverridesClockAndSpringsBackWithoutMovingTheClock() {
    let bar = SliderBarView()
    bar.frame = CGRect(x: 0, y: 0, width: 300, height: 44)
    bar.layoutIfNeeded()
    bar.clock = paused
    XCTAssertEqual(bar.slider.value, paused.fraction())
    XCTAssertEqual(bar.slider.trackRect(forBounds: bar.bounds), CGRect(x: 0, y: 19, width: 300, height: 6))
    XCTAssertFalse(bar.isUserInteractionEnabled)
    XCTAssertFalse(bar.slider.isAccessibilityElement)
    XCTAssertEqual(bar.accessibilityValue, paused.spokenPosition())
    UIView.performWithoutAnimation { bar.active = true }
    bar.held = 0.75
    bar.stretch = -7
    XCTAssertEqual(bar.slider.trackRect(forBounds: bar.bounds), CGRect(x: 0, y: 17, width: 300, height: 10))
    XCTAssertEqual(bar.slider.frame, CGRect(x: -7, y: 0, width: 307, height: 44))
    XCTAssertEqual(bar.slider.value, 0.75)
    bar.held = nil
    bar.stretch = 0
    XCTAssertEqual(bar.slider.value, paused.fraction())
    XCTAssertEqual(bar.slider.frame, bar.bounds)
    bar.clock = nil
    bar.value = 0.4
    XCTAssertEqual(bar.slider.value, 0.4)
  }

  func testTrackMirrorsItsFillAndRubberBand() {
    let slider = BarSlider()
    let bounds = CGRect(x: 0, y: 0, width: 320, height: 44)
    let track = slider.trackRect(forBounds: bounds)
    slider.semanticContentAttribute = .forceLeftToRight
    XCTAssertEqual(slider.thumbRect(forBounds: bounds, trackRect: track, value: 0.25).midX, 80)
    slider.semanticContentAttribute = .forceRightToLeft
    XCTAssertEqual(slider.thumbRect(forBounds: bounds, trackRect: track, value: 0.25).midX, 240)
    XCTAssertEqual(SliderTrack.rubberBand(-90), -SliderTrack.rubberBand(90))
    XCTAssertLessThan(SliderTrack.rubberBand(9_000), 14)
  }

  func testBreaksUseTheSameUncappedFontAndProtectExistingLines() throws {
    let font = LyricBreaks.lineFont(fontScale: Double(LyricBreaks.fontScale(for: .large)))
    let accessible = LyricBreaks.lineFont(fontScale: Double(LyricBreaks.fontScale(for: .accessibilityLarge)))
    XCTAssertGreaterThan(accessible.pointSize, font.pointSize)
    let text = "一二 三四 五六 七八"
    let width = font.pointSize * 6
    let offset = try XCTUnwrap(LyricBreaks.balanced(text, width: width, font: font).first)
    let index = String.Index(utf16Offset: offset, in: text)
    XCTAssertEqual(text[..<index].trimmingCharacters(in: .whitespaces), "一二 三四")
    XCTAssertEqual(text[index...].trimmingCharacters(in: .whitespaces), "五六 七八")
    XCTAssertTrue(LyricBreaks.balanced(text, width: width * 2, font: font).isEmpty)
    XCTAssertTrue(LyricBreaks.balanced(text, width: accessible.pointSize * 3, font: accessible).isEmpty)
    XCTAssertTrue(LyricBreaks.balanced("一二 三四\n五六 七八", width: width, font: font).isEmpty)
    XCTAssertTrue(LyricBreaks.balanced("AA BB CC DD", width: width, font: font).isEmpty)
  }
}
