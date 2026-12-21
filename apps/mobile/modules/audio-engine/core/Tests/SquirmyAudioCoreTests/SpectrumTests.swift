import XCTest
@testable import SquirmyAudioCore

/// What the playing bars hear, and how they move.
final class SpectrumTests: XCTestCase {
  private let rate = 48_000.0

  /// The meter after `samples` were queued from frame 0, its clock at `frame` and running.
  private func meter(_ samples: [Float], heardAt frame: Double) -> SpectrumMeter {
    let meter = SpectrumMeter()
    meter.analyze(samples[...], at: 0, sampleRate: rate)
    meter.setClock(frame: frame, rate: 1, sampleRate: rate, at: 100)
    return meter
  }

  func testEachBandHearsItsOwnNotes() {
    for (frequency, band) in [(70.0, 0), (180.0, 1), (400.0, 2), (1_000.0, 3), (3_000.0, 4), (8_000.0, 5)] {
      let levels = meter(tone(frequency, rate: rate, seconds: 1).map { $0 * db(-20) }, heardAt: 24_000).levels(at: 100)
      XCTAssertNotNil(levels, "\(frequency) Hz")
      guard let levels else { continue }
      let level = levels[band]
      // Through the Hann window a sine sums to 3/32 of its amplitude squared: -30.3 dB at -20 dBFS.
      XCTAssertEqual(level, -30.3, accuracy: 0.5, "\(frequency) Hz")
      for other in levels.indices where other != band && abs(other - band) > 1 {
        XCTAssertLessThan(levels[other], level - 40, "\(frequency) Hz in band \(other)")
      }
    }
  }

  func testFollowsTheClock() {
    // A second of bass, then a second of treble.
    let samples = tone(70, rate: rate, seconds: 1) + tone(8_000, rate: rate, seconds: 1)
    let meter = meter(samples, heardAt: 12_000)
    XCTAssertEqual(meter.levels(at: 100).map { $0[0] > $0[5] }, true)
    // Running on, it hears the treble 1.5 s on.
    XCTAssertEqual(meter.levels(at: 101.5).map { $0[5] > $0[0] }, true)
    // Stopped, it hears nothing.
    meter.setClock(frame: 12_000, rate: 0, sampleRate: rate, at: 100)
    XCTAssertNil(meter.levels(at: 100))
  }

  func testHearsNothingBeforeItsFirstStepOrPastWhatWasQueued() {
    let samples = tone(70, rate: rate, seconds: 1)
    XCTAssertNil(meter(samples, heardAt: 1_000).levels(at: 100))
    XCTAssertNil(meter(samples, heardAt: 60_000).levels(at: 100))
  }

  func testAFlushDropsWhatWasMeasuredAfterIt() {
    let meter = SpectrumMeter()
    meter.analyze(tone(70, rate: rate, seconds: 2)[...], at: 0, sampleRate: rate)
    // The output was flushed at 1 s and the treble queued there instead.
    meter.analyze(tone(8_000, rate: rate, seconds: 1)[...], at: 48_000, sampleRate: rate)
    meter.setClock(frame: 72_000, rate: 1, sampleRate: rate, at: 0)
    XCTAssertEqual(meter.levels(at: 0).map { $0[5] > $0[0] }, true)
    meter.setClock(frame: 24_000, rate: 1, sampleRate: rate, at: 0)
    XCTAssertEqual(meter.levels(at: 0).map { $0[0] > $0[5] }, true)
    meter.reset()
    XCTAssertNil(meter.levels(at: 0))
  }

  func testTheEngineFeedsItWhatPlaysOnItsClock() {
    let spectrum = SpectrumMeter()
    let harness = Harness(spectrum: spectrum, now: { 0 })
    harness.engine.load(harness.item("a", Fixtures.pair("flac", "flac").a), autoplay: true)
    harness.settle()
    harness.run(seconds: 0.5)
    XCTAssertEqual(harness.status.state, .playing)
    let levels = spectrum.levels(at: 0)
    XCTAssertNotNil(levels)
    // The fixture is a sweep at -40 dBFS, which the band it is in hears at about -50 dB.
    XCTAssertGreaterThan(levels?.max() ?? -.infinity, -60)
    harness.engine.pause()
    harness.settle()
    XCTAssertNil(spectrum.levels(at: 0))
  }

