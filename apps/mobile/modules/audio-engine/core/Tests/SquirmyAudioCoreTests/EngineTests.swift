import AVFoundation
import XCTest
@testable import SquirmyAudioCore

/// The engine on a fake output: what reaches the output, and when it says what.
final class EngineTests: XCTestCase {
  private let split = Fixtures.splitFrame

  /// Two consecutive files, loaded paused, then played through to the end.
  private func playPair(_ encoding: String, _ ext: String, rate: Double = Fixtures.rate) -> (Harness, a: [Float], b: [Float]) {
    let harness = Harness(rate: rate)
    let pair = Fixtures.pair(encoding, ext)
    harness.engine.load(harness.item("a", pair.a), autoplay: false)
    harness.engine.preload(harness.item("b", pair.b))
    harness.settle()
    XCTAssertEqual(harness.status.state, .paused)
    harness.engine.play()
    harness.settle()
    harness.run(seconds: 3.4)
    return (harness, decodeFile(pair.a), decodeFile(pair.b))
  }

  func testWhatReachesTheOutputForTwoLosslessItemsIsTheOriginal() {
    for (encoding, ext) in [("flac", "flac"), ("alac", "m4a")] {
      let (harness, _, _) = playPair(encoding, ext)
      XCTAssertEqual(harness.output.heardFrom, 0)
      XCTAssertGreaterThanOrEqual(harness.output.heard.count, Fixtures.reference.count, encoding)
      XCTAssertEqual(Array(harness.output.heard.prefix(Fixtures.reference.count)), Fixtures.reference, "\(encoding): the output is not the uncut original")
      XCTAssertEqual(harness.ended, ["a", "b"], encoding)
      XCTAssertEqual(harness.status.state, .ended)
      XCTAssertEqual(harness.output.starved, harness.output.heard.isEmpty ? 0 : harness.output.starved)
    }
  }

  func testLossyItemsAreQueuedBackToBackWithNothingAddedOrLost() {
    for (encoding, ext) in [("aac", "m4a"), ("mp3", "mp3"), ("opus", "opus")] {
      let rate = encoding == "opus" ? 48_000.0 : Fixtures.rate
      let (harness, a, b) = playPair(encoding, ext, rate: rate)
      let heard = harness.output.heard.prefix(a.count + b.count)
      XCTAssertEqual(heard.count, a.count + b.count, encoding)
      // A frame added or lost would shift the sweep by far more than Apple's decoders vary
      // from one run to the next (a few 1e-9).
      XCTAssertLessThan(maxDifference(heard, (a + b)[0...]), 1e-6, "\(encoding): the output is not the two decoded halves back to back")
      XCTAssertEqual(harness.ended, ["a", "b"], encoding)
    }
  }

  func testResampledItemsMeetWithinASample() {
    // 44.1 kHz files on a 48 kHz output, as on an iPhone.
    let (harness, _, _) = playPair("flac", "flac", rate: 48_000)
    let reference = resampled(Fixtures.reference, to: 48_000)
    let heard = harness.output.heard
    let split48k = Int((Double(split) * 48_000 / Fixtures.rate).rounded())
    let left = channel(heard, 0)
    let reference48k = channel(reference, 0)
    // Where the second item's start is heard, against where it is in the resampled original.
    let lag = bestLag(left, reference48k, refStart: split48k + 4096, start: split48k + 4096, maxLag: 200)
    XCTAssertLessThanOrEqual(abs(lag), 1)
    XCTAssertLessThan(maxDifference(heard[0..<(split48k - 64) * 2], reference[0..<(split48k - 64) * 2]), 1e-4)
  }

  func testEmitsEndedOnlyOnceTheNextItemIsHeard() {
    let harness = Harness()
    let pair = Fixtures.pair("flac", "flac")
    var heardAtEnded: Int?
    harness.engine.load(harness.item("a", pair.a), autoplay: true)
    harness.engine.preload(harness.item("b", pair.b))
    harness.settle()
    harness.onEvent = { event in
      if case .ended("a") = event { heardAtEnded = harness.output.heard.count / 2 }
    }
    harness.run(seconds: 2)
    let boundary = start(of: decodeFile(pair.a), in: harness.output.heard)! + split
    let endedAt = try! XCTUnwrap(heardAtEnded)
    // Within one 20 ms step after the boundary.
    XCTAssertGreaterThanOrEqual(endedAt, boundary)
    XCTAssertLessThan(endedAt - boundary, Int(Fixtures.rate * 0.021))
    // When `ended` goes out, the status is the next entry's already.
    let afterEnded = harness.events.drop { if case .ended = $0 { return false } else { return true } }.dropFirst().first
    guard case .status(let status)? = afterEnded else { return XCTFail("no status after ended") }
    XCTAssertEqual(status.entryId, "b")
    XCTAssertEqual(status.state, .playing)
    XCTAssertLessThan(status.positionMs, 25)
  }

  func testTheLeadNeverRunsOutInAMinuteOfTracks() {
    // Twenty-two items, 66 s, each one preloaded as the one before starts, as SessionClient does.
    let harness = Harness()
    let pair = Fixtures.pair("flac", "flac")
    let urls = (0..<22).map { $0 % 2 == 0 ? pair.a : pair.b }
    var preloaded = 1
    harness.engine.load(harness.item("0", urls[0]), autoplay: true)
    harness.engine.preload(harness.item("1", urls[1]))
    harness.onEvent = { event in
      guard case .ended = event, preloaded + 1 < urls.count else { return }
      preloaded += 1
      harness.engine.preload(harness.item("\(preloaded)", urls[preloaded]))
    }
    harness.settle()
    var leastLead = Int64.max
    var starvedBeforeTheLast = 0
    harness.run(seconds: 66.5) {
      // Until the last item: after it nothing follows, and the lead runs down to its end.
      guard harness.status.state == .playing, harness.status.entryId != "21" else { return }
      harness.engine.queue.sync {
        leastLead = min(leastLead, harness.output.queuedEnd - Int64(harness.output.currentFrame()))
        starvedBeforeTheLast = harness.output.starved
      }
    }
    XCTAssertEqual(harness.ended.count, 22)
    XCTAssertEqual(starvedBeforeTheLast, 0, "the clock ran over frames that were not queued")
    XCTAssertGreaterThan(leastLead, Int64(Fixtures.rate * 0.3))
    let expected = (0..<11).flatMap { _ in Fixtures.reference }
    let first = start(of: Fixtures.reference, in: harness.output.heard)!
    let heard = harness.output.heard[(first * 2)...]
    XCTAssertEqual(heard.count, expected.count)
    XCTAssertTrue(heard.elementsEqual(expected), "the output is not the items back to back")
  }

