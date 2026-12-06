import AVFoundation
import XCTest
@testable import SquirmyAudioCore

final class CompressedAudioTests: XCTestCase {
  private let rate = 48_000.0
  private let surround = Fixtures.url("quiet-5.1-eac3.m4a")
  private let mono = Fixtures.url("quiet-mono-ac3.m4a")

  private func decoder(_ url: URL) throws -> CompressedDecoder {
    try XCTUnwrap(CompressedDecoder(file: OpenAudioFile(source: FileByteSource(url: url))))
  }

  func testDolbyCodecsAndOriginalMP4FormatDescriptions() throws {
    for (url, codec, id, channels, atom, length) in [
      (surround, "eac3", kAudioFormatEnhancedAC3, 6, "dec3", 96_512),
      (mono, "ac3", kAudioFormatAC3, 1, "dac3", 5_888),
    ] {
      XCTAssertTrue(OpusProbe.codecs.contains(codec))
      let reader = try decoder(url)
      let asbd = try XCTUnwrap(CMAudioFormatDescriptionGetStreamBasicDescription(reader.format)).pointee
      XCTAssertEqual(asbd.mFormatID, id)
      XCTAssertEqual(asbd.mChannelsPerFrame, UInt32(channels))
      XCTAssertEqual(asbd.mSampleRate, rate)
      XCTAssertEqual(reader.framesPerPacket, 1_536)
      XCTAssertEqual(reader.lengthFrames, Int64(length))
      var cookieSize = 0
      let cookie = try XCTUnwrap(CMAudioFormatDescriptionGetMagicCookie(reader.format, sizeOut: &cookieSize))
      XCTAssertEqual(String(decoding: Data(bytes: cookie, count: cookieSize).dropFirst(4).prefix(4), as: UTF8.self), atom)
      if channels == 6 {
        var layoutSize = 0
        let layout = try XCTUnwrap(CMAudioFormatDescriptionGetChannelLayout(reader.format, sizeOut: &layoutSize))
        XCTAssertEqual(AudioChannelLayoutTag_GetNumberOfChannels(layout.pointee.mChannelLayoutTag), UInt32(channels))
      }
      let packets = try XCTUnwrap(reader.readPackets(maxPackets: 1))
      XCTAssertEqual(Array(packets.data.prefix(2)), [0x0b, 0x77])
      let buffer = try packets.sampleBuffer(format: reader.format, at: .zero, from: 0)
      XCTAssertEqual(buffer.outputDuration.value, 1_280)
    }
  }

  func testPacketTimelineAndSampleAccurateSeek() throws {
    let reader = try decoder(surround)
    var next: Int64 = 0
    var count = 0
    var raw = Data()
    while let packets = try reader.readPackets(maxPackets: 7) {
      let time = CMTime(value: next, timescale: CMTimeScale(rate))
      let buffer = try packets.sampleBuffer(format: reader.format, at: time, from: next)
      XCTAssertEqual(packets.start, next)
      XCTAssertEqual(buffer.outputPresentationTimeStamp, time)
      XCTAssertEqual(buffer.outputDuration, packets.duration)
      XCTAssertEqual(buffer.numSamples, packets.descriptions.count)
      next = packets.end
      count += packets.descriptions.count
      raw.append(packets.data)
    }
    XCTAssertEqual(count, 63)
    XCTAssertEqual(next, reader.lengthFrames)

    let target: Int64 = 48_400
    reader.seek(to: target)
    let seek = try XCTUnwrap(reader.readPackets(maxPackets: 1))
    XCTAssertEqual(seek.start, target)
    let packet = Int((target + 256) / 1_536)
    XCTAssertEqual(seek.data, raw.subdata(in: packet * 768..<(packet + 1) * 768))
    XCTAssertEqual(seek.trimStart, (target + 256) % 1_536)
    let time = CMTime(value: target, timescale: CMTimeScale(rate))
    let buffer = try seek.sampleBuffer(format: reader.format, at: time, from: target)
    XCTAssertEqual(buffer.outputPresentationTimeStamp, time)
    XCTAssertEqual(buffer.outputDuration.value, 1_536 - seek.trimStart)
    reader.seek(to: .max)
    XCTAssertNil(try reader.readPackets(maxPackets: 1))
  }