  func testVisualizerUsesTheHeardStereoAndOnlyWhileRequested() throws {
    let meter = SpectrumMeter(requireObserver: true)
    meter.beginObserving()
    meter.analyze(tone(70, rate: rate, seconds: 1)[...], at: 0, sampleRate: rate)
    meter.setClock(frame: 24_000, rate: 1, sampleRate: rate, at: 0)
    XCTAssertNil(meter.visualizerFrame(at: 0))

    meter.beginObserving(visualizer: true)
    var audio = tone(70, rate: rate, seconds: 1) + tone(8_000, rate: rate, seconds: 1)
    for i in stride(from: 1, to: audio.count, by: 2) { audio[i] = 0 }
    meter.analyze(audio[...], at: 48_000, sampleRate: rate)
    let bass = try XCTUnwrap(meter.visualizerFrame(at: 1))
    let treble = try XCTUnwrap(meter.visualizerFrame(at: 2))
    XCTAssertGreaterThan(bass.bass, bass.high)
    XCTAssertLessThan(treble.bass, treble.high)
    XCTAssertLessThan(bass.centroid, treble.centroid)
    XCTAssertEqual(treble.bands.count, 64)
    XCTAssertGreaterThan(treble.leftRms, 0)
    XCTAssertEqual(treble.rightRms, 0)
    XCTAssertEqual(treble.width, sqrt(0.5), accuracy: 0.001)
    let remote = try XCTUnwrap(VisualizerFrame(remote: treble.summary))
    XCTAssertEqual(treble.summary.count, 40)
    XCTAssertEqual(remote.bands[60], remote.bands[61])
    XCTAssertEqual(remote.width, treble.width)
    XCTAssertNil(VisualizerFrame(remote: [0]))
    XCTAssertNil(VisualizerFrame(remote: Array(repeating: .nan, count: 40)))
    meter.endObserving(visualizer: true)
    XCTAssertNil(meter.visualizerFrame(at: 1))
    XCTAssertNotNil(meter.levels(at: 1))
  }

  func testVisualizerOnlyCombinesAdjacentBandsForRemoteListeners() throws {
    var local = VisualizerFrame()
    local.bands[0] = 0.7
    local.bands[1] = 0.2
    local.bands[62] = 0.3
    local.bands[63] = 0.9
    let remote = try XCTUnwrap(VisualizerFrame(remote: local.summary))
    XCTAssertEqual(Array(remote.bands.prefix(2)), [0.7, 0.7])
    XCTAssertEqual(Array(remote.bands.suffix(2)), [0.9, 0.9])
    XCTAssertEqual(local.bands[1], 0.2)
    XCTAssertEqual(local.bands[62], 0.3)
  }

  func testVisualizerEasesOnlyContinuousAudio() {
    var previous = [Float](repeating: 0, count: 288)
    previous[7] = 2
    previous[29] = 1
    previous[26] = 1
    previous[95] = 1
    var u = [Float](repeating: 1, count: 288)
    u[2] = 0.05
    u[26] = 0
    u[95] = 0
    let raw = u
    smoothVisualizerAudio(&u, previous: previous)
    XCTAssertEqual(u[20], 0.864665, accuracy: 0.00001)
    XCTAssertEqual(u[26], 0.659241, accuracy: 0.00001)
    XCTAssertEqual(u[7], 2.054042, accuracy: 0.00001)
    XCTAssertEqual(u[32], 0.984496, accuracy: 0.00001)
    XCTAssertEqual(u[95], 0.555306, accuracy: 0.00001)
    XCTAssertEqual(u[96], 0.437799, accuracy: 0.00001)
    XCTAssertEqual(u[160], 0.111556, accuracy: 0.00001)
    XCTAssertEqual(u[224], 0.015256, accuracy: 0.00001)
    XCTAssertEqual(u[27...31], raw[27...31])

    // The next frame uses the last displayed trails, regardless of scratch contents.
    var next = raw
    next[2] = 0.1
    next[32] = 0
    smoothVisualizerAudio(&next, previous: u)
    XCTAssertEqual(next[224], 0.041482, accuracy: 0.00001)
  }

