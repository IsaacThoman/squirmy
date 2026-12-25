import Foundation

/// 1024-sample byte time-domain waveforms (`0...255`, centered at `128`) expected by Butterchurn.
struct MilkdropAudioLevels: Equatable {
  static let fftSize = 1024

  var timeByteArray: [UInt8]
  var timeByteArrayL: [UInt8]
  var timeByteArrayR: [UInt8]

  init(repeating value: UInt8 = 128) {
    timeByteArray = [UInt8](repeating: value, count: Self.fftSize)
    timeByteArrayL = [UInt8](repeating: value, count: Self.fftSize)
    timeByteArrayR = [UInt8](repeating: value, count: Self.fftSize)
  }

  static let silent = MilkdropAudioLevels(repeating: 128)

  mutating func fillSilence() {
    for i in 0..<Self.fftSize {
      timeByteArray[i] = 128
      timeByteArrayL[i] = 128
      timeByteArrayR[i] = 128
    }
  }

  @inline(__always)
  static func clampByte(_ value: Double) -> UInt8 {
    guard value.isFinite else { return 128 }
    let rounded = Int((128.0 + value * 127.0).rounded())
    if rounded <= 0 { return 0 }
    if rounded >= 255 { return 255 }
    return UInt8(rounded)
  }

  /// Converts genuine local 1024-sample stereo PCM float arrays (`-1...1`) into centered `UInt8`
  /// waveforms without allocating when writing into a pre-allocated buffer.
  @discardableResult
  static func fillFromPCM(left: [Float], right: [Float], into levels: inout MilkdropAudioLevels) -> Bool {
    guard left.count == Self.fftSize, right.count == Self.fftSize else { return false }
    for i in 0..<Self.fftSize {
      let rawL = Double(left[i])
      let rawR = Double(right[i])
      let l = rawL.isFinite ? max(-1.0, min(1.0, rawL)) : 0.0
      let r = rawR.isFinite ? max(-1.0, min(1.0, rawR)) : 0.0
      let m = 0.5 * (l + r)
      levels.timeByteArray[i] = clampByte(m)
      levels.timeByteArrayL[i] = clampByte(l)
      levels.timeByteArrayR[i] = clampByte(r)
    }
    return true
  }

  static func fromPCM(frame: VisualizerFrame) -> MilkdropAudioLevels? {
    var out = MilkdropAudioLevels()
    guard fillFromPCM(left: frame.pcmLeft, right: frame.pcmRight, into: &out) else { return nil }
    return out
  }
}

/// Synthesizes a phase-coherent stereo 1024-sample PCM waveform (`UInt8` centered at 128) from
/// Squirmy's 32- or 64-band `SVIS` / socket visualizer features so MilkDrop reacts cleanly during
/// remote playback (Connect / Listen Together) without streaming raw audio.
/// Mirrors `packages/client-core/src/milkdrop-audio.ts`.
final class MilkdropWaveformSynth {
  static let fftSize = MilkdropAudioLevels.fftSize
  private static let bandCount = 32
  private static let sampleRate = 44_100.0
  private static let twoPi = Double.pi * 2.0

  // Log-spaced center frequencies across 20 Hz..16 kHz matching SVIS's 32 bands.
  private static let bandFrequencies: [Double] = (0..<bandCount).map { index in
    20.0 * pow(800.0, (Double(index) + 0.5) / Double(bandCount))
  }

  private static let bandOmegas: [Double] = bandFrequencies.map { twoPi * $0 / sampleRate }
  private static let bandCosStep: [Double] = bandOmegas.map { cos($0) }
  private static let bandSinStep: [Double] = bandOmegas.map { sin($0) }

  // Golden-ratio initial phase spread avoids an unnatural impulse spike at t = 0.
  private static let initialPhases: [Double] = (0..<bandCount).map { index in
    (Double(index) * 2.399963229728653).truncatingRemainder(dividingBy: twoPi)
  }

  private(set) var levels = MilkdropAudioLevels()
  private var phases = initialPhases
  private var amplitudes = [Double](repeating: 0, count: bandCount)
  private var scratchL = [Double](repeating: 0, count: fftSize)
  private var scratchR = [Double](repeating: 0, count: fftSize)

  init() {
    reset()
  }

  func reset() {
    phases = Self.initialPhases
    for k in 0..<Self.bandCount { amplitudes[k] = 0 }
    levels.fillSilence()
  }

  @inline(__always)
  private static func clamp01(_ value: Double) -> Double {
    guard value.isFinite else { return 0 }
    if value <= 0 { return 0 }
    if value >= 1 { return 1 }
    return value
  }

