import AVFoundation
import XCTest
@testable import SquirmyAudioCore

final class AirPlayTests: XCTestCase {
  private let rate = 8_000.0
  private let eq = EqualizerCurve(bandsDb: Array(repeating: 0, count: 10), preampDb: -6)
  private var directory: URL!

  override func setUpWithError() throws {
    directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
  }

  override func tearDownWithError() throws {
    try FileManager.default.removeItem(at: directory)
  }

  func testRouteChangesApplyRenderedAndDecodedLeads() throws {
    let harness = try start(airPlay: false)
    assertLead(harness, rendered: 0.4, decoded: 3)
    harness.engine.routeChanged(airPlay: true, sampleRate: rate)
    harness.settle()
    harness.settle()
    assertLead(harness, rendered: 10, decoded: 12)

    harness.engine.routeChanged(airPlay: false, sampleRate: rate)
    harness.settle()
    XCTAssertEqual(harness.output.queuedEnd - Int64(harness.output.currentFrame()), frames(0.4))
    harness.run(seconds: 20)
    assertLead(harness, rendered: 0.4, decoded: 3)
    XCTAssertEqual(harness.output.starved, 0)
  }

  func testAddingASpeakerPrerollsTheNewGroupFromThePlayhead() throws {
    let file = try makeFile("a", seconds: 36)
    let harness = Harness(rate: rate)
    harness.output.latency = Int(frames(2))
    harness.engine.routeChanged(airPlay: true, sampleRate: rate, latency: 2)
    harness.engine.load(harness.item("a", file), autoplay: false)
    harness.settle()
    harness.engine.play()
    harness.settle()
    advance(harness, by: 317)
    let position = harness.status.positionMs

    // The new group has none of the old receiver's lead. Only the session reports a
    // change: no renderer flush or format notification, and the same rate and latency.
    harness.engine.queue.sync {
      harness.output.flush()
      harness.output.hasSufficientMediaDataForReliablePlaybackStart = false
    }
    harness.engine.routeChanged(airPlay: true, sampleRate: rate, latency: 2, change: .outputsChanged)
    harness.settle()
    XCTAssertEqual(harness.status.positionMs, position)
    XCTAssertEqual(harness.status.state, .buffering)
    XCTAssertEqual(harness.output.rate, 0)
    assertLead(harness, rendered: 12, decoded: 12)

    harness.engine.queue.sync { harness.output.hasSufficientMediaDataForReliablePlaybackStart = true }
    harness.engine.tickNow()
    harness.run(seconds: 1)
    XCTAssertEqual(harness.output.rate, 1)
    XCTAssertEqual(harness.output.starved, 0)
    let heard = harness.output.heard
    XCTAssertEqual(heard.count, (317 + Int(frames(1))) * 2)
    XCTAssertTrue(heard.elementsEqual(decodeFile(file).prefix(heard.count)))
  }

  func testRemovingOneSpeakerKeepsPlayingButLosingTheLastOnePauses() throws {
    let harness = try start(airPlay: true)
    harness.engine.routeChanged(airPlay: true, sampleRate: rate, change: .oldDeviceUnavailable)
    harness.settle()
    XCTAssertEqual(harness.output.rate, 1)
    XCTAssertFalse(harness.events.contains { if case .interrupted = $0 { return true } else { return false } })

    harness.engine.routeChanged(airPlay: false, sampleRate: rate, change: .oldDeviceUnavailable)
    harness.settle()
    XCTAssertEqual(harness.status.state, .paused)
    XCTAssertEqual(harness.output.rate, 0)
  }

  func testAirPlayRefreshLeavesTheLeadAloneAndRegroupingRespectsPause() throws {
    let harness = try start(airPlay: true)
    let flushes = harness.output.fullFlushes
    harness.engine.routeChanged(airPlay: true, sampleRate: rate, latency: 2)
    harness.settle()
    XCTAssertEqual(harness.output.fullFlushes, flushes)

    harness.engine.pause()
    harness.engine.routeChanged(airPlay: true, sampleRate: rate, change: .outputsChanged)
    harness.settle()
    XCTAssertEqual(harness.status.state, .paused)
    XCTAssertEqual(harness.output.rate, 0)
  }