  func testAStarvedSourceStopsTheClockAndPlaysOnFromTheSamePlace() throws {
    let harness = Harness()
    let url = Fixtures.pair("flac", "flac").b
    let size = try FileByteSource(url: url).length()
    // The start, and the end, which Apple's FLAC reader looks at when it opens the file.
    let gate = try GatedSource(url: url, allowed: size - 12 * 1024, tail: 16 * 1024)
    harness.factory.gates[url] = gate
    harness.engine.load(harness.item("b", url), autoplay: true)
    var buffered: EngineStatus?
    var waited = 0
    // The decoder blocks on the gate, so wait for it to be stuck rather than settled.
    harness.run(seconds: 1.6, decoders: false) {
      let deadline = Date().addingTimeInterval(1)
      while !gate.isWaiting && Date() < deadline { usleep(500) }
      let status = harness.status
      if status.state == .buffering {
        if buffered == nil { buffered = status }
        waited += 1
      }
    }
    let stopped = try XCTUnwrap(buffered, "never buffered")
    XCTAssertGreaterThan(waited, 10)
    XCTAssertEqual(harness.status.positionMs, stopped.positionMs, accuracy: 0.001, "the position moved while buffering")
    XCTAssertEqual(harness.output.starved, 0, "the clock ran dry before it was stopped")
    gate.allow(size)
    harness.settle()
    harness.run(seconds: 2.5)
    XCTAssertEqual(harness.ended, ["b"])
    // Nothing skipped and nothing repeated across the stall.
    let whole = decodeFile(url)
    let first = start(of: whole, in: harness.output.heard)!
    XCTAssertTrue(harness.output.heard[(first * 2)...].elementsEqual(whole), "the output skipped or repeated across the stall")
    let states = harness.events.compactMap { if case .status(let status) = $0 { return status.state } else { return nil } }
    XCTAssertEqual(states, [.loading, .playing, .buffering, .playing, .ended])
  }

  func testLoadingAtTheLastFrameFinishesOrWaitsForPlay() {
    // A transfer can arrive with the session clock already capped at the track's duration.
    let url = Fixtures.url("ref.flac")
    let duration = Double(Fixtures.reference.count / 2) * 1000 / Fixtures.rate
    for autoplay in [true, false] {
      let harness = Harness()
      harness.engine.load(harness.item("a", url, startMs: duration), autoplay: autoplay)
      harness.settle()
      harness.run(seconds: 0.5)
      XCTAssertEqual(harness.status.state, autoplay ? .ended : .paused)
      XCTAssertEqual(harness.status.positionMs, duration, accuracy: 0.01)
      XCTAssertEqual(harness.output.rate, 0)
      XCTAssertEqual(harness.ended, autoplay ? ["a"] : [])
      if !autoplay {
        harness.engine.play()
        harness.run(seconds: 0.5)
        XCTAssertEqual(harness.ended, ["a"])
        XCTAssertEqual(harness.status.state, .ended)
      }
    }
  }

  func testSeeksLandWithAStatusAndPlayFromThere() {
    let harness = Harness(fadeIn: 0.005)
    let url = Fixtures.pair("flac", "flac").b
    harness.engine.load(harness.item("b", url, startMs: 500), autoplay: false)
    harness.settle()
    XCTAssertEqual(harness.status.positionMs, 500, accuracy: 0.05)
    harness.clearEvents()
    harness.engine.seek(toMs: 1000)
    harness.settle()
    guard case .status(let landed)? = harness.events.last else { return XCTFail("no status for the seek") }
    XCTAssertEqual(landed.positionMs, 1000, accuracy: 0.05)
    XCTAssertEqual(landed.state, .paused)
    harness.engine.play()
    harness.settle()
    harness.run(seconds: 0.2)
    let whole = decodeFile(url)
    let from = 44_100 * 2
    let fade = 300 * 2
    // A 5 ms fade-in, then the item from the seek's frame.
    XCTAssertLessThan(abs(harness.output.heard[0]), 1e-6)
    XCTAssertEqual(Array(harness.output.heard[fade..<fade + 4000]), Array(whole[from + fade..<from + fade + 4000]))
    XCTAssertEqual(harness.status.positionMs, 1200, accuracy: 25)
  }

  func testSkippingFlushesTheAirPlayLeadAndFadesIntoThePreloadedEntry() throws {
    let harness = Harness(fadeIn: 0.005)
    let pair = Fixtures.pair("flac", "flac")
    harness.engine.routeChanged(airPlay: true, sampleRate: Fixtures.rate)
    harness.engine.load(harness.item("a", pair.a), autoplay: false)
    harness.engine.preload(harness.item("b", pair.b))
    harness.settle()
    harness.engine.play()
    harness.settle()
    XCTAssertGreaterThan(harness.output.queuedEnd, Int64(split), "the old lead already contains the next entry")
    let first = decodeFile(pair.a)
    let cut = advanceToCut(harness, first)

    harness.engine.load(harness.item("b", pair.b), autoplay: true)
    harness.settle()
    XCTAssertEqual(harness.status.entryId, "b")
    XCTAssertEqual(harness.status.positionMs, 0)
    try checkTransition(harness, at: cut, incoming: decodeFile(pair.b), from: 0)
  }

