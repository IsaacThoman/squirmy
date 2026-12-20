import Foundation
import Metal
import XCTest
@testable import SquirmyAudioCore

final class VisualizerTests: XCTestCase {
  private let rate = 48_000.0

  // MARK: - SpectrumMeter Rich Observer & Stereo Telemetry

  func testRichObserverZeroWorkWhenUnobservedOrSixBandOnly() {
    let meter = SpectrumMeter(requireObserver: true)
    let bass = tone(70, rate: rate, seconds: 0.5)

    // No observers at all -> zero work.
    meter.analyze(bass[...], at: 0, sampleRate: rate)
    meter.setClock(frame: 12_000, rate: 1, sampleRate: rate, at: 10)
    XCTAssertEqual(meter.analyzedRichStepCount, 0)
    XCTAssertNil(meter.levels(at: 10))
    XCTAssertNil(meter.richSnapshot(at: 10))

    // Only 6-band PlayingBars observer -> 6-band works, zero rich extraction work.
    meter.beginObserving()
    meter.analyze(bass[...], at: 24_000, sampleRate: rate)
    meter.setClock(frame: 36_000, rate: 1, sampleRate: rate, at: 10)
    XCTAssertNotNil(meter.levels(at: 10))
    XCTAssertEqual(meter.analyzedRichStepCount, 0)
    XCTAssertNil(meter.richSnapshot(at: 10))

    // Even with requireObserver = false, rich extraction stays off until beginRichObserving().
    let openMeter = SpectrumMeter(requireObserver: false)
    openMeter.analyze(bass[...], at: 0, sampleRate: rate)
    openMeter.setClock(frame: 12_000, rate: 1, sampleRate: rate, at: 10)
    XCTAssertNotNil(openMeter.levels(at: 10))
    XCTAssertEqual(openMeter.analyzedRichStepCount, 0)
    XCTAssertNil(openMeter.richSnapshot(at: 10))
  }

  func testRichObserverCaptures64BandsAndStereoWaveformsWithIndependentRefcount() {
    let meter = SpectrumMeter(requireObserver: true)
    meter.beginObserving()
    meter.beginRichObserving()
    meter.beginRichObserving()

    // Left = 120 Hz sine at -6 dBFS, Right = 4000 Hz cosine at -6 dBFS (wide stereo).
    let frames = Int(rate * 0.5)
    let gain = db(-6)
    var wideStereo = [Float]()
    wideStereo.reserveCapacity(frames * 2)
    for i in 0..<frames {
      let t = Double(i) / rate
      wideStereo.append(Float(sin(2 * .pi * 120 * t)) * gain)
      wideStereo.append(Float(cos(2 * .pi * 4000 * t)) * gain)
    }

    meter.analyze(wideStereo[...], at: 0, sampleRate: rate)
    meter.setClock(frame: 12_000, rate: 1, sampleRate: rate, at: 50)

    XCTAssertGreaterThan(meter.analyzedRichStepCount, 0)
    guard let snap = meter.richSnapshot(at: 50) else {
      return XCTFail("Expected rich snapshot when rich observer is active")
    }
    XCTAssertEqual(snap.bandsDb.count, 64)
    XCTAssertEqual(snap.waveL.count, 128)
    XCTAssertEqual(snap.waveR.count, 128)
    XCTAssertGreaterThan(snap.rmsL, 0.4)
    XCTAssertGreaterThan(snap.rmsR, 0.4)
    XCTAssertGreaterThan(snap.stereoWidth, 0.65)
    XCTAssertTrue(snap.waveL.allSatisfy { (-1...1).contains($0) })
    XCTAssertTrue(snap.waveR.allSatisfy { (-1...1).contains($0) })
    XCTAssertLessThanOrEqual(snap.heardFrame, 12_000)

    // Verify 120 Hz bass band and 4000 Hz high band both peak strongly compared to quiet mid-low gap.
    let bassPeak = snap.bandsDb[14...20].max() ?? -120
    let highPeak = snap.bandsDb[48...54].max() ?? -120
    let midValley = snap.bandsDb[30...34].min() ?? 0
    XCTAssertGreaterThan(bassPeak, midValley + 25)
    XCTAssertGreaterThan(highPeak, midValley + 25)

    // Identical mono signal produces near-zero stereo width.
    let mono = tone(440, rate: rate, seconds: 0.5).map { $0 * gain }
    meter.analyze(mono[...], at: Int64(frames), sampleRate: rate)
    meter.setClock(frame: Double(frames + 12_000), rate: 1, sampleRate: rate, at: 50)
    guard let monoSnap = meter.richSnapshot(at: 50) else {
      return XCTFail("Expected mono rich snapshot")
    }
    XCTAssertLessThan(monoSnap.stereoWidth, 0.05)

    // Dropping one of two rich observers keeps rich snapshots active.
    meter.endRichObserving()
    XCTAssertNotNil(meter.richSnapshot(at: 50))

    // Dropping the last rich observer clears rich snapshots while 6-band observer keeps working.
    meter.endRichObserving()
    XCTAssertNil(meter.richSnapshot(at: 50))
    XCTAssertNotNil(meter.levels(at: 50))

    // Re-attaching rich observer and dropping 6-band observer leaves rich working cleanly.
    meter.beginRichObserving()
    meter.endObserving()
    let countBefore = meter.analyzedRichStepCount
    meter.analyze(wideStereo[...], at: Int64(frames * 2), sampleRate: rate)
    meter.setClock(frame: Double(frames * 2 + 12_000), rate: 1, sampleRate: rate, at: 50)
    XCTAssertGreaterThan(meter.analyzedRichStepCount, countBefore)
    XCTAssertNil(meter.levels(at: 50))
    XCTAssertNotNil(meter.richSnapshot(at: 50))
  }

