import AVFoundation
import XCTest
@testable import SquirmyAudioCore

/**
 * Routes that take frames well ahead of the frame being heard: Bluetooth (about 0.2 s) and
 * AirPlay (about 2 s). The fake output takes each frame `latency` before it is heard and loses
 * one that is not queued by then (`FakeOutput.latency`). An engine that is not told the
 * route's latency, as before it was, keeps its lead, its silence and its underrun margin from
 * the frame being heard, so the output takes frames that are not there yet: the start of a
 * song, and the music before an underrun, come out as silence.
 */
final class LatencyTests: XCTestCase {
  private let rate = 8_000.0
  private var directory: URL!

  override func setUpWithError() throws {
    directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
  }

  override func tearDownWithError() throws {
    try FileManager.default.removeItem(at: directory)
  }

  /// A song that loads while the clock runs silence starts with its first frame, not part way
  /// in. (AirPlay stops the clock for the first frames and waits for the renderer's preroll.)
  func testASongStartsWholeOnALatentRoute() throws {
    for (route, latency, told) in [("Bluetooth", 0.2, false), ("Bluetooth", 0.2, true), ("Bluetooth", 0.3, true)] {
      let url = try makeFile("a", seconds: 3)
      let harness = Harness(rate: rate)
      harness.output.latency = Int(frames(latency))
      harness.engine.routeChanged(airPlay: false, sampleRate: rate, latency: told ? latency : 0)
      let gate = try GatedSource(url: url, allowed: 0)
      harness.factory.gates[url] = gate
      harness.engine.load(harness.item("a", url), autoplay: true)
      // The stream has not arrived yet: the clock runs silence.
      harness.run(seconds: 0.5, decoders: false)
      gate.allow(Int64.max)
      harness.settle()
      harness.run(seconds: 3 + latency + 1)

      let label = "\(route) \(Int(latency * 1000)) ms, \(told ? "told" : "not told")"
      let whole = decodeFile(url)
      XCTAssertTrue(heardWhole(whole, harness), "\(label): the song was not heard whole")
      if told {
        XCTAssertLessThanOrEqual(harness.output.starved, afterTheEnd(latency), "\(label): the output took frames that were not queued")
        // Pure loading silence ahead of the playhead is flushed when real PCM arrives, so the
        // song starts right at ~0.5 s rather than delayed by `silenceLead` (60 ms + latency).
        let first = try XCTUnwrap(firstFrame(of: whole, in: harness.output.heard), "\(label): song never heard")
        XCTAssertEqual(first, Int(frames(0.5)), accuracy: Int(frames(0.025)), "\(label): song waited behind loading silence lead")
      } else {
        // Without route latency, the route still starves during loading silence even though
        // flushing the silence lead starts the song whole once bytes arrive.
        XCTAssertGreaterThan(harness.output.starved, afterTheEnd(latency), "\(label): expected loading silence to starve without route latency")
      }
    }
  }

  /// A stall mid-song stops the clock while what the route took is still music, and the song
  /// plays on from there with nothing lost.
  func testAStallStopsTheClockBeforeTheRouteRunsDry() throws {
    for (route, latency, told) in [("Bluetooth", 0.2, false), ("Bluetooth", 0.2, true), ("AirPlay", 2.0, false), ("AirPlay", 2.0, true)] {
      let label = "\(route) \(Int(latency * 1000)) ms, \(told ? "told" : "not told")"
      let url = try makeFile("b", seconds: 6)
      let size = try FileByteSource(url: url).length()
      let harness = Harness(rate: rate)
      harness.output.latency = Int(frames(latency))
      harness.engine.routeChanged(airPlay: route == "AirPlay", sampleRate: rate, latency: told ? latency : 0)
      // The first second arrives; the rest stalls.
      let gate = try GatedSource(url: url, allowed: size - Int64(5 * rate) * 8)
      harness.factory.gates[url] = gate
      harness.engine.load(harness.item("b", url), autoplay: true)
      var buffered = false
      // Each step once the decoder has used what arrived and waits on the rest, so the steps
      // see the same decoded frames however busy the machine is.
      harness.run(seconds: 4, decoders: false) {
        let deadline = Date().addingTimeInterval(10)
        while !gate.isWaiting && Date() < deadline { usleep(500) }
        XCTAssertTrue(gate.isWaiting, "\(label): the decoder never waited on the stall")
        if harness.status.state == .buffering { buffered = true }
      }
      XCTAssertTrue(buffered, "\(label): never buffered")
      gate.allow(size)
      harness.settle()
      harness.run(seconds: 8)
      XCTAssertEqual(harness.ended, ["b"], label)

      if told {
        // Every frame, in order, with nothing between them (AirPlay takes silence that was not
        // queued while the song loads, before its first frame: that is not music lost).
        XCTAssertTrue(heardWhole(decodeFile(url), harness), "\(label): the output skipped or broke up across the stall")
      } else {
        // As it was: the route took frames that were not there yet, and they came out as silence.
        XCTAssertFalse(heardWhole(decodeFile(url), harness), "\(label): expected the route to run dry")
      }
    }
  }