  func testPlayingSeekFlushesAndStartsWithTheFiveMillisecondFadeIn() throws {
    let harness = Harness(fadeIn: 0.005)
    let url = Fixtures.pair("flac", "flac").a
    harness.engine.load(harness.item("a", url), autoplay: false)
    harness.settle()
    harness.engine.play()
    harness.settle()
    let whole = decodeFile(url)
    let cut = advanceToCut(harness, whole)

    harness.engine.seek(toMs: 1000)
    harness.settle()
    XCTAssertEqual(harness.status.positionMs, 1000)
    harness.engine.queue.sync {
      harness.output.advance(150)
      harness.output.flush()
      harness.output.onEvent?(.flushedAutomatically(at: Int64(cut + 150)))
    }
    try checkTransition(harness, at: cut, incoming: whole, from: 44_100)
  }

  func testStopFlushesAndStopsTheClockImmediately() {
    let harness = Harness()
    let url = Fixtures.pair("flac", "flac").a
    harness.engine.load(harness.item("a", url), autoplay: false)
    harness.settle()
    harness.engine.play()
    harness.settle()
    let cut = advanceToCut(harness, decodeFile(url))
    harness.engine.stop()
    harness.engine.tickNow()
    XCTAssertEqual(harness.status.state, .idle)
    XCTAssertEqual(harness.output.rate, 0)
    XCTAssertEqual(harness.output.queuedEnd, Int64(cut))
    XCTAssertEqual(harness.output.heard.count, cut * 2)
    XCTAssertEqual(harness.output.starved, 0)
    XCTAssertTrue(harness.ended.isEmpty)
  }

  func testPausedReplacementFlushesWithoutReplayingOutgoingAudio() {
    let harness = Harness(fadeIn: 0.005)
    let pair = Fixtures.pair("flac", "flac")
    harness.engine.load(harness.item("a", pair.a), autoplay: false)
    harness.engine.preload(harness.item("b", pair.b))
    harness.settle()
    harness.engine.play()
    harness.settle()
    let cut = advanceToCut(harness, decodeFile(pair.a))
    harness.engine.load(harness.item("b", pair.b), autoplay: false)
    harness.settle()
    XCTAssertEqual(harness.output.heard.count, cut * 2)
    XCTAssertEqual(harness.output.rate, 0)
    XCTAssertEqual(harness.status.state, .paused)
    XCTAssertEqual(harness.status.positionMs, 0)
    harness.engine.play()
    harness.engine.tickNow()
    harness.engine.queue.sync { harness.output.advance(222) }
    XCTAssertEqual(Array(harness.output.heard.suffix(2)), Array(decodeFile(pair.b)[442..<444]))
  }

  /// Switching from a playing track to a track that is still loading on a latent route
  /// (such as Bluetooth) must not re-enqueue any outgoing PCM after `flush()`: only digital
  /// silence may queue while loading, followed by the new track's fade-in from zero.
  func testSwitchingToLoadingTrackOnLatentRouteDoesNotReplayOutgoingAudio() throws {
    let pair = Fixtures.pair("flac", "flac")
    let harness = Harness(fadeIn: 0.005)
    let latencySeconds = 0.2
    harness.output.latency = Int((latencySeconds * Fixtures.rate).rounded())
    harness.engine.routeChanged(airPlay: false, sampleRate: Fixtures.rate, latency: latencySeconds)
    let gate = try GatedSource(url: pair.b, allowed: 0)
    harness.factory.gates[pair.b] = gate

    harness.engine.load(harness.item("a", pair.a), autoplay: true)
    harness.settle()
    let first = decodeFile(pair.a)
    let cut = advanceToCut(harness, first)
    let heardBeforeSwitch = harness.output.heard.count

    harness.engine.load(harness.item("b", pair.b), autoplay: true)
    // Run several ticks while Track B is still waiting on bytes: nothing non-zero may be
    // heard after the flush.
    harness.run(seconds: 0.1, decoders: false)
    let loadingHeard = harness.output.heard[heardBeforeSwitch...]
    XCTAssertTrue(loadingHeard.allSatisfy { $0 == 0 }, "loading after a track switch must emit only silence, not an outgoing burst")

    // Track B's bytes arrive: loading silence is flushed and Track B fades in cleanly from 0.
    let heardBeforeArrival = harness.output.heard.count
    gate.allow(Int64.max)
    harness.settle()
    harness.run(seconds: 0.05)

    let incoming = decodeFile(pair.b)
    let afterArrival = Array(harness.output.heard[heardBeforeArrival...])
    let inFrames = Int((0.005 * Fixtures.rate).rounded())
    XCTAssertGreaterThan(afterArrival.count, (inFrames + 32) * 2)
    for channel in 0..<2 {
      XCTAssertEqual(afterArrival[channel], 0, accuracy: 1e-7, "incoming track should start at zero")
      for i in 0..<(inFrames + 32) {
        let level = min(1, Float(i) / Float(inFrames))
        XCTAssertEqual(afterArrival[i * 2 + channel], incoming[i * 2 + channel] * level, accuracy: 1e-7)
      }
    }
    XCTAssertEqual(cut, heardBeforeSwitch / 2)
  }

  /// Cut near a crest, with a transition that straddles two output buffers.
  private func advanceToCut(_ harness: Harness, _ samples: [Float]) -> Int {
    let boundary = 2048 * 7
    let cut = ((boundary - 300)..<(boundary - 100)).max { abs(samples[$0 * 2]) < abs(samples[$1 * 2]) }!
    harness.engine.queue.sync { harness.output.advance(cut) }
    harness.settle()
    return cut
  }

  private func checkTransition(_ harness: Harness, at cut: Int, incoming: [Float], from target: Int) throws {
    let inFrames = 221
    let after = 32
    harness.engine.queue.sync {
      let end = cut + inFrames + after
      harness.output.advance(end - Int(harness.output.currentFrame()))
    }
    harness.engine.tickNow()
    XCTAssertEqual(harness.status.positionMs, Double(target + inFrames + after) / Fixtures.rate * 1000, accuracy: 0.001)
    XCTAssertEqual(harness.output.starved, 0)
    XCTAssertTrue(harness.ended.isEmpty)
    let heard = harness.output.heard
    guard heard.count == (cut + inFrames + after) * 2 else { return XCTFail("missing transition frames") }
    for channel in 0..<2 {
      let sample = { (frame: Int) in heard[frame * 2 + channel] }
      XCTAssertEqual(sample(cut), 0, accuracy: 1e-7, "post-flush audio should fade in from zero")
      for i in 0..<(inFrames + after) {
        let level = min(1, Float(i) / Float(inFrames))
        XCTAssertEqual(sample(cut + i), incoming[(target + i) * 2 + channel] * level, accuracy: 1e-7)
      }
    }
  }

