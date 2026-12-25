import XCTest
@testable import SquirmyAudioCore

final class MilkdropAudioTests: XCTestCase {
  func testPCMConversionMapsRangeAndStereoChronologically() throws {
    let rate = 48_000.0
    let meter = SpectrumMeter(requireObserver: true)
    meter.beginObserving(visualizer: true)

    // Left carries a 440 Hz tone, right is inverted (-left), so mono cancels to ~0.
    var stereo = [Float](repeating: 0, count: 4096 * 2)
    for i in 0..<4096 {
      let v = Float(sin(2.0 * Double.pi * 440.0 * Double(i) / rate)) * 0.8
      stereo[i * 2] = v
      stereo[i * 2 + 1] = -v
    }
    meter.analyze(stereo[...], at: 0, sampleRate: rate)
    meter.setClock(frame: 3072, rate: 1, sampleRate: rate, at: 0)

    let frame = try XCTUnwrap(meter.visualizerFrame(at: 0))
    XCTAssertEqual(frame.pcmLeft.count, VisualizerFrame.pcmSampleCount)
    XCTAssertEqual(frame.pcmRight.count, VisualizerFrame.pcmSampleCount)
    // Summary still never leaks raw PCM.
    XCTAssertEqual(frame.summary.count, 40)

    // Verify chronological continuity (no wrap discontinuity) by checking smooth first derivative.
    var maxDelta: Float = 0
    for i in 1..<frame.pcmLeft.count {
      maxDelta = max(maxDelta, abs(frame.pcmLeft[i] - frame.pcmLeft[i - 1]))
    }
    let expectedMaxStep = Float(2.0 * Double.pi * 440.0 / rate * 0.8) + 0.01
    XCTAssertLessThan(maxDelta, expectedMaxStep)

    let levels = try XCTUnwrap(MilkdropAudioLevels.fromPCM(frame: frame))
    XCTAssertEqual(levels.timeByteArray.count, MilkdropAudioLevels.fftSize)
    XCTAssertEqual(levels.timeByteArrayL.count, MilkdropAudioLevels.fftSize)
    XCTAssertEqual(levels.timeByteArrayR.count, MilkdropAudioLevels.fftSize)

    // Mono cancels to 128 across the entire buffer while L and R have full swing.
    XCTAssertTrue(levels.timeByteArray.allSatisfy { $0 == 128 })
    let minL = levels.timeByteArrayL.min() ?? 128
    let maxL = levels.timeByteArrayL.max() ?? 128
    XCTAssertLessThan(minL, 40)
    XCTAssertGreaterThan(maxL, 215)
    for i in 0..<MilkdropAudioLevels.fftSize {
      XCTAssertEqual(Int(levels.timeByteArrayL[i]) + Int(levels.timeByteArrayR[i]), 256, accuracy: 1)
    }
  }

  func testPCMConversionClampsExtremeAndNonFiniteSamples() {
    var left = [Float](repeating: 0, count: MilkdropAudioLevels.fftSize)
    var right = [Float](repeating: 0, count: MilkdropAudioLevels.fftSize)
    left[0] = 2.5
    right[0] = -3.0
    left[1] = .nan
    right[1] = .infinity
    left[2] = 1.0
    right[2] = 1.0
    left[3] = -1.0
    right[3] = -1.0

    var out = MilkdropAudioLevels()
    XCTAssertTrue(MilkdropAudioLevels.fillFromPCM(left: left, right: right, into: &out))
    XCTAssertEqual(out.timeByteArrayL[0], 255)
    XCTAssertEqual(out.timeByteArrayR[0], 1)
    XCTAssertEqual(out.timeByteArray[0], 128)
    XCTAssertEqual(out.timeByteArrayL[1], 128)
    XCTAssertEqual(out.timeByteArrayR[1], 128)
    XCTAssertEqual(out.timeByteArray[2], 255)
    XCTAssertEqual(out.timeByteArray[3], 1)

    // Wrong length returns false without crashing.
    XCTAssertFalse(MilkdropAudioLevels.fillFromPCM(left: [0], right: [0], into: &out))
  }