  func testRichObserverHandlesAirPlayLeadWraparoundAndFlushTruncation() {
    let meter = SpectrumMeter(requireObserver: true)
    meter.beginRichObserving()

    // Feed 1,150 hops (> 1,024 ring capacity, simulating > 20s AirPlay buffer lead):
    // hops 0..<1050 = 80 Hz bass, hops 1050..<1150 = 6000 Hz treble.
    let hopSeconds = Double(SpectrumMeter.hop) / rate
    let bassChunk = tone(80, rate: rate, seconds: hopSeconds).map { $0 * db(-10) }
    let trebleChunk = tone(6_000, rate: rate, seconds: hopSeconds).map { $0 * db(-10) }

    var frame: Int64 = 0
    for step in 0..<1_150 {
      let chunk = step < 1_050 ? bassChunk : trebleChunk
      meter.analyze(chunk[...], at: frame, sampleRate: rate)
      frame += Int64(SpectrumMeter.hop)
    }

    // Overwritten early hop returns nil.
    meter.setClock(frame: Double(SpectrumMeter.hop * 40), rate: 1, sampleRate: rate, at: 0)
    XCTAssertNil(meter.richSnapshot(at: 0))

    // Retained bass region before treble starts.
    meter.setClock(frame: Double(SpectrumMeter.hop * 1_000), rate: 1, sampleRate: rate, at: 0)
    guard let bassSnap = meter.richSnapshot(at: 0) else {
      return XCTFail("Expected retained bass snapshot")
    }
    XCTAssertGreaterThan(bassSnap.bandsDb[10...18].max() ?? -120, bassSnap.bandsDb[50...58].max() ?? -120)

    // Retained treble region after wraparound.
    meter.setClock(frame: Double(SpectrumMeter.hop * 1_120), rate: 1, sampleRate: rate, at: 0)
    guard let trebleSnap = meter.richSnapshot(at: 0) else {
      return XCTFail("Expected retained treble snapshot")
    }
    XCTAssertGreaterThan(trebleSnap.bandsDb[50...58].max() ?? -120, trebleSnap.bandsDb[10...18].max() ?? -120)

    // Flush truncation at hop 1,050: overwrite with bass and verify future treble hops vanish.
    let cut = Int64(SpectrumMeter.hop * 1_050)
    var cursor = cut
    for _ in 0..<8 {
      meter.analyze(bassChunk[...], at: cursor, sampleRate: rate)
      cursor += Int64(SpectrumMeter.hop)
    }
    meter.setClock(frame: Double(cut + Int64(SpectrumMeter.hop * 5)), rate: 1, sampleRate: rate, at: 0)
    guard let flushedSnap = meter.richSnapshot(at: 0) else {
      return XCTFail("Expected replaced bass snapshot after flush")
    }
    XCTAssertGreaterThan(flushedSnap.bandsDb[10...18].max() ?? -120, flushedSnap.bandsDb[50...58].max() ?? -120)

    meter.setClock(frame: Double(SpectrumMeter.hop * 1_120), rate: 1, sampleRate: rate, at: 0)
    XCTAssertNil(meter.richSnapshot(at: 0))

    meter.reset()
    XCTAssertNil(meter.richSnapshot(at: 0))
  }