  func testSpeedChangesPreserveThePlayheadAndUseNormalSpeedOnAirPlay() throws {
    let harness = try start(airPlay: false)
    advance(harness, by: 1000)
    let position = harness.engine.status().positionMs
    harness.engine.setRate(2)
    harness.settle()
    XCTAssertEqual(harness.engine.status().positionMs, position)
    XCTAssertEqual(harness.output.rate, 2)
    assertLead(harness, rendered: 0.8, decoded: 6)

    harness.engine.routeChanged(airPlay: true, sampleRate: rate)
    harness.settle()
    XCTAssertTrue(harness.engine.status().airPlay)
    XCTAssertEqual(harness.output.rate, 1)
    XCTAssertEqual(harness.engine.status().positionMs, position)

    harness.engine.routeChanged(airPlay: false, sampleRate: rate)
    harness.settle()
    XCTAssertFalse(harness.engine.status().airPlay)
    XCTAssertEqual(harness.output.rate, 2)
    XCTAssertEqual(harness.engine.status().positionMs, position)
  }

  func testEditsFlushAheadOnlyOnAirPlay() throws {
    for airPlay in [false, true] {
      let harness = try start(airPlay: airPlay)
      let b = harness.item("b", try makeFile("b", seconds: 3))
      let c = harness.item("c", try makeFile("c", seconds: 3))
      advance(harness, by: 317)
      let flushes = harness.output.fullFlushes
      let cut = Int64(harness.output.currentFrame()) + frames(1.5)
      // Early in a 36 s track, only EQ changes the queued 10 s lead; preload and transition
      // edits leave it untouched so AirPlay never flushes when the next track is preloaded.
      for edit in [
        { harness.engine.setEqualizer(self.eq) },
        { harness.engine.preload(b) },
        { harness.engine.preload(c) },
        { harness.engine.preload(nil) },
        { harness.engine.setCrossfade(seconds: 3) },
        { harness.engine.setSmartTransitions(true) },
      ] {
        edit()
        harness.settle()
      }

      XCTAssertEqual(harness.output.partialFlushes, airPlay ? [cut] : [])
      XCTAssertEqual(harness.output.fullFlushes, flushes)
      XCTAssertEqual(harness.output.rate, 1)
      XCTAssertEqual(Int64(harness.output.currentFrame()), 317)
    }
  }

  func testTransitionEditsFlushAheadOnAirPlayOnlyWhenQueued() throws {
    let a = try makeFile("a", seconds: 5)
    let b = try makeFile("b", seconds: 6)
    let c = try makeFile("c", seconds: 6)
    let harness = try start(airPlay: true, file: a)
    advance(harness, by: 317)
    let cut = Int64(harness.output.currentFrame()) + frames(1.5)
    let flushes = harness.output.fullFlushes

    // With crossfade off, preloading b appends gaplessly after a's queued end without flushing.
    harness.engine.preload(harness.item("b", b))
    harness.settle()
    XCTAssertTrue(harness.output.partialFlushes.isEmpty)

    // Once b is queued in the lead, replacing it or changing the transition flushes ahead.
    harness.engine.preload(harness.item("c", c))
    harness.settle()
    harness.engine.setCrossfade(seconds: 2)
    harness.settle()
    harness.engine.setSmartTransitions(true)
    harness.settle()
    var albumNext = harness.item("c", c)
    albumNext.albumRun = true
    harness.engine.preload(albumNext)
    harness.settle()
    harness.engine.preload(nil)
    harness.settle()

    XCTAssertEqual(harness.output.partialFlushes, Array(repeating: cut, count: 5))
    XCTAssertEqual(harness.output.fullFlushes, flushes)
    XCTAssertEqual(harness.output.rate, 1)
  }

  func testPreloadingOnAirPlayWithRefusedPartialFlushDoesNotCutOut() throws {
    let a = try makeFile("a", seconds: 36)
    let b1 = try makeFile("b1", seconds: 6)
    let b2 = try makeFile("b2", seconds: 6)
    let harness = Harness(rate: rate)
    harness.output.latency = Int(frames(2.0))
    harness.output.acceptsPartialFlush = false
    harness.engine.routeChanged(airPlay: true, sampleRate: rate, latency: 2.0)
    harness.engine.load(harness.item("a", a), autoplay: false)
    harness.settle()
    harness.engine.play()
    harness.settle()
    harness.run(seconds: 0.5)
    let flushes = harness.output.fullFlushes

    // Simulate preloadNext resolving shortly after playback starts, then updating to a cached file URL.
    harness.engine.preload(harness.item("b", b1))
    harness.settle()
    harness.engine.preload(harness.item("b", b2))
    harness.settle()
    harness.run(seconds: 4.5)

    XCTAssertTrue(harness.output.partialFlushes.isEmpty)
    XCTAssertEqual(harness.output.fullFlushes, flushes)
    XCTAssertEqual(harness.output.rate, 1)
    XCTAssertEqual(harness.output.starved, 0)
    let decoded = decodeFile(a)
    let heard = harness.output.heard
    XCTAssertTrue(heard.elementsEqual(decoded.prefix(heard.count)))
  }