  func testAFailureToFetchIsAnErrorForTheLoadedEntryAndSilentForThePreload() {
    let harness = Harness()
    let pair = Fixtures.pair("flac", "flac")
    let missing = Fixtures.url("missing.flac")
    harness.factory.failing = [missing]
    harness.engine.load(harness.item("a", pair.a), autoplay: true)
    harness.engine.preload(harness.item("gone", missing))
    harness.settle()
    harness.run(seconds: 1.5)
    XCTAssertEqual(harness.ended, ["a"])
    XCTAssertEqual(harness.status.state, .ended)
    harness.engine.load(harness.item("gone2", missing), autoplay: true)
    harness.settle()
    harness.settle()
    let errors = harness.events.compactMap { if case .error(let id, let message) = $0 { return "\(id): \(message)" } else { return nil } }
    XCTAssertEqual(errors, ["gone2: The server answered HTTP 404"])
    XCTAssertEqual(harness.status.state, .error)
  }

  func testInterruptionsPauseAndSayWhenToResumeButNeverResume() {
    let harness = Harness()
    harness.engine.load(harness.item("a", Fixtures.pair("flac", "flac").a), autoplay: true)
    harness.settle()
    harness.run(seconds: 0.2)
    harness.engine.interruptionBegan()
    harness.settle()
    XCTAssertEqual(harness.status.state, .paused)
    XCTAssertEqual(harness.output.rate, 0)
    harness.engine.interruptionEnded(shouldResume: true)
    harness.settle()
    XCTAssertEqual(harness.status.state, .paused, "the engine resumed by itself")
    let system = harness.events.compactMap { event -> String? in
      switch event {
      case .interrupted(let id): return "interrupted \(id)"
      case .resumed(let id): return "resumed \(id)"
      default: return nil
      }
    }
    XCTAssertEqual(system, ["interrupted a", "resumed a"])
  }

  func testUnpluggedHeadphonesPauseForGoodEvenDuringAnInterruption() {
    let harness = Harness()
    harness.engine.load(harness.item("a", Fixtures.pair("flac", "flac").a), autoplay: true)
    harness.settle()
    harness.engine.interruptionBegan()
    harness.engine.routeChanged(airPlay: false, sampleRate: Fixtures.rate, change: .oldDeviceUnavailable)
    harness.engine.interruptionEnded(shouldResume: true)
    harness.settle()
    XCTAssertFalse(harness.events.contains { if case .resumed = $0 { return true } else { return false } })
  }

  func testHoldingTheSessionRunsSilenceWithNothingLoaded() {
    let harness = Harness()
    harness.engine.holdAudioSession(true)
    harness.settle()
    XCTAssertEqual(harness.output.rate, 1)
    XCTAssertEqual(harness.status.state, .idle)
    harness.run(seconds: 0.5)
    XCTAssertEqual(harness.output.starved, 0)
    XCTAssertTrue(harness.output.heard.allSatisfy { $0 == 0 })
    harness.engine.holdAudioSession(false)
    harness.settle()
    XCTAssertEqual(harness.output.rate, 0)
  }

  func testAPlayedLoadRunsSilenceUntilItsFirstFrames() throws {
    let harness = Harness()
    let url = Fixtures.pair("flac", "flac").a
    let gate = try GatedSource(url: url, allowed: 0)
    harness.factory.gates[url] = gate
    harness.engine.load(harness.item("a", url), autoplay: true)
    harness.run(seconds: 0.3, decoders: false)
    XCTAssertEqual(harness.status.state, .loading)
    XCTAssertEqual(harness.output.rate, 1, "the clock should run, keeping the session active")
    XCTAssertEqual(harness.output.starved, 0)
    gate.allow(Int64.max)
    harness.settle()
    XCTAssertEqual(harness.status.state, .playing)
  }

  func testReplacingAQueuedPreloadRendersTheTailAgain() {
    let harness = Harness()
    let flac = Fixtures.pair("flac", "flac")
    let alac = Fixtures.pair("alac", "m4a")
    harness.engine.load(harness.item("a", flac.a), autoplay: true)
    harness.engine.preload(harness.item("b", flac.b))
    harness.settle()
    // Up to where the preload's start is in the lead.
    harness.run(seconds: 1.15)
    harness.engine.preload(harness.item("c", alac.b))
    harness.settle()
    harness.run(seconds: 2)
    XCTAssertEqual(harness.ended, ["a", "c"])
    let decodedA = decodeFile(flac.a)
    let decodedC = decodeFile(alac.b)
    // Rendered again from the playhead: the first entry is heard to its end, then the new one whole.
    let heard = harness.output.heard
    let boundary = (start(of: decodedA, in: heard)! + split) * 2
    XCTAssertEqual(Array(heard[(boundary - 8000)..<boundary]), Array(decodedA[(decodedA.count - 8000)...]))
    XCTAssertEqual(Array(heard[boundary..<boundary + decodedC.count]), decodedC)
  }

  func testGainRampsInsteadOfJumping() {
    let harness = Harness()
    harness.engine.load(harness.item("a", Fixtures.pair("flac", "flac").b), autoplay: true)
    harness.settle()
    harness.run(seconds: 0.1)
    harness.engine.setGain(0.5)
    harness.settle()
    harness.run(seconds: 1)
    let whole = decodeFile(Fixtures.pair("flac", "flac").b)
    let first = start(of: whole, in: harness.output.heard)!
    let heard = Array(harness.output.heard[(first * 2)...])
    // Full gain, then half, and the gain between moves by no more than a 10 ms ramp's step.
    XCTAssertEqual(heard[1000], whole[1000])
    XCTAssertEqual(heard[heard.count - 1000], whole[heard.count - 1000] * 0.5, accuracy: 1e-7)
    var gains: [Float] = []
    for index in stride(from: 0, to: heard.count, by: 2) where abs(whole[index]) > 2e-3 { gains.append(heard[index] / whole[index]) }
    let steps = zip(gains, gains.dropFirst()).map { abs($0 - $1) }
    XCTAssertLessThan(steps.max()!, 0.01)
    XCTAssertTrue(gains.contains { $0 > 0.6 && $0 < 0.9 }, "no ramp between the two gains")
  }