  // MARK: - 48-Byte Telemetry Codec & Jitter Buffer

  func testTelemetry48ByteRoundTripAndValidation() {
    let spectrum = (0..<64).map { Float($0) / 63.0 }
    let encoded = encodeTelemetryFrame(
      serverTimeMs: 1_766_260_000_123.5,
      playing: true,
      stereoValid: true,
      beatLocked: true,
      bass: 0.8,
      mid: 0.5,
      high: 0.3,
      onset: 0.9,
      rmsL: 0.65,
      rmsR: 0.6,
      spectrum: spectrum
    )

    XCTAssertEqual(encoded.count, VisualizerTelemetry.frameBytes)
    XCTAssertEqual(encoded[0], VisualizerTelemetry.magic)
    XCTAssertEqual(encoded[1], 0x07)

    guard let decoded = decodeTelemetryFrame(encoded) else {
      return XCTFail("Expected valid decoded telemetry frame")
    }
    XCTAssertEqual(decoded.serverTimeMs, 1_766_260_000_123.5, accuracy: 1e-4)
    XCTAssertTrue(decoded.playing)
    XCTAssertTrue(decoded.stereoValid)
    XCTAssertTrue(decoded.beatLocked)
    XCTAssertEqual(decoded.bass, 0.8, accuracy: 0.01)
    XCTAssertEqual(decoded.mid, 0.5, accuracy: 0.01)
    XCTAssertEqual(decoded.high, 0.3, accuracy: 0.01)
    XCTAssertEqual(decoded.onset, 0.9, accuracy: 0.01)
    XCTAssertEqual(decoded.rmsL, 0.65, accuracy: 0.01)
    XCTAssertEqual(decoded.rmsR, 0.6, accuracy: 0.01)
    XCTAssertEqual(decoded.bands.count, VisualizerTelemetry.bandCount)
    XCTAssertLessThan(decoded.bands[0], 0.05)
    XCTAssertGreaterThan(decoded.bands[31], 0.95)

    // Invalid frames rejected cleanly.
    XCTAssertNil(decodeTelemetryFrame(Data(repeating: 0, count: 10)))
    var badMagic = encoded
    badMagic[0] = 0x00
    XCTAssertNil(decodeTelemetryFrame(badMagic))
  }