  func testVisualizerKeepsMotionButRefreshesLevelsWhenRedrawnAtTheSamePosition() {
    var previous = [Float](repeating: 0, count: 288)
    previous[2] = 15
    previous[7] = 4.25
    previous[29] = 2
    var u = previous
    u[3] = 1
    u[7] = 0
    u[32] = 0.7
    smoothVisualizerAudio(&u, previous: previous)
    XCTAssertEqual(u[7], previous[7])
    for row in 0...3 { XCTAssertEqual(u[32 + 64 * row], 0.7) }
  }

  func testVisualizerSeedsEveryTrailOnFirstFrameLiquidSwitchAndSeek() {
    let cases: [(Float?, Float, Float)] = [
      (nil, 1, 0.05), (0, 0, 0.05), (1, 2, 0.05), (1, 2, 0), (0, 0, 0), (1, 1, -0.1), (1, 1, 0.3)
    ]
    for (lastScene, scene, dt) in cases {
      var previous = [Float](repeating: 0, count: 288)
      previous[7] = 2
      previous[29] = lastScene ?? 1
      var u = [Float](repeating: 0, count: 288)
      u[29] = scene
      u[2] = dt
      u[20] = 1
      for i in 0..<64 { u[32 + i] = Float(i) / 64 }
      smoothVisualizerAudio(&u, previous: lastScene == nil ? nil : previous)
      XCTAssertEqual(u[7], 0)
      XCTAssertEqual(u[20], 1)
      for row in 1...3 {
        let start = 32 + row * 64
        XCTAssertEqual(u[start..<(start + 64)], u[32..<96])
      }
    }
  }

  // MARK: - Motion, as the web app's tests

  private func run(_ motion: inout PlayingBarsMotion, _ levelsDb: [Float], seconds: Double) -> [Float] {
    for _ in 0..<Int(seconds * 60) { motion.step(.audio(levelsDb), seconds: 1.0 / 60) }
    return motion.levels.map { ($0 * 100).rounded() / 100 }
  }

  func testSilenceIsDots() {
    var motion = PlayingBarsMotion()
    XCTAssertEqual(run(&motion, Array(repeating: -140, count: 6), seconds: 1), Array(repeating: 0, count: 6))
  }

  func testSpansTheTwentyFourDecibelsBelowTheLoudestBandWhateverTheVolume() {
    let loud: [Float] = [-10, -18, -140, -140, -140, -140]
    var motion = PlayingBarsMotion()
    XCTAssertEqual(Array(run(&motion, loud, seconds: 1).prefix(3)), [1, 0.63, 0])
    var quiet = PlayingBarsMotion()
    XCTAssertEqual(Array(run(&quiet, loud.map { $0 - 30 }, seconds: 1).prefix(3)), [1, 0.63, 0])
  }

  func testSettlesToItsRestingHeightsAndStops() {
    var motion = PlayingBarsMotion()
    _ = run(&motion, Array(repeating: -10, count: 6), seconds: 0.5)
    var moving = true
    for _ in 0..<120 where moving { moving = motion.step(.rest, seconds: 1.0 / 60) }
    XCTAssertFalse(moving)
    XCTAssertEqual(motion.levels, PlayingBarsMotion.resting)
  }

  func testMakesUpABeatBetweenDotAndFullHeight() {
    let levels = PlayingBarsMotion.synthetic(12.3)
    XCTAssertEqual(levels.count, 6)
    XCTAssertTrue(levels.allSatisfy { (0...1).contains($0) })
  }