  func testAirPlayEditFlushIncludesRouteLatency() throws {
    let file = try makeFile("a", seconds: 36)
    let decoded = decodeFile(file)
    let harness = Harness(rate: rate)
    harness.output.latency = Int(frames(2.0))
    harness.engine.routeChanged(airPlay: true, sampleRate: rate, latency: 2.0)
    harness.engine.load(harness.item("a", file), autoplay: false)
    harness.settle()
    harness.engine.play()
    harness.settle()
    advance(harness, by: 317)

    harness.engine.setEqualizer(eq)
    harness.settle()
    XCTAssertEqual(harness.output.partialFlushes, [317 + frames(3.5)])

    harness.run(seconds: 4.5)
    let heard = harness.output.heard
    let cut = (317 + Int(frames(3.5))) * 2
    XCTAssertTrue(heard.prefix(cut).elementsEqual(decoded.prefix(cut)))
    let sample = Int(frames(4.2)) * 2
    XCTAssertEqual(heard[sample], decoded[sample] * db(-6), accuracy: 1e-6)
    XCTAssertEqual(harness.output.starved, 0)
  }

  func testPartialFlushKeepsStraddlingBufferAndRendersTheNewEQ() throws {
    let file = try makeFile("a", seconds: 36)
    let harness = try start(airPlay: true, file: file)
    let decoded = decodeFile(file)
    // The cut is inside a buffer. The renderer discards by buffer start timestamp.
    advance(harness, by: 317)
    harness.engine.setEqualizer(eq)
    harness.settle()
    harness.run(seconds: 2.5)
    let heard = harness.output.heard
    let cut = (317 + Int(frames(1.5))) * 2
    XCTAssertTrue(heard.prefix(cut).elementsEqual(decoded.prefix(cut)))
    let sample = Int(frames(2.2)) * 2
    XCTAssertEqual(heard[sample], decoded[sample] * db(-6), accuracy: 1e-6)
    XCTAssertEqual(harness.output.starved, 0)
  }

  func testRefusedPartialFlushRendersTheNewEQFromThePlayhead() throws {
    let file = try makeFile("a", seconds: 36)
    let harness = try start(airPlay: true, file: file)
    harness.output.acceptsPartialFlush = false
    advance(harness, by: 317)
    let flushes = harness.output.fullFlushes
    harness.engine.setEqualizer(eq)
    harness.settle()
    XCTAssertEqual(harness.output.partialFlushes, [317 + frames(1.5)])
    XCTAssertEqual(harness.output.fullFlushes, flushes + 1)
    XCTAssertEqual(harness.output.currentFrame(), 317)
    harness.run(seconds: 0.2)
    let sample = (317 + Int(frames(0.1))) * 2
    XCTAssertEqual(harness.output.heard[sample], decodeFile(file)[sample] * db(-6), accuracy: 1e-6)
    XCTAssertEqual(harness.output.starved, 0)
  }

  func testReplacingThePreloadReplansAnAirPlayCrossfade() throws {
    let a = try makeFile("a", seconds: 5)
    let b = try makeFile("b", seconds: 6)
    let c = try makeFile("c", seconds: 7)
    let harness = try start(airPlay: true, file: a)
    harness.engine.setCrossfade(seconds: 2)
    harness.engine.preload(harness.item("b", b))
    harness.settle()
    XCTAssertGreaterThan(harness.output.queuedEnd, frames(5))

    harness.engine.preload(harness.item("c", c))
    harness.engine.setCrossfade(seconds: 0)
    harness.settle()
    harness.run(seconds: 5.5)
    let boundary = Int(frames(5)) * 2
    XCTAssertTrue(harness.output.heard.prefix(boundary).elementsEqual(decodeFile(a)))
    XCTAssertTrue(harness.output.heard.dropFirst(boundary).elementsEqual(decodeFile(c).prefix(harness.output.heard.count - boundary)))
    XCTAssertEqual(harness.status.entryId, "c")
    XCTAssertEqual(harness.ended, ["a"])
    XCTAssertEqual(harness.output.starved, 0)
  }