  func testRemoteTelemetryBufferInterpolatesAndFallsBackWhenStale() {
    let buffer = RemoteTelemetryBuffer(delayMs: 100, staleMs: 650)

    var f1 = VisualizerFrame()
    f1.bass = 0.2
    f1.mid = 0.2
    f1.high = 0.2
    f1.rmsL = 0.2
    f1.rmsR = 0.2
    f1.stereoWidth = 0.5
    f1.spectrum = [Float](repeating: 0.2, count: 64)

    var f2 = VisualizerFrame()
    f2.bass = 0.8
    f2.mid = 0.8
    f2.high = 0.8
    f2.rmsL = 0.8
    f2.rmsR = 0.8
    f2.stereoWidth = 0.5
    f2.spectrum = [Float](repeating: 0.8, count: 64)

    let d1 = VisualizerTelemetry.encode(frame: f1, serverTimeMs: 10_000, playing: true)
    let d2 = VisualizerTelemetry.encode(frame: f2, serverTimeMs: 10_040, playing: true)

    XCTAssertTrue(buffer.push(d1, localNowMs: 10_020))
    XCTAssertTrue(buffer.push(base64: d2.base64EncodedString(), localNowMs: 10_060))
    XCTAssertTrue(buffer.isLive(localNowMs: 10_120))

    var out = VisualizerFrame()
    // Target time = 10_120 - 100 = 10_020 -> midpoint between 10_000 and 10_040.
    XCTAssertTrue(buffer.sample(serverNowMs: 10_120, dtSec: 1.0 / 60.0, into: &out, localNowMs: 10_120))
    XCTAssertEqual(out.bass, 0.5, accuracy: 0.03)
    XCTAssertEqual(out.spectrum[32], 0.5, accuracy: 0.03)
    XCTAssertGreaterThan(out.waveformL.map(abs).max() ?? 0, 0.01)
    XCTAssertGreaterThan(out.waveformR.map(abs).max() ?? 0, 0.01)

    // Stale after 650 ms without frames -> returns false so caller falls back to beat-grid synth.
    XCTAssertFalse(buffer.sample(serverNowMs: 11_500, dtSec: 1.0 / 60.0, into: &out, localNowMs: 11_500))
    XCTAssertFalse(buffer.isLive(localNowMs: 11_500))

    // Backward clock jump (> 2000 ms, device handoff) resets cleanly.
    let d3 = VisualizerTelemetry.encode(frame: f2, serverTimeMs: 5_000, playing: true)
    XCTAssertTrue(buffer.push(d3, localNowMs: 12_000))
    XCTAssertTrue(buffer.sample(serverNowMs: 5_100, dtSec: 1.0 / 60.0, into: &out, localNowMs: 12_050))
    XCTAssertEqual(out.bass, 0.8, accuracy: 0.03)
  }

  // MARK: - Beat State, Audio Feature Processor & Palette / ThumbHash

  func testBeatStateAndCamelotKeyParsing() {
    XCTAssertEqual(VisualizerBeatState.parseKeyIndex(camelot: "1A"), 0)
    XCTAssertEqual(VisualizerBeatState.parseKeyIndex(camelot: "8A"), 7)
    XCTAssertEqual(VisualizerBeatState.parseKeyIndex(camelot: "12A"), 11)
    XCTAssertEqual(VisualizerBeatState.parseKeyIndex(camelot: "1B"), 12)
    XCTAssertEqual(VisualizerBeatState.parseKeyIndex(camelot: "8B"), 19)
    XCTAssertEqual(VisualizerBeatState.parseKeyIndex(key: "A minor"), 7)
    XCTAssertEqual(VisualizerBeatState.parseKeyIndex(key: "C major"), 19)
    XCTAssertEqual(VisualizerBeatState.parseKeyIndex(key: "F# minor"), 10)

    let input = VisualizerBeatInput(
      bpm: 120,
      beatOffsetMs: 250,
      energy: 0.82,
      danceability: 0.74,
      introEndMs: 10_000,
      outroStartMs: 180_000,
      camelot: "9B"
    )
    let downbeat = VisualizerBeatState.compute(positionMs: 250, input: input)
    XCTAssertTrue(downbeat.beatLocked)
    XCTAssertEqual(downbeat.beatPhase, 0, accuracy: 1e-4)
    XCTAssertEqual(downbeat.beatPulse, 1, accuracy: 1e-3)
    XCTAssertEqual(downbeat.sectionState, 0)
    XCTAssertEqual(downbeat.keyIndex, 20)

    let midBody = VisualizerBeatState.compute(positionMs: 250 + 500 * 22.5, input: input)
    XCTAssertEqual(midBody.beatPhase, 0.5, accuracy: 1e-4)
    XCTAssertEqual(midBody.barPhase, 0.625, accuracy: 1e-4)
    XCTAssertEqual(midBody.phraseIndex, 1)
    XCTAssertEqual(midBody.sectionState, 1)

    let outro = VisualizerBeatState.compute(positionMs: 185_000, input: input)
    XCTAssertEqual(outro.sectionState, 2)

    let explicitKey = VisualizerBeatState.compute(
      positionMs: 1000,
      input: VisualizerBeatInput(bpm: 128, keyIndex: 15)
    )
    XCTAssertEqual(explicitKey.keyIndex, 15)
  }