  func testRemoteFrameHasEmptyPCM() throws {
    let remote = try XCTUnwrap(VisualizerFrame(remote: Array(repeating: 0.25, count: 40)))
    XCTAssertTrue(remote.pcmLeft.isEmpty)
    XCTAssertTrue(remote.pcmRight.isEmpty)
    XCTAssertNil(MilkdropAudioLevels.fromPCM(frame: remote))
  }

  func testSynthSilenceProducesFlatCenteredBytes() {
    let synth = MilkdropWaveformSynth()
    let levels = synth.synthesize(bands: Array(repeating: 0, count: 64), dtSeconds: 1.0 / 60.0)
    XCTAssertTrue(levels.timeByteArray.allSatisfy { $0 == 128 })
    XCTAssertTrue(levels.timeByteArrayL.allSatisfy { $0 == 128 })
    XCTAssertTrue(levels.timeByteArrayR.allSatisfy { $0 == 128 })
  }

  func testSynthRespondsToSpectrumAndStereoBalance() {
    let synth = MilkdropWaveformSynth()
    var bands = [Float](repeating: 0, count: 64)
    for i in 4..<16 { bands[i] = 0.9 }
    let first = synth.synthesize(
      bands: bands,
      onset: 0.6,
      leftRms: 0.9,
      rightRms: 0.1,
      width: 0.8,
      dtSeconds: 1.0 / 60.0
    )
    let swingL = (first.timeByteArrayL.max() ?? 128) - (first.timeByteArrayL.min() ?? 128)
    let swingR = (first.timeByteArrayR.max() ?? 128) - (first.timeByteArrayR.min() ?? 128)
    XCTAssertGreaterThan(swingL, 60)
    XCTAssertGreaterThan(swingL, swingR)

    // Advancing dt produces a smoothly evolved (different) phase-coherent waveform.
    let second = synth.synthesize(
      bands: bands,
      onset: 0.0,
      leftRms: 0.9,
      rightRms: 0.1,
      width: 0.8,
      dtSeconds: 1.0 / 60.0
    )
    XCTAssertNotEqual(first.timeByteArray, second.timeByteArray)
  }

  func testSynthMatchesDirectSinReference() {
    // Verify trigonometric recurrence matches direct sin() within +/- 1 LSB.
    let synth = MilkdropWaveformSynth()
    var bands = [Float](repeating: 0, count: 32)
    bands[2] = 0.75
    bands[12] = 0.85
    bands[25] = 0.65
    let out = synth.synthesize(bands: bands, onset: 0.2, leftRms: 0.6, rightRms: 0.5, width: 0.5, dtSeconds: 0.016)

    // Spot-check sample 1023 (maximum recurrence depth) directly against Double sin().
    let twoPi = Double.pi * 2.0
    let sampleRate = 44_100.0
    let t = 1023.0 / sampleRate
    var refL = 0.0
    var refR = 0.0
    var energySum = 0.0
    for k in 0..<32 {
      let amp = Double(bands[k]) * Double(bands[k])
      energySum += amp
      if amp < 1e-4 { continue }
      let freq = 20.0 * pow(800.0, (Double(k) + 0.5) / 32.0)
      let initPhase = (Double(k) * 2.399963229728653).truncatingRemainder(dividingBy: twoPi)
      let phase = (initPhase + twoPi * freq * 0.016).truncatingRemainder(dividingBy: twoPi)
      let shift = 0.5 * (0.15 + 1.15 * (Double(k) / 31.0)) * Double.pi * 0.5
      refL += amp * sin(phase + twoPi * freq * t - shift)
      refR += amp * sin(phase + twoPi * freq * t + shift)
    }
    let norm = 0.85 / max(1.8, sqrt(energySum * 2.2))
    let balL = min(1.35, 2.0 * 0.6 / 1.1)
    let balR = min(1.35, 2.0 * 0.5 / 1.1)
    let expectedL = MilkdropAudioLevels.clampByte(tanh(refL * norm * balL))
    let expectedR = MilkdropAudioLevels.clampByte(tanh(refR * norm * balR))
    XCTAssertEqual(Int(out.timeByteArrayL[1023]), Int(expectedL), accuracy: 1)
    XCTAssertEqual(Int(out.timeByteArrayR[1023]), Int(expectedR), accuracy: 1)
  }
}