  func testPendingPartialFlushSuspendsEnqueueingAndCanFinishAfterASeek() throws {
    let file = try makeFile("a", seconds: 36)
    let harness = try start(airPlay: true, file: file)
    harness.output.defersPartialFlush = true
    let beforeEdit = harness.output.queuedEnd
    harness.engine.setEqualizer(eq)
    harness.run(seconds: 0.5)
    XCTAssertEqual(harness.output.queuedEnd, beforeEdit)

    let flushes = harness.output.fullFlushes
    harness.engine.seek(toMs: 20_000)
    harness.settle()
    XCTAssertEqual(harness.output.fullFlushes, flushes + 1)
    harness.engine.queue.sync { harness.output.completePartialFlush() }
    XCTAssertEqual(harness.status.positionMs, 20_000)
    harness.run(seconds: 0.3)
    XCTAssertEqual(harness.status.positionMs, 20_300)
    XCTAssertEqual(harness.output.starved, 0)
  }

  func testAutomaticFlushUsesTheRouteHistoryAndSeeksOnlyOutsideIt() throws {
    for (airPlay, history) in [(false, 2.0), (true, 12.0)] {
      let file = try makeFile("a", seconds: 36)
      let decoded = decodeFile(file)
      let harness = try start(airPlay: airPlay, file: file)
      var seeks = 0
      harness.onEvent = { if case .log(let message) = $0, message.contains("outside PCM history") { seeks += 1 } }
      harness.run(seconds: 15)
      let playhead = Int64(harness.output.currentFrame())

      let retained = playhead - frames(history - 0.1) + 17
      systemFlush(harness, at: retained)
      advance(harness, by: 337)
      let index = Int(retained) * 2
      XCTAssertTrue(harness.output.heard.elementsEqual(decoded[index..<index + 674]))
      XCTAssertEqual(seeks, 0)

      // Place the clock back where it was before the rewind so the history can age out.
      harness.run(seconds: history)
      let outside = Int64(harness.output.currentFrame()) - frames(history + 2.5)
      systemFlush(harness, at: outside)
      harness.settle()
      advance(harness, by: 337)
      let start = Int(outside) * 2
      XCTAssertTrue(harness.output.heard.elementsEqual(decoded[start..<start + 674]))
      XCTAssertEqual(seeks, 1)
    }
  }

  func testOutputConfigurationFlushPreservesProcessedSamples() throws {
    let file = try makeFile("a", seconds: 36)
    let steady = try start(airPlay: true, file: file)
    let recovering = try start(airPlay: true, file: file)
    for harness in [steady, recovering] {
      harness.engine.setEqualizer(eq)
      harness.settle()
      harness.run(seconds: 2)
      advance(harness, by: 133)
    }
    let flushes = recovering.output.fullFlushes
    recovering.engine.queue.sync { recovering.output.onEvent?(.configurationChanged) }
    XCTAssertEqual(recovering.output.fullFlushes, flushes + 1)
    for harness in [steady, recovering] { harness.run(seconds: 1) }
    XCTAssertTrue(recovering.output.heard.elementsEqual(steady.output.heard))
    XCTAssertEqual(recovering.output.starved, 0)
  }

  func testOutputConfigurationReadsTheNewRouteAndSampleRate() throws {
    let harness = try start(airPlay: false)
    harness.run(seconds: 1)
    let previousPosition = harness.status.positionMs
    let session = Session(airPlay: true, sampleRate: 16_000)

    harness.engine.queue.sync {
      harness.engine.session = session
      harness.output.onEvent?(.configurationChanged)
    }
    harness.settle()
    XCTAssertEqual(harness.output.sampleRate, 16_000)
    XCTAssertEqual(harness.status.positionMs, previousPosition, accuracy: 0.001)
    XCTAssertEqual(harness.output.queuedEnd - Int64(harness.output.currentFrame()), 160_000)
    XCTAssertEqual(harness.output.rate, 1)
  }

  func testSeekWhileOpeningKeepsTheNewRouteSampleRate() throws {
    let file = try makeFile("a", seconds: 3)
    let harness = Harness(rate: rate)
    let gate = try GatedSource(url: file, allowed: 0)
    harness.factory.gates[file] = gate
    harness.engine.load(harness.item("a", file), autoplay: false)

    // Queue both seeks before the decoder can open. Only the last seek will run.
    harness.engine.routeChanged(airPlay: true, sampleRate: 16_000)
    harness.engine.seek(toMs: 1_000)
    harness.engine.tickNow()
    gate.allow(.max)
    harness.settle()
    harness.engine.play()
    harness.settle()
    harness.run(seconds: 2)

    XCTAssertEqual(harness.output.heard.count / 2, 32_000)
    XCTAssertEqual(harness.status.positionMs, 3_000)
    XCTAssertEqual(harness.ended, ["a"])
    XCTAssertEqual(harness.output.starved, 0)
  }