  func testAudioProcessorAutoCeilingOnsetAndSynthFallback() {
    let processor = VisualizerAudioProcessor()
    var frame = VisualizerFrame()
    let quietBands = [Float](repeating: -88, count: 64)
    let silenceWave = [Float](repeating: 0, count: 128)

    for _ in 0..<8 {
      processor.update(bandsDb: quietBands, waveL: silenceWave, waveR: silenceWave, dtSec: 1.0 / 60.0, into: &frame)
    }
    XCTAssertLessThan(frame.energy, 0.05)

    // Inject sudden bass + vocal transient with stereo separation.
    var loudBands = [Float](repeating: -82, count: 64)
    for i in 10..<24 { loudBands[i] = -18 }
    for i in 28..<46 { loudBands[i] = -22 }
    let waveL = (0..<128).map { Float(sin(Double($0) / 128.0 * .pi * 4)) * 0.45 }
    let waveR = (0..<128).map { Float(cos(Double($0) / 128.0 * .pi * 4)) * 0.45 }

    processor.update(bandsDb: loudBands, waveL: waveL, waveR: waveR, dtSec: 1.0 / 60.0, into: &frame)
    XCTAssertGreaterThan(frame.bass, 0.25)
    XCTAssertGreaterThan(frame.vocal, 0.2)
    XCTAssertGreaterThan(frame.onset, 0.2)
    XCTAssertGreaterThan(frame.stereoWidth, 0.5)
    XCTAssertGreaterThan(frame.rmsL, 0.4)
    XCTAssertGreaterThan(frame.rmsR, 0.4)

    // Beat-grid synthesizer produces responsive frames when playing without audio.
    var synthFrame = VisualizerFrame()
    let beat = VisualizerBeatState.compute(
      positionMs: 250,
      input: VisualizerBeatInput(bpm: 128, beatOffsetMs: 250, energy: 0.9, danceability: 0.85)
    )
    for step in 0..<10 {
      processor.synthesize(timeSec: Double(step) * 0.016, beat: beat, playing: true, dtSec: 0.016, into: &synthFrame)
    }
    XCTAssertGreaterThan(synthFrame.bass, 0.2)
    XCTAssertGreaterThan(synthFrame.energy, 0.2)
    XCTAssertGreaterThan(synthFrame.onset, 0.4)
  }

  func testThumbHashDecodeAndCoverPaletteExtraction() {
    // Reference ThumbHash generated from a 16x16 magenta/cyan split via node_modules/thumbhash.
    let refHash = "4hYGbzRwenZ4eIiHh4iHiIh493iIj4gI"
    guard let decoded = VisualizerPalette.decodeThumbHash(refHash) else {
      return XCTFail("Failed to decode reference ThumbHash")
    }
    XCTAssertEqual(decoded.width, 32)
    XCTAssertEqual(decoded.height, 32)
    XCTAssertEqual(decoded.rgba.count, 32 * 32 * 4)
    // Cross-check exact pixels against reference thumbhash.js decoder output.
    XCTAssertEqual(decoded.rgba[0], 255)
    XCTAssertEqual(decoded.rgba[1], 0)
    XCTAssertEqual(decoded.rgba[2], 52)
    XCTAssertEqual(decoded.rgba[3], 255)
    let midOff = (16 * 32 + 16) * 4
    XCTAssertEqual(decoded.rgba[midOff], 102)
    XCTAssertEqual(decoded.rgba[midOff + 1], 138)
    XCTAssertEqual(decoded.rgba[midOff + 2], 180)
    XCTAssertEqual(decoded.rgba[midOff + 3], 255)

    // Invalid inputs return nil safely.
    XCTAssertNil(VisualizerPalette.decodeThumbHash(""))
    XCTAssertNil(VisualizerPalette.decodeThumbHash("not-valid-base64!!!"))
    XCTAssertNil(VisualizerPalette.decodeThumbHash("AAAA"))

    let pal = VisualizerPalette.extract(fromRGBA: decoded.rgba, fallbackHex: "#dc2d5a")
    let groundLuma = pal.ground.x * 0.2126 + pal.ground.y * 0.7152 + pal.ground.z * 0.0722
    let accentLuma = pal.accent.x * 0.2126 + pal.accent.y * 0.7152 + pal.accent.z * 0.0722
    XCTAssertLessThan(groundLuma, 0.22)
    XCTAssertGreaterThan(accentLuma, 0.45)

    // Hex parsing.
    guard let fromHex = VisualizerPalette.fromHexStrings(["#101520", "#3060c0", "#b04090", "#66e0f0"]) else {
      return XCTFail("Expected valid hex palette")
    }
    XCTAssertEqual(fromHex.ground.x, 16.0 / 255.0, accuracy: 1e-4)
    XCTAssertEqual(fromHex.accent.z, 240.0 / 255.0, accuracy: 1e-4)
  }