  /// The route's latency comes on top of the lead kept queued, and follows a route change.
  func testTheLeadGrowsWithTheRoutesLatency() throws {
    let url = try makeFile("c", seconds: 30)
    let harness = Harness(rate: rate)
    harness.engine.load(harness.item("c", url), autoplay: true)
    harness.settle()
    harness.run(seconds: 1)
    XCTAssertEqual(lead(harness), frames(0.4))
    harness.engine.routeChanged(airPlay: false, sampleRate: rate, latency: 0.25)
    harness.settle()
    XCTAssertEqual(lead(harness), frames(0.65))
    harness.engine.routeChanged(airPlay: true, sampleRate: rate, latency: 2)
    harness.settle()
    harness.settle()
    XCTAssertEqual(lead(harness), frames(12))
    // Back on the speaker: the lead is rendered again from the playhead.
    harness.engine.routeChanged(airPlay: false, sampleRate: rate, latency: 0.01)
    harness.settle()
    harness.run(seconds: 1)
    XCTAssertEqual(lead(harness), frames(0.41))
    XCTAssertEqual(harness.output.starved, 0)
  }

  /// On AirPlay, waiting for `hasSufficientMediaDataForReliablePlaybackStart` puts the state
  /// in `.buffering` before the clock starts. Even if the renderer reports ready early, the
  /// clock stays stopped until enough audio is ready to cover the route's latency, and resumes
  /// once queued plus decoded audio reaches the resume margin without waiting for the full lead.
  func testAirPlayPrerollWaitsUntilBufferCoversRouteLatency() throws {
    let latency = 2.0
    let url = try makeFile("d", seconds: 20)
    let size = try FileByteSource(url: url).length()
    let header = size - Int64(20 * rate) * 8
    let harness = Harness(rate: rate)
    harness.output.latency = Int(frames(latency))
    harness.output.hasSufficientMediaDataForReliablePlaybackStart = false
    harness.engine.routeChanged(airPlay: true, sampleRate: rate, latency: latency)

    // Allow only 1 s initially — less than latency (2 s) + underrun (0.06 s).
    let gate = try GatedSource(url: url, allowed: header + Int64(1 * rate) * 8)
    harness.factory.gates[url] = gate
    harness.engine.load(harness.item("d", url), autoplay: true)

    let waitGate = {
      let deadline = Date().addingTimeInterval(10)
      while !gate.isWaiting && Date() < deadline { usleep(500) }
      XCTAssertTrue(gate.isWaiting)
    }
    waitGate()
    harness.engine.tickNow()
    XCTAssertEqual(harness.status.state, .buffering)
    XCTAssertEqual(harness.output.rate, 0)

    // Renderer reports ready early: the starvation guard still holds the clock at 0.
    harness.engine.queue.sync { harness.output.hasSufficientMediaDataForReliablePlaybackStart = true }
    harness.engine.tickNow()
    XCTAssertEqual(harness.output.rate, 0)
    XCTAssertEqual(harness.status.state, .buffering)

    // Allow 4 s total (past resumeAfter + latency = 3 s, well short of AirPlay's 12 s lead).
    gate.allow(header + Int64(4 * rate) * 8)
    let resumeDeadline = Date().addingTimeInterval(10)
    while harness.output.rate == 0 && Date() < resumeDeadline {
      harness.engine.tickNow()
      usleep(1000)
    }
    XCTAssertEqual(harness.output.rate, 1)
    XCTAssertEqual(harness.status.state, .playing)

    gate.allow(size)
    harness.settle()
    harness.run(seconds: 23)
    XCTAssertEqual(harness.ended, ["d"])
    XCTAssertTrue(heardWhole(decodeFile(url), harness))
  }

  // MARK: - Helpers

  private func frames(_ seconds: Double) -> Int64 { Int64((seconds * rate).rounded()) }

  private func lead(_ harness: Harness) -> Int64 {
    harness.engine.queue.sync { harness.output.queuedEnd - Int64(harness.output.currentFrame()) }
  }

  /// Whether all of `item` was heard, frame after frame, from its first.
  private func heardWhole(_ item: [Float], _ harness: Harness) -> Bool {
    let heard = harness.output.heard
    guard let first = firstFrame(of: item, in: heard) else { return false }
    return heard[(first * 2)...].prefix(item.count).elementsEqual(item)
  }

  /// What the route takes past the end of the last song before the clock is stopped there:
  /// its latency, and up to a feed step more. Silence, not music.
  private func afterTheEnd(_ latency: Double) -> Int { Int(frames(latency + 0.02)) }

  /// The frame of `heard` where `item`'s first 512 frames begin, anywhere in it.
  private func firstFrame(of item: [Float], in heard: [Float]) -> Int? {
    let probe = Array(item.prefix(1024))
    guard heard.count >= probe.count else { return nil }
    for frame in 0...(heard.count - probe.count) / 2 where heard[frame * 2] == probe[0] && heard[frame * 2..<frame * 2 + probe.count].elementsEqual(probe) {
      return frame
    }
    return nil
  }

  /// A quiet sweep at the test's rate, in float PCM: every frame distinct, and no codec to trim.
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