  func testReadsAndSeeksThroughASparseByteCache() throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: directory) }
    let loader = FakeLoader(data: try Data(contentsOf: surround))
    loader.delay = 0.04
    loader.chunk = 1_024
    let bytes = try ByteCache(url: URL(string: "https://music.example/quiet-5.1-eac3.m4a")!, loader: loader,
                              file: directory.appendingPathComponent("surround.m4a"), nearWindow: 8_192)
    defer { bytes.cancel() }
    let reader = try XCTUnwrap(CompressedDecoder(file: OpenAudioFile(source: bytes)))
    let first = try XCTUnwrap(reader.readPackets(maxPackets: 1))
    XCTAssertFalse(bytes.isComplete)
    XCTAssertEqual(first.start, 0)
    reader.seek(to: 72_000)
    let seek = try XCTUnwrap(reader.readPackets(maxPackets: 1))
    XCTAssertEqual(seek.start, 72_000)
    XCTAssertTrue(loader.requests.contains { $0.from > 0 })
  }

  func testPlaySeekPauseFadeAndNaturalEnd() throws {
    let harness = Harness(rate: rate)
    harness.engine.load(harness.item("surround", surround, gain: 1.5), autoplay: false)
    harness.settle()
    XCTAssertEqual(harness.status.state, .paused)
    XCTAssertEqual(harness.output.volume, 1)
    XCTAssertFalse(harness.output.compressed.isEmpty)

    harness.engine.play()
    harness.settle()
    harness.run(seconds: 0.3)
    XCTAssertEqual(harness.status.state, .playing)
    XCTAssertEqual(harness.status.positionMs, 300, accuracy: 0.001)
    harness.engine.pause()
    harness.settle()
    harness.run(seconds: 0.2)
    XCTAssertEqual(harness.status.state, .paused)
    XCTAssertEqual(harness.status.positionMs, 300, accuracy: 0.001)

    let queued = harness.output.compressed.count
    harness.engine.seek(toMs: 1_003)
    harness.engine.setGain(0.4)
    harness.engine.setFade(0.5)
    harness.settle()
    XCTAssertEqual(harness.status.positionMs, 1_003, accuracy: 0.001)
    XCTAssertEqual(harness.output.volume, 0.2, accuracy: 0.001)
    let seek = try XCTUnwrap(harness.output.compressed.dropFirst(queued).first)
    XCTAssertLessThan(seek.outputDuration, seek.duration)
    XCTAssertEqual(seek.outputPresentationTimeStamp.seconds, 0.3, accuracy: 0.000_001)

    harness.engine.play()
    harness.settle()
    harness.run(seconds: 1.3)
    XCTAssertEqual(harness.ended, ["surround"])
    XCTAssertEqual(harness.status.state, .ended)
    XCTAssertEqual(harness.status.positionMs, 96_512 / rate * 1_000, accuracy: 0.001)
  }

  func testFormatBoundariesDrainAndRestoreThePCMVolume() throws {
    let harness = Harness(rate: rate)
    let lossless = Fixtures.pair("flac", "flac")
    let pcmFrames = resampled(decodeFile(lossless.a), to: rate).count / 2
    harness.engine.setCrossfade(seconds: 0.8)
    harness.engine.load(harness.item("pcm", lossless.a), autoplay: false)
    harness.engine.preload(harness.item("surround", surround, gain: 0.6))
    harness.settle()
    harness.engine.play()
    harness.run(seconds: Double(pcmFrames) / rate - 0.06)
    XCTAssertEqual(harness.status.entryId, "pcm")
    XCTAssertTrue(harness.output.compressed.isEmpty)
    harness.run(seconds: 0.16)
    XCTAssertEqual(harness.ended, ["pcm"])
    XCTAssertEqual(harness.status.entryId, "surround")
    XCTAssertEqual(harness.output.rebuilt, 1)
    XCTAssertEqual(harness.output.volume, 0.6, accuracy: 0.001)
    let first = try XCTUnwrap(harness.output.compressed.first)
    XCTAssertEqual(first.outputPresentationTimeStamp.seconds, Double(pcmFrames) / rate, accuracy: 1 / rate)

    let heard = harness.output.heard.count
    harness.engine.setFade(0)
    harness.engine.preload(harness.item("pcm-again", lossless.b))
    harness.settle()
    harness.run(seconds: 3.8)
    XCTAssertEqual(harness.ended, ["pcm", "surround", "pcm-again"])
    XCTAssertEqual(harness.output.rebuilt, 2)
    XCTAssertEqual(harness.output.volume, 1)
    XCTAssertTrue(harness.output.heard.dropFirst(heard).allSatisfy { $0 == 0 })
    let last = try XCTUnwrap(harness.output.compressed.last)
    XCTAssertEqual((last.outputPresentationTimeStamp + last.outputDuration).seconds,
                   (Double(pcmFrames) + 96_512) / rate, accuracy: 1 / rate)
  }

  func testMatchingFormatsShareAQueueAtANonNativeOutputRate() throws {
    let harness = Harness()
    harness.engine.setCrossfade(seconds: 1)
    harness.engine.load(harness.item("first", surround), autoplay: false)
    harness.engine.preload(harness.item("second", surround))
    harness.settle()
    harness.engine.play()
    harness.run(seconds: 4.2)
    XCTAssertEqual(harness.ended, ["first", "second"])
    XCTAssertEqual(harness.output.rebuilt, 0)
    let samples = harness.output.compressed
    XCTAssertEqual(samples.reduce(0) { $0 + $1.numSamples }, 126)
    for (before, after) in zip(samples, samples.dropFirst()) {
      XCTAssertEqual((before.outputPresentationTimeStamp + before.outputDuration).seconds,
                     after.outputPresentationTimeStamp.seconds, accuracy: 0.5 / Fixtures.rate)
    }
  }

  func testAutomaticFlushRequeuesFromInsideADolbyPacketWithAirPlayPreroll() throws {
    let harness = Harness(rate: rate)
    harness.output.hasSufficientMediaDataForReliablePlaybackStart = false
    harness.engine.routeChanged(airPlay: true, sampleRate: rate)
    harness.engine.load(harness.item("surround", surround), autoplay: true)
    harness.settle()
    XCTAssertEqual(harness.status.state, .buffering)
    XCTAssertEqual(harness.output.rate, 0)
    XCTAssertEqual(harness.output.queuedEnd - Int64(harness.output.currentFrame()), 96_512)
    harness.output.hasSufficientMediaDataForReliablePlaybackStart = true
    harness.settle()
    XCTAssertEqual(harness.status.state, .playing)
    harness.run(seconds: 0.3)

    let frame = Int64(harness.output.currentFrame())
    let queued = harness.output.compressed.count
    harness.engine.queue.sync { harness.output.onEvent?(.flushedAutomatically(at: frame)) }
    harness.settle()
    let first = try XCTUnwrap(harness.output.compressed.dropFirst(queued).first)
    XCTAssertEqual(first.outputPresentationTimeStamp.value, frame)
    XCTAssertLessThan(first.outputDuration, first.duration)
    XCTAssertEqual(harness.status.positionMs, 300, accuracy: 0.001)
    XCTAssertEqual(harness.output.rate, 1)
  }

  func testFormatChangeBetweenDolbyCodecsAndAnOutputRateChange() throws {
    let harness = Harness(rate: rate)
    harness.engine.load(harness.item("mono", mono), autoplay: false)
    harness.engine.preload(harness.item("surround", surround))
    harness.settle()
    harness.engine.play()
    harness.run(seconds: 0.24)
    XCTAssertEqual(harness.ended, ["mono"])
    XCTAssertEqual(harness.status.entryId, "surround")
    XCTAssertEqual(harness.output.rebuilt, 1)
    let before = harness.status.positionMs
    harness.engine.routeChanged(airPlay: false, sampleRate: Fixtures.rate)
    harness.settle()
    XCTAssertEqual(harness.status.positionMs, before, accuracy: 1_000 / Fixtures.rate)
    XCTAssertEqual(harness.status.state, .playing)
    XCTAssertEqual(harness.output.rebuilt, 1)
    XCTAssertEqual(harness.output.compressed.last?.formatDescription?.mediaSubType.rawValue, kAudioFormatEnhancedAC3)
    harness.run(seconds: 2.1)
    XCTAssertEqual(harness.ended, ["mono", "surround"])
  }
}