  // MARK: - Real GPU Metal Offscreen Rendering (All 6 Modes)

  func testUniformStructIs192Bytes() {
    XCTAssertEqual(MemoryLayout<VisualizerUniforms>.size, 192)
    XCTAssertEqual(MemoryLayout<VisualizerUniforms>.stride, 192)
    XCTAssertEqual(MemoryLayout<VisualizerUniforms>.alignment, 16)
  }

  func testMetalRendererCompilesAndRendersAllSixModesOnGPU() throws {
    guard let device = MTLCreateSystemDefaultDevice(),
          let queue = device.makeCommandQueue() else {
      throw XCTSkip("No Metal GPU device available on this host")
    }

    let renderer = try MetalVisualizerRenderer(device: device)

    // Upload decoded ThumbHash as cover artwork so cover-stage exercises uCoverTex.
    let cover = try XCTUnwrap(VisualizerPalette.decodeThumbHash("4hYGbzRwenZ4eIiHh4iHiIh493iIj4gI"))
    renderer.updateCoverRGBA(cover.rgba, width: cover.width, height: cover.height)
    let palette = VisualizerPalette.extract(fromRGBA: cover.rgba)

    let width = 128
    let height = 128
    let texDesc = MTLTextureDescriptor.texture2DDescriptor(
      pixelFormat: .bgra8Unorm,
      width: width,
      height: height,
      mipmapped: false
    )
    texDesc.usage = [.renderTarget, .shaderRead]
    #if os(macOS)
    texDesc.storageMode = device.hasUnifiedMemory ? .shared : .managed
    #else
    texDesc.storageMode = .shared
    #endif
    let targetTexture = try XCTUnwrap(device.makeTexture(descriptor: texDesc))

    // Populate a rich, energetic synthetic audio frame.
    let processor = VisualizerAudioProcessor()
    var audioFrame = VisualizerFrame()
    let beat = VisualizerBeatState.compute(
      positionMs: 12_250,
      input: VisualizerBeatInput(bpm: 126, beatOffsetMs: 250, energy: 0.88, danceability: 0.82, camelot: "8A")
    )
    for i in 0..<8 {
      processor.synthesize(timeSec: Double(i) * 0.033, beat: beat, playing: true, dtSec: 0.033, into: &audioFrame)
    }

    XCTAssertEqual(VisualizerMode.allCases.count, 6)
    var pixelBytes = [UInt8](repeating: 0, count: width * height * 4)

    for mode in VisualizerMode.allCases {
      // Explicit shader compile verification with zero errors.
      try renderer.warmPipeline(for: mode, pixelFormat: .bgra8Unorm)

      // Render 3 frames per mode so ping-pong feedback passes and sonic-ridge history rows execute.
      for frameIndex in 0..<3 {
        let cmdBuffer = try XCTUnwrap(queue.makeCommandBuffer())
        let params = MetalVisualizerRenderer.RenderParams(
          timeSec: 1.5 + Float(frameIndex) * 0.04,
          dtSec: 0.04,
          playing: true,
          reducedMotion: false,
          overlayDim: 0,
          ambient: false,
          lightMode: false,
          quality: 1.0,
          frame: audioFrame,
          beat: beat,
          palette: palette
        )
        let ok = renderer.encode(
          into: cmdBuffer,
          targetTexture: targetTexture,
          mode: mode,
          width: width,
          height: height,
          scale: 2.0,
          params: params
        )
        XCTAssertTrue(ok, "Mode \(mode.rawValue) failed to encode: \(String(describing: renderer.lastError))")
        XCTAssertNil(renderer.lastError, "Mode \(mode.rawValue) reported error")

        #if os(macOS)
        if targetTexture.storageMode == .managed, let blit = cmdBuffer.makeBlitCommandEncoder() {
          blit.synchronize(resource: targetTexture)
          blit.endEncoding()
        }
        #endif

        cmdBuffer.commit()
        cmdBuffer.waitUntilCompleted()
        XCTAssertEqual(cmdBuffer.status, .completed, "Command buffer failed for \(mode.rawValue)")
        XCTAssertNil(cmdBuffer.error, "GPU error for \(mode.rawValue): \(String(describing: cmdBuffer.error))")
      }

      targetTexture.getBytes(
        &pixelBytes,
        bytesPerRow: width * 4,
        from: MTLRegionMake2D(0, 0, width, height),
        mipmapLevel: 0
      )

      var maxChannel: UInt8 = 0
      var nonBlackPixels = 0
      var sumLuma: Double = 0
      var opaqueCount = 0
      for i in stride(from: 0, to: pixelBytes.count, by: 4) {
        let b = pixelBytes[i]
        let g = pixelBytes[i + 1]
        let r = pixelBytes[i + 2]
        let a = pixelBytes[i + 3]
        if a == 255 { opaqueCount += 1 }
        let peak = max(r, max(g, b))
        if peak > maxChannel { maxChannel = peak }
        if peak > 8 { nonBlackPixels += 1 }
        sumLuma += (Double(r) * 0.2126 + Double(g) * 0.7152 + Double(b) * 0.0722)
      }

      let pixelCount = width * height
      XCTAssertEqual(opaqueCount, pixelCount, "Mode \(mode.rawValue) should output opaque alpha")
      XCTAssertGreaterThan(maxChannel, 24, "Mode \(mode.rawValue) rendered completely black/empty")
      XCTAssertGreaterThan(nonBlackPixels, pixelCount / 8, "Mode \(mode.rawValue) had too few visible pixels")
      XCTAssertGreaterThan(sumLuma / Double(pixelCount), 4.0, "Mode \(mode.rawValue) mean luma too dark")
    }

    // Also verify lightMode + overlayDim legibility path renders cleanly on GPU.
    let lightCmd = try XCTUnwrap(queue.makeCommandBuffer())
    let lightParams = MetalVisualizerRenderer.RenderParams(
      timeSec: 2.0,
      dtSec: 1.0 / 60.0,
      playing: true,
      reducedMotion: true,
      overlayDim: 0.6,
      ambient: true,
      lightMode: true,
      quality: 0.7,
      frame: audioFrame,
      beat: beat,
      palette: palette
    )
    XCTAssertTrue(renderer.encode(
      into: lightCmd,
      targetTexture: targetTexture,
      mode: .liquidAura,
      width: width,
      height: height,
      scale: 1.5,
      params: lightParams
    ))
    #if os(macOS)
    if targetTexture.storageMode == .managed, let blit = lightCmd.makeBlitCommandEncoder() {
      blit.synchronize(resource: targetTexture)
      blit.endEncoding()
    }
    #endif
    lightCmd.commit()
    lightCmd.waitUntilCompleted()
    XCTAssertEqual(lightCmd.status, .completed)

    targetTexture.getBytes(
      &pixelBytes,
      bytesPerRow: width * 4,
      from: MTLRegionMake2D(0, 0, width, height),
      mipmapLevel: 0
    )
    // Light mode produces bright pastel ground (> 160 average channel value).
    var avgBright: Double = 0
    for i in stride(from: 0, to: pixelBytes.count, by: 4) {
      avgBright += (Double(pixelBytes[i]) + Double(pixelBytes[i + 1]) + Double(pixelBytes[i + 2])) / 3.0
    }
    XCTAssertGreaterThan(avgBright / Double(width * height), 150.0)
  }
}