  func testAirPlayWaitsForPrerollWhileLocalPlaybackStartsImmediately() throws {
    for airPlay in [false, true] {
      let harness = try start(airPlay: airPlay, ready: false)
      XCTAssertEqual(harness.output.rate, airPlay ? 0 : 1)
      XCTAssertEqual(harness.status.state, airPlay ? .buffering : .playing)
      harness.engine.queue.sync { harness.output.hasSufficientMediaDataForReliablePlaybackStart = true }
      harness.engine.tickNow()
      XCTAssertEqual(harness.output.rate, 1)
      XCTAssertEqual(harness.status.state, .playing)
    }
  }

  func testAirPlayStartsWhenThePrerollDeadlineExpires() throws {
    var now = 0.0
    let harness = try start(airPlay: true, ready: false, now: { now })
    now = 2.99
    harness.engine.tickNow()
    XCTAssertEqual(harness.output.rate, 0)
    now = 3
    harness.engine.tickNow()
    XCTAssertEqual(harness.output.rate, 1)
    XCTAssertEqual(harness.status.state, .playing)
  }

  private func start(airPlay: Bool, file: URL? = nil, ready: Bool = true,
                     now: @escaping () -> TimeInterval = { 0 }) throws -> Harness {
    let harness = Harness(rate: rate, now: now)
    let file = try file ?? makeFile("a", seconds: 36)
    harness.output.hasSufficientMediaDataForReliablePlaybackStart = ready
    harness.engine.routeChanged(airPlay: airPlay, sampleRate: rate)
    harness.engine.load(harness.item("a", file), autoplay: false)
    harness.settle()
    harness.engine.play()
    harness.settle()
    return harness
  }

  private func assertLead(_ harness: Harness, rendered: Double, decoded: Double,
                          file: StaticString = #filePath, line: UInt = #line) {
    XCTAssertEqual(harness.output.queuedEnd - Int64(harness.output.currentFrame()), frames(rendered), file: file, line: line)
    let ahead = harness.engine.decodedAhead()
    XCTAssertGreaterThanOrEqual(ahead, frames(decoded) - frames(0.02), file: file, line: line)
    // A decoder works in blocks of 4,096 frames.
    XCTAssertLessThan(ahead, frames(decoded) + 4096, file: file, line: line)
  }

  private func frames(_ seconds: Double) -> Int64 { Int64((seconds * rate).rounded()) }

  private func advance(_ harness: Harness, by frames: Int) {
    harness.engine.queue.sync { harness.output.advance(frames) }
  }

  private func systemFlush(_ harness: Harness, at frame: Int64) {
    harness.engine.queue.sync {
      harness.output.resetHearing()
      harness.output.flush()
      harness.output.onEvent?(.flushedAutomatically(at: frame))
    }
  }

  private final class Session: EngineSession {
    let route: OutputRoute

    init(airPlay: Bool, sampleRate: Double) { route = OutputRoute(airPlay: airPlay, sampleRate: sampleRate) }
    func activate() -> Bool { true }
    func deactivate() {}
    func invalidateConfiguration() {}
  }

  private func makeFile(_ name: String, seconds: Double) throws -> URL {
    let url = directory.appendingPathComponent("\(name)-\(seconds).caf")
    if FileManager.default.fileExists(atPath: url.path) { return url }
    let format = AVAudioFormat(standardFormatWithSampleRate: rate, channels: 2)!
    let settings = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: rate, channels: 2, interleaved: true)!.settings
    let file = try AVAudioFile(forWriting: url, settings: settings)
    let count = AVAudioFrameCount(frames(seconds))
    let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: count)!
    buffer.frameLength = count
    let samples = sweep(rate: rate, seconds: seconds)
    for frame in 0..<Int(count) {
      buffer.floatChannelData![0][frame] = samples[frame * 2] * 0.001
      buffer.floatChannelData![1][frame] = samples[frame * 2 + 1] * 0.001
    }
    try file.write(from: buffer)
    return url
  }
}