  func testRingBufferWrapsCleanlyPastCapacityAndTruncatesOnFlush() {
    let meter = SpectrumMeter()
    // Feed 1,200 hops (> 1,024 capacity): first 1,100 hops of bass, then 100 hops of treble.
    let bassChunk = tone(70, rate: rate, seconds: Double(SpectrumMeter.hop) / rate)
    let trebleChunk = tone(8_000, rate: rate, seconds: Double(SpectrumMeter.hop) / rate)
    var frame: Int64 = 0
    for step in 0..<1_200 {
      let chunk = step < 1_100 ? bassChunk : trebleChunk
      meter.analyze(chunk[...], at: frame, sampleRate: rate)
      frame += Int64(SpectrumMeter.hop)
    }
    // Oldest frames were overwritten by the circular ring buffer.
    meter.setClock(frame: Double(SpectrumMeter.hop * 50), rate: 1, sampleRate: rate, at: 0)
    XCTAssertNil(meter.levels(at: 0))
    // Retained bass region before treble starts.
    meter.setClock(frame: Double(SpectrumMeter.hop * 1_050), rate: 1, sampleRate: rate, at: 0)
    XCTAssertEqual(meter.levels(at: 0).map { $0[0] > $0[5] }, true)
    // Latest treble region after wraparound.
    meter.setClock(frame: Double(SpectrumMeter.hop * 1_180), rate: 1, sampleRate: rate, at: 0)
    XCTAssertEqual(meter.levels(at: 0).map { $0[5] > $0[0] }, true)

    // Flush truncation while wrapped: replace from hop 1,100 onward with bass again.
    let cut = Int64(SpectrumMeter.hop * 1_100)
    var replaceFrame = cut
    for _ in 0..<10 {
      meter.analyze(bassChunk[...], at: replaceFrame, sampleRate: rate)
      replaceFrame += Int64(SpectrumMeter.hop)
    }
    meter.setClock(frame: Double(cut + Int64(SpectrumMeter.hop * 6)), rate: 1, sampleRate: rate, at: 0)
    XCTAssertEqual(meter.levels(at: 0).map { $0[0] > $0[5] }, true)
    // Future frames past the replaced region were dropped by the flush.
    meter.setClock(frame: Double(SpectrumMeter.hop * 1_180), rate: 1, sampleRate: rate, at: 0)
    XCTAssertNil(meter.levels(at: 0))
  }

  func testObserverGatingSkipsAnalysisWithoutObserversAndResumesWhenObserved() {
    let meter = SpectrumMeter(requireObserver: true)
    let bass = tone(70, rate: rate, seconds: 1)
    let treble = tone(8_000, rate: rate, seconds: 1)

    // No observers: analysis is skipped and levels stay nil.
    meter.analyze(bass[...], at: 0, sampleRate: rate)
    meter.setClock(frame: 24_000, rate: 1, sampleRate: rate, at: 100)
    XCTAssertNil(meter.levels(at: 100))

    // First observer attaches: subsequent analysis populates levels.
    meter.beginObserving()
    meter.analyze(bass[...], at: 48_000, sampleRate: rate)
    meter.setClock(frame: 72_000, rate: 1, sampleRate: rate, at: 100)
    XCTAssertEqual(meter.levels(at: 100).map { $0[0] > $0[5] }, true)

    // Multiple observers: detaching one leaves analysis active.
    meter.beginObserving()
    meter.endObserving()
    meter.analyze(treble[...], at: 96_000, sampleRate: rate)
    meter.setClock(frame: 120_000, rate: 1, sampleRate: rate, at: 100)
    XCTAssertEqual(meter.levels(at: 100).map { $0[5] > $0[0] }, true)

    // Last observer detaches (plus a defensive extra decrement): clears buffered levels and skips analysis.
    meter.endObserving()
    meter.endObserving()
    XCTAssertNil(meter.levels(at: 100))
    meter.analyze(bass[...], at: 144_000, sampleRate: rate)
    meter.setClock(frame: 168_000, rate: 1, sampleRate: rate, at: 100)
    XCTAssertNil(meter.levels(at: 100))

    // Re-attaching resumes cleanly without stale pending samples.
    meter.beginObserving()
    meter.analyze(bass[...], at: 192_000, sampleRate: rate)
    meter.setClock(frame: 216_000, rate: 1, sampleRate: rate, at: 100)
    XCTAssertEqual(meter.levels(at: 100).map { $0[0] > $0[5] }, true)
  }
}