  @discardableResult
  func synthesize(frame: VisualizerFrame, dtSeconds: Double) -> MilkdropAudioLevels {
    synthesize(
      bands: frame.bands,
      onset: frame.onset,
      leftRms: frame.leftRms,
      rightRms: frame.rightRms,
      width: frame.width,
      dtSeconds: dtSeconds
    )
  }

  @discardableResult
  func synthesize(
    bands: [Float],
    onset: Float = 0,
    leftRms: Float = 0,
    rightRms: Float = 0,
    width: Float = 0,
    dtSeconds: Double
  ) -> MilkdropAudioLevels {
    let dt = dtSeconds.isFinite ? max(0.0, min(0.1, dtSeconds)) : 0.0
    let bandLen = bands.count
    var energySum = 0.0

    for k in 0..<Self.bandCount {
      var level = 0.0
      if bandLen >= Self.bandCount {
        let start = (k * bandLen) / Self.bandCount
        let end = max(start + 1, ((k + 1) * bandLen) / Self.bandCount)
        for j in start..<end {
          level = max(level, Self.clamp01(Double(bands[j])))
        }
      } else if bandLen > 0 {
        level = Self.clamp01(Double(bands[(k * bandLen) / Self.bandCount]))
      }
      let amp = level * level
      amplitudes[k] = amp
      energySum += amp
    }

    let clampedOnset = Self.clamp01(Double(onset))
    if energySum < 1e-6 && clampedOnset < 1e-6 {
      levels.fillSilence()
      return levels
    }

    let clampedWidth = Self.clamp01(Double(width))
    let clampedLeftRms = Self.clamp01(Double(leftRms))
    let clampedRightRms = Self.clamp01(Double(rightRms))
    let stereoRms = clampedLeftRms + clampedRightRms
    let leftBalance = stereoRms > 1e-4 ? min(1.35, (2.0 * clampedLeftRms) / stereoRms) : 1.0
    let rightBalance = stereoRms > 1e-4 ? min(1.35, (2.0 * clampedRightRms) / stereoRms) : 1.0

    let norm = 0.85 / max(1.8, sqrt(energySum * 2.2))

    for k in 0..<Self.bandCount {
      phases[k] = (phases[k] + Self.twoPi * Self.bandFrequencies[k] * dt)
        .truncatingRemainder(dividingBy: Self.twoPi)
    }

    for n in 0..<Self.fftSize {
      scratchL[n] = 0
      scratchR[n] = 0
    }

    // Band-outer accumulation with trigonometric recurrence: mathematically identical to per-sample
    // sin(phase + omega * n) while avoiding 32k trig evaluations per frame.
    let invBandSpan = 1.0 / Double(Self.bandCount - 1)
    for k in 0..<Self.bandCount {
      let amp = amplitudes[k]
      if amp < 1e-4 { continue }
      let basePhase = phases[k]
      let stereoShift = clampedWidth * (0.15 + 1.15 * (Double(k) * invBandSpan)) * Double.pi * 0.5
      let dCos = Self.bandCosStep[k]
      let dSin = Self.bandSinStep[k]
      var sL = sin(basePhase - stereoShift)
      var cL = cos(basePhase - stereoShift)
      var sR = sin(basePhase + stereoShift)
      var cR = cos(basePhase + stereoShift)
      for n in 0..<Self.fftSize {
        scratchL[n] += amp * sL
        scratchR[n] += amp * sR
        let nextSL = sL * dCos + cL * dSin
        cL = cL * dCos - sL * dSin
        sL = nextSL
        let nextSR = sR * dCos + cR * dSin
        cR = cR * dCos - sR * dSin
        sR = nextSR
      }
    }

    let onsetGain = clampedOnset * 0.28
    if onsetGain > 1e-4 {
      let phase18 = phases[18]
      let rightScale = 1.0 - clampedWidth * 0.35
      for n in 0..<256 {
        let env = (1.0 - Double(n) / 256.0) * onsetGain
        let transient = sin(Double(n) * 0.37 + phase18) * env
        scratchL[n] += transient
        scratchR[n] += transient * rightScale
      }
    }

    let scaleL = norm * leftBalance
    let scaleR = norm * rightBalance
    for n in 0..<Self.fftSize {
      let l = tanh(scratchL[n] * scaleL)
      let r = tanh(scratchR[n] * scaleR)
      let m = 0.5 * (l + r)
      levels.timeByteArray[n] = MilkdropAudioLevels.clampByte(m)
      levels.timeByteArrayL[n] = MilkdropAudioLevels.clampByte(l)
      levels.timeByteArrayR[n] = MilkdropAudioLevels.clampByte(r)
    }

    return levels
  }
}