  /// Back at unity gain an entry plays as the file is, past the limiter; until the limiter has
  /// let go of what it was turning down, it still goes through it, so its gain eases back to 1
  /// instead of jumping there at a buffer's edge (a click).
  func testTheLimiterLetsGoSmoothlyWhenTheGainReturnsToUnity() throws {
    let rate = 8_000.0
    let url = FileManager.default.temporaryDirectory.appendingPathComponent("loud-\(UUID().uuidString).caf")
    defer { try? FileManager.default.removeItem(at: url) }
    // Made in memory and played to a fake output only: loud enough that twice it goes over.
    let format = AVAudioFormat(standardFormatWithSampleRate: rate, channels: 2)!
    let file = try AVAudioFile(forWriting: url, settings: format.settings, commonFormat: .pcmFormatFloat32, interleaved: false)
    let count = AVAudioFrameCount(rate * 3)
    let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: count)!
    buffer.frameLength = count
    for frame in 0..<Int(count) {
      let value = 0.6 * Float(sin(2 * Double.pi * 110 * Double(frame) / rate + 0.5))
      buffer.floatChannelData![0][frame] = value
      buffer.floatChannelData![1][frame] = value
    }
    try file.write(from: buffer)

    let harness = Harness(rate: rate)
    harness.engine.load(harness.item("a", url, gain: 2), autoplay: true)
    harness.settle()
    harness.run(seconds: 0.6)
    harness.engine.setGain(1)
    harness.settle()
    harness.run(seconds: 1.5)
    let whole = decodeFile(url)
    // After the silence a played load starts with; the tone is off zero at its first frame.
    let first = try XCTUnwrap(stride(from: 0, to: harness.output.heard.count, by: 2).first { harness.output.heard[$0] != 0 }) / 2
    let heard = Array(harness.output.heard[(first * 2)...])
    // The gain at each frame away from the tone's zero crossings, past the limiter's attack on
    // the first peak.
    var gains: [(frame: Int, gain: Float)] = []
    for frame in Int(rate * 0.1)..<min(heard.count, whole.count) / 2 where abs(whole[frame * 2]) > 0.05 {
      gains.append((frame, heard[frame * 2] / whole[frame * 2]))
    }
    XCTAssertTrue(gains.prefix(2000).allSatisfy { $0.gain < 1.6 }, "the limiter should turn the boost down")
    // At unity in the end, the file as it is.
    XCTAssertEqual(gains.last!.gain, 1, accuracy: 1e-6)
    // Per frame: the 10 ms ramp from 2 to 1 moves about 0.01 a frame at this rate; the jump to
    // unity was 0.2 at once.
    let steps = zip(gains, gains.dropFirst()).map { abs($1.gain - $0.gain) / Float($1.frame - $0.frame) }
    XCTAssertLessThan(steps.max()!, 0.015, "the gain jumped")
  }

  private func exhaustRendererRetriesWhileHolding() -> (Engine, FakeOutput) {
    let output = FakeOutput(sampleRate: Fixtures.rate)
    let engine = Engine(output: output, factory: TestFactory(), config: EngineConfig())
    engine.listener = { event in
      // Keep a regression from recursively rebuilding until the test process crashes.
      if case .log = event, output.rebuilt >= 5 { output.persistentFailure = nil }
      if case .error = event { XCTFail("No entry was loaded") }
    }
    engine.holdAudioSession(true)
    XCTAssertTrue(engine.isTicking)
    engine.queue.sync {
      let failure = EngineError(message: "renderer lost")
      output.persistentFailure = failure
      output.failure = failure
    }
    engine.tickNow()
    engine.tickNow()
    XCTAssertFalse(engine.isTicking)
    XCTAssertEqual(engine.status().state, .idle)
    engine.queue.sync {
      XCTAssertEqual(output.rebuilt, 3)
      XCTAssertEqual(output.rate, 0)
      output.persistentFailure = nil
    }
    return (engine, output)
  }

  func testRendererRetriesAreBoundedWhileHoldingForTheFirstEntry() {
    let (engine, _) = exhaustRendererRetriesWhileHolding()
    let url = Fixtures.pair("flac", "flac").a
    engine.load(EngineItem(entryId: "a", url: url, startMs: 0, gain: 1, decoder: .file), autoplay: true)
    engine.settle()
    engine.tickNow()
    XCTAssertEqual(engine.status().state, .playing)
    XCTAssertTrue(engine.isTicking)
  }

  func testMediaServicesResetRenewsRendererRetriesWhileHolding() {
    let (engine, output) = exhaustRendererRetriesWhileHolding()
    engine.queue.sync { output.nextRebuildFailure = EngineError(message: "renderer still starting") }
    engine.mediaServicesReset()
    XCTAssertTrue(engine.isTicking)
    XCTAssertEqual(engine.status().state, .idle)
    engine.queue.sync {
      XCTAssertEqual(output.rebuilt, 5, "three exhausted attempts, the reset, then one retry")
      XCTAssertNil(output.failure)
      XCTAssertEqual(output.rate, 1)
    }
  }

  func testLoadingANewEntryRecoversAfterRepeatedOutputFailures() {
    let flac = Fixtures.pair("flac", "flac")
    let harness = Harness()
    harness.engine.load(harness.item("a", flac.a), autoplay: true)
    harness.settle()
    // Fail the renderer persistently past the rebuild budget (3) so entry "a" fails for good.
    harness.engine.queue.sync {
      let err = EngineError(message: "renderer lost")
      harness.output.persistentFailure = err
      harness.output.failure = err
    }
    harness.engine.tickNow()
    XCTAssertEqual(harness.status.state, .error)
    XCTAssertNotNil(harness.output.failure)

    // Once the audio subsystem recovers, loading a new song must rebuild the failed output and play.
    harness.engine.queue.sync { harness.output.persistentFailure = nil }
    harness.engine.load(harness.item("b", flac.b), autoplay: true)
    harness.settle()
    harness.run(seconds: 0.5)
    XCTAssertEqual(harness.status.entryId, "b")
    XCTAssertEqual(harness.status.state, .playing)
    XCTAssertGreaterThan(harness.status.positionMs, 400)
  }

  func testPlayWhileLoadingStartsPlaybackWhenFramesArrive() throws {
    let url = Fixtures.pair("flac", "flac").a
    let gate = try GatedSource(url: url, allowed: 0)
    let harness = Harness()
    harness.factory.gates[url] = gate
    harness.engine.load(harness.item("a", url), autoplay: false)
    harness.engine.tickNow()
    XCTAssertEqual(harness.status.state, .loading)
    XCTAssertFalse(harness.status.playing)

    harness.engine.play()
    harness.engine.tickNow()
    XCTAssertEqual(harness.status.state, .loading)
    XCTAssertTrue(harness.status.playing)

    gate.allow(Int64.max)
    harness.settle()
    harness.run(seconds: 0.2)
    XCTAssertEqual(harness.status.state, .playing)
    XCTAssertGreaterThan(harness.status.positionMs, 100)
  }

  func testAudioSessionActivationFailureThrottlesAndPausesAfterTimeout() {
    final class FlakySession: EngineSession {
      var route = OutputRoute(airPlay: false, sampleRate: Fixtures.rate)
      var allow = false
      var attempts = 0
      func activate() -> Bool {
        attempts += 1
        return allow
      }
      func deactivate() {}
      func invalidateConfiguration() {}
    }

    var clock: TimeInterval = 100
    let harness = Harness(now: { clock })
    let session = FlakySession()
    harness.engine.session = session

    harness.engine.load(harness.item("a", Fixtures.pair("flac", "flac").a), autoplay: true)
    harness.settle()
    XCTAssertEqual(harness.status.state, .buffering)
    XCTAssertEqual(harness.output.rate, 0)
    XCTAssertEqual(session.attempts, 1)

    // Within the retry interval, ticks do not hammer AVAudioSession.
    clock += 0.05
    harness.engine.tickNow()
    XCTAssertEqual(session.attempts, 1)

    // After the retry interval, it tries again and still stays buffering before the timeout.
    clock += 0.2
    harness.engine.tickNow()
    XCTAssertEqual(session.attempts, 2)
    XCTAssertEqual(harness.status.state, .buffering)

    // Past the timeout, it pauses and emits .interrupted instead of hanging at "playing".
    clock += 3.0
    harness.engine.tickNow()
    XCTAssertEqual(harness.status.state, .paused)
    XCTAssertFalse(harness.status.playing)
    let interrupted = harness.events.contains {
      if case .interrupted(let id) = $0 { return id == "a" }
      return false
    }
    XCTAssertTrue(interrupted, "expected .interrupted when audio session refuses activation")

    // When the session becomes available and the user presses play, playback starts immediately.
    session.allow = true
    harness.engine.play()
    harness.settle()
    XCTAssertEqual(harness.status.state, .playing)
    XCTAssertEqual(harness.output.rate, 1)
  }

  func testCrossingIntoPreloadedEntryWhilePausedStaysPausedAndCanResume() {
    let harness = Harness()
    let pair = Fixtures.pair("flac", "flac")
    harness.engine.load(harness.item("a", pair.a), autoplay: true)
    harness.engine.preload(harness.item("b", pair.b))
    harness.settle()
    // Advance until "b" is queued in the lead, then simulate the hardware clock crossing the
    // queued boundary right before a pause lands on the feed queue (before the next feed tick).
    harness.run(seconds: 1.1)
    let decodedA = decodeFile(pair.a)
    let first = start(of: decodedA, in: harness.output.heard) ?? 0
    let boundary = first + split
    harness.engine.queue.sync {
      let current = Int(harness.output.currentFrame())
      if current < boundary { harness.output.advance(boundary - current + 16) }
    }
    harness.engine.pause()
    harness.settle()
    harness.engine.tickNow()
    XCTAssertEqual(harness.status.entryId, "b")
    XCTAssertEqual(harness.status.state, .paused, "crossing a boundary while paused must not leave the engine in .playing")
    XCTAssertFalse(harness.status.playing)
    XCTAssertEqual(harness.output.rate, 0)

    // Pressing play afterwards must start playback instead of being ignored.
    harness.engine.play()
    harness.settle()
    XCTAssertEqual(harness.status.state, .playing)
    XCTAssertTrue(harness.status.playing)
    XCTAssertEqual(harness.output.rate, 1)
  }

  func testLoadDoesNotReuseAFailedPreload() {
    let harness = Harness()
    let pair = Fixtures.pair("flac", "flac")
    harness.factory.failing = [pair.b]
    harness.engine.load(harness.item("a", pair.a), autoplay: true)
    harness.engine.preload(harness.item("b", pair.b))
    // Wait for preload pipeline to fail before the next feed tick drops it.
    harness.engine.settle()
    // Source recovers before user skips directly to "b".
    harness.factory.failing = []
    harness.engine.load(harness.item("b", pair.b), autoplay: true)
    harness.settle()
    harness.run(seconds: 0.2)
    XCTAssertEqual(harness.status.entryId, "b")
    XCTAssertEqual(harness.status.state, .playing)
    XCTAssertGreaterThan(harness.status.positionMs, 100)
  }

  func testSetRateUpdatesStatusRateAndResetsToUnityOnAirPlay() {
    let harness = Harness()
    harness.engine.load(harness.item("a", Fixtures.pair("flac", "flac").a), autoplay: true)
    harness.settle()
    XCTAssertEqual(harness.status.rate, 1)

    harness.clearEvents()
    harness.engine.setRate(1.5)
    harness.settle()
    XCTAssertEqual(harness.status.rate, 1.5)
    XCTAssertTrue(harness.events.contains {
      if case .status(let status) = $0 { return status.rate == 1.5 }
      return false
    }, "changing playback rate should emit a status update for lock screen sync")

    harness.engine.routeChanged(airPlay: true, sampleRate: Fixtures.rate)
    harness.settle()
    XCTAssertEqual(harness.status.rate, 1)

    harness.engine.routeChanged(airPlay: false, sampleRate: Fixtures.rate)
    harness.settle()
    XCTAssertEqual(harness.status.rate, 1.5)
  }

  func testLocalLoadAndSeekFlushPureSilenceLeadAheadOfRealAudio() throws {
    let url = Fixtures.pair("flac", "flac").a
    let whole = decodeFile(url)

    // Local load (with Bluetooth latency): loading silence plays for 100 ms, then real PCM arrives
    // and flushes the queued 260 ms silence lead instead of appending the song behind it.
    let harness = Harness()
    let latency = 0.2
    harness.output.latency = Int(Fixtures.rate * latency)
    harness.engine.routeChanged(airPlay: false, sampleRate: Fixtures.rate, latency: latency)
    let gate = try GatedSource(url: url, allowed: 0)
    harness.factory.gates[url] = gate
    harness.engine.load(harness.item("a", url), autoplay: true)
    harness.run(seconds: 0.1, decoders: false)
    let playheadAtRelease = harness.engine.queue.sync { Int64(harness.output.currentFrame()) }
    let queuedBeforeRelease = harness.engine.queue.sync { harness.output.queuedEnd }
    XCTAssertGreaterThan(queuedBeforeRelease - playheadAtRelease, Int64(Fixtures.rate * 0.2),
                         "expected loading silence lead to be queued ahead of playhead")

    gate.allow(Int64.max)
    harness.settle()
    harness.run(seconds: 0.5)
    let first = try XCTUnwrap(start(of: whole, in: harness.output.heard))
    XCTAssertEqual(Int64(first), playheadAtRelease, "real PCM should start at playhead, not behind loading silence")

    // Local load where silence was queued before the output started (or paused before bytes
    // arrived): flushing pure silence still applies when `output.rate == 0`.
    let pausedHarness = Harness()
    let pausedGate = try GatedSource(url: url, allowed: 0)
    pausedHarness.factory.gates[url] = pausedGate
    pausedHarness.engine.load(pausedHarness.item("a", url), autoplay: true)
    pausedHarness.engine.tickNow()
    pausedHarness.engine.pause()
    pausedHarness.engine.tickNow()
    XCTAssertEqual(pausedHarness.engine.queue.sync { pausedHarness.output.rate }, 0)
    XCTAssertGreaterThan(pausedHarness.engine.queue.sync { pausedHarness.output.queuedEnd }, 0)
    pausedGate.allow(Int64.max)
    pausedHarness.settle()
    pausedHarness.engine.play()
    pausedHarness.run(seconds: 0.2)
    let pausedFirst = try XCTUnwrap(start(of: whole, in: pausedHarness.output.heard))
    XCTAssertEqual(pausedFirst, 0, "real PCM should flush loading silence even while output.rate == 0")

    // Seek while playing when the target is not decoded yet: queued loading silence is flushed
    // when decoded frames arrive, so the seek target begins immediately instead of behind silence.
    let seekRate = 8_000.0
    let seekUrl = FileManager.default.temporaryDirectory.appendingPathComponent("seek-flush-\(UUID().uuidString).caf")
    defer { try? FileManager.default.removeItem(at: seekUrl) }
    let format = AVAudioFormat(standardFormatWithSampleRate: seekRate, channels: 2)!
    let settings = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: seekRate, channels: 2, interleaved: true)!.settings
    let file = try AVAudioFile(forWriting: seekUrl, settings: settings)
    let frameCount = AVAudioFrameCount(seekRate * 4)
    let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frameCount)!
    buffer.frameLength = frameCount
    let sweepSamples = sweep(rate: seekRate, seconds: 4)
    for i in 0..<Int(frameCount) {
      buffer.floatChannelData![0][i] = sweepSamples[i * 2] * 0.001
      buffer.floatChannelData![1][i] = sweepSamples[i * 2 + 1] * 0.001
    }
    try file.write(from: buffer)

    let seekHarness = Harness(rate: seekRate, fadeIn: 0)
    let seekWhole = decodeFile(seekUrl)
    let seekSize = try FileByteSource(url: seekUrl).length()
    let header = seekSize - Int64(4 * seekRate) * 8
    // Allow only the first 1 s initially so seeking to 2.5 s blocks on the gate.
    let seekGate = try GatedSource(url: seekUrl, allowed: header + Int64(1 * seekRate) * 8)
    seekHarness.factory.gates[seekUrl] = seekGate
    seekHarness.engine.load(seekHarness.item("b", seekUrl), autoplay: true)
    let waitDecode = Date().addingTimeInterval(5)
    while (seekHarness.status.state != .playing || !seekGate.isWaiting) && Date() < waitDecode {
      seekHarness.engine.tickNow()
      usleep(1_000)
    }
    XCTAssertEqual(seekHarness.status.state, .playing)
    seekHarness.run(seconds: 0.1, decoders: false)
    let cutFrame = seekHarness.engine.queue.sync { Int64(seekHarness.output.currentFrame()) }
    seekHarness.engine.seek(toMs: 2_500)
    // Run one tick while the seek target is still gated so loading silence queues.
    seekHarness.engine.tickNow()
    let queuedDuringSeek = seekHarness.engine.queue.sync { seekHarness.output.queuedEnd }
    XCTAssertGreaterThan(queuedDuringSeek, cutFrame + 200,
                         "expected loading silence to be queued while seeking")
    seekGate.allow(seekSize)
    seekHarness.settle()
    seekHarness.run(seconds: 0.2)
    let targetSample = Int(seekRate * 2.5) * 2
    let probe = Array(seekWhole[targetSample..<(targetSample + 512)])
    let heard = seekHarness.output.heard
    let found = (Int(cutFrame)..<(heard.count / 2 - 256)).first { frame in
      heard[frame * 2..<(frame * 2 + 512)].elementsEqual(probe)
    }
    let seekStart = try XCTUnwrap(found, "sought audio never heard")
    XCTAssertEqual(Int64(seekStart), cutFrame,
                   "sought audio should begin immediately at the cut, not behind silence")
  }

  func testDecodeWakeupStartsPlaybackWithoutWaitingForTimer() throws {
    let url = Fixtures.pair("flac", "flac").a
    let output = FakeOutput(sampleRate: Fixtures.rate)
    let factory = TestFactory()
    let gate = try GatedSource(url: url, allowed: 0)
    factory.gates[url] = gate
    var config = EngineConfig()
    config.manualTicks = false
    config.tick = 10.0 // Far longer than the test timeout: only `onDecoded` can wake the engine.
    let engine = Engine(output: output, factory: factory, config: config)
    let playing = expectation(description: "playing woken by onDecoded")
    let gateLock = NSLock()
    var fulfilled = false
    engine.listener = { event in
      guard case .status(let status) = event, status.state == .playing else { return }
      gateLock.lock()
      let shouldFulfill = !fulfilled
      fulfilled = true
      gateLock.unlock()
      if shouldFulfill { playing.fulfill() }
    }

    engine.load(EngineItem(entryId: "a", url: url, startMs: 0, gain: 1, decoder: .file), autoplay: true)
    engine.queue.sync {}
    XCTAssertEqual(engine.status().state, .loading)

    gate.allow(Int64.max)
    wait(for: [playing], timeout: 3.0)
    XCTAssertEqual(engine.status().state, .playing)
    engine.listener = nil
    engine.stop()
    engine.queue.sync {}
  }

  func testFeedTimerStopsWhenPausedOrEndedAndRestartsOnPlayOrSeek() {
    let url = Fixtures.pair("flac", "flac").a
    let missing = Fixtures.url("missing.flac")
    let output = FakeOutput(sampleRate: Fixtures.rate)
    let factory = TestFactory()
    factory.failing = [missing]
    var config = EngineConfig()
    config.manualTicks = false
    config.tick = 0.02
    let engine = Engine(output: output, factory: factory, config: config)

    XCTAssertFalse(engine.isTicking)

    // Loading paused settles to `.paused` and stops the periodic timer.
    engine.load(EngineItem(entryId: "a", url: url, startMs: 0, gain: 1, decoder: .file), autoplay: false)
    let deadline1 = Date().addingTimeInterval(5)
    while (engine.status().state != .paused || engine.isTicking) && Date() < deadline1 { usleep(2_000) }
    XCTAssertEqual(engine.status().state, .paused)
    XCTAssertFalse(engine.isTicking, "timer should stop when settled paused")

    // Seeking while paused wakes, lands the seek, and stops the timer again.
    engine.seek(toMs: 500)
    let deadline2 = Date().addingTimeInterval(5)
    while (abs(engine.status().positionMs - 500) > 1 || engine.isTicking) && Date() < deadline2 { usleep(2_000) }
    XCTAssertEqual(engine.status().positionMs, 500, accuracy: 1)
    XCTAssertFalse(engine.isTicking, "timer should stop once a paused seek lands")

    // Playing restarts the timer.
    engine.play()
    engine.queue.sync {}
    XCTAssertEqual(engine.status().state, .playing)
    XCTAssertTrue(engine.isTicking, "timer should run while playing")

    // Pausing stops the timer immediately.
    engine.pause()
    engine.queue.sync {}
    XCTAssertEqual(engine.status().state, .paused)
    XCTAssertFalse(engine.isTicking, "timer should stop when paused")

    // Playing to natural end stops the timer once `.ended`.
    engine.play()
    engine.settle()
    engine.queue.sync { output.advance(Int(Fixtures.rate * 3)) }
    let deadline3 = Date().addingTimeInterval(5)
    while (engine.status().state != .ended || engine.isTicking) && Date() < deadline3 { usleep(2_000) }
    XCTAssertEqual(engine.status().state, .ended)
    XCTAssertFalse(engine.isTicking, "timer should stop once ended")

    // Playing from `.ended` restarts playback and the timer.
    engine.play()
    engine.queue.sync {}
    XCTAssertTrue(engine.isTicking, "timer should restart when playing from ended")

    // Wait for the seek-to-0 kicked off by `play()` from `.ended` to land before pausing.
    engine.pause()
    let deadlinePause = Date().addingTimeInterval(5)
    while engine.isTicking && Date() < deadlinePause { usleep(2_000) }
    XCTAssertFalse(engine.isTicking)

    // Failing stops the timer once `.error`.
    engine.load(EngineItem(entryId: "missing", url: missing, startMs: 0, gain: 1, decoder: .file), autoplay: true)
    let deadline4 = Date().addingTimeInterval(5)
    while (engine.status().state != .error || engine.isTicking) && Date() < deadline4 { usleep(2_000) }
    XCTAssertEqual(engine.status().state, .error)
    XCTAssertFalse(engine.isTicking, "timer should stop on error")

    engine.stop()
    engine.queue.sync {}
    XCTAssertFalse(engine.isTicking)
  }

  func testPipelineRingBufferHandlesWraparoundAndCrossBlockCopies() throws {
    let url = Fixtures.pair("flac", "flac").a
    let whole = decodeFile(url)
    let totalFrames = Int64(whole.count / 2)
    let pipeline = Pipeline(
      item: EngineItem(entryId: "ring", url: url, startMs: 0, gain: 1, decoder: .file),
      factory: TestFactory(),
      engineRate: Fixtures.rate,
      log: { _ in }
    )
    // Decode whole file in 4096-frame blocks (~14 blocks), then read across block boundaries while forgetting front blocks.
    pipeline.want(totalFrames + 4096)
    pipeline.settle()
    XCTAssertTrue(pipeline.decoded.ended)
    XCTAssertEqual(pipeline.decoded.end, totalFrames)

    var cursor: Int64 = 0
    var collected: [Float] = []
    let step = 1500 // Non-power-of-two stride guarantees frequent cross-block copies.
    while cursor < totalFrames {
      let chunk = pipeline.copy(from: cursor, count: step)
      XCTAssertFalse(chunk.isEmpty)
      collected += chunk
      cursor += Int64(chunk.count / 2)
      if cursor > 8192 { pipeline.forget(before: cursor - 8192) }
    }
    XCTAssertEqual(collected, whole)
    pipeline.release()
  }
}
