import Foundation
import Metal
import simd
#if canImport(CoreGraphics)
import CoreGraphics
#endif

// MARK: - Modes

public enum VisualizerMode: String, CaseIterable, Sendable {
  case liquidAura = "liquid-aura"
  case feedbackWarp = "feedback-warp"
  case studioScope = "studio-scope"
  case sonicRidge = "sonic-ridge"
  case harmonicCymatics = "harmonic-cymatics"
  case coverStage = "cover-stage"

  public var usesFeedback: Bool {
    self == .feedbackWarp || self == .studioScope
  }

  public var usesHistory: Bool {
    self == .sonicRidge
  }

  public var usesCover: Bool {
    self == .coverStage
  }

  public var usesStereo: Bool {
    self == .feedbackWarp || self == .studioScope
  }

  public var ambientCapable: Bool {
    self == .liquidAura || self == .coverStage
  }
}

// MARK: - GPU Uniforms (192 bytes, matches MSL `struct Uniforms` at [[buffer(0)]])

public struct VisualizerUniforms: Sendable {
  /// xy = pixels (w, h), z = scale (dpr), w = aspect (w / h)
  public var uResolution: SIMD4<Float>
  /// x = timeSec, y = dtSec, z = playing (0..1), w = reducedMotion (0..1)
  public var uTime: SIMD4<Float>
  /// x = subBass, y = bass, z = mid, w = high
  public var uBands: SIMD4<Float>
  /// x = vocal, y = energy, z = onset, w = centroid
  public var uFeatures: SIMD4<Float>
  /// x = stereoWidth, y = rmsL, z = rmsR, w = overlayDim (0..1)
  public var uStereo: SIMD4<Float>
  /// x = beatPhase, y = beatPulse, z = barPhase, w = phraseIndex
  public var uBeat: SIMD4<Float>
  /// x = trackEnergy, y = danceability, z = sectionState (0/1/2), w = keyIndex (0..23)
  public var uTrack: SIMD4<Float>
  /// Deep ground color (rgb, 1)
  public var uPalette0: SIMD4<Float>
  /// Primary dominant cover color (rgb, 1)
  public var uPalette1: SIMD4<Float>
  /// Secondary vibrant cover color (rgb, 1)
  public var uPalette2: SIMD4<Float>
  /// Bright accent / highlight color (rgb, 1)
  public var uPalette3: SIMD4<Float>
  /// x = hasCover, y = isAmbient, z = quality, w = lightMode
  public var uFlags: SIMD4<Float>

  public init(
    uResolution: SIMD4<Float> = .zero,
    uTime: SIMD4<Float> = .zero,
    uBands: SIMD4<Float> = .zero,
    uFeatures: SIMD4<Float> = .zero,
    uStereo: SIMD4<Float> = .zero,
    uBeat: SIMD4<Float> = .zero,
    uTrack: SIMD4<Float> = .zero,
    uPalette0: SIMD4<Float> = SIMD4(0.05, 0.06, 0.11, 1),
    uPalette1: SIMD4<Float> = SIMD4(0.22, 0.34, 0.68, 1),
    uPalette2: SIMD4<Float> = SIMD4(0.68, 0.28, 0.62, 1),
    uPalette3: SIMD4<Float> = SIMD4(0.42, 0.88, 0.94, 1),
    uFlags: SIMD4<Float> = .zero
  ) {
    self.uResolution = uResolution
    self.uTime = uTime
    self.uBands = uBands
    self.uFeatures = uFeatures
    self.uStereo = uStereo
    self.uBeat = uBeat
    self.uTrack = uTrack
    self.uPalette0 = uPalette0
    self.uPalette1 = uPalette1
    self.uPalette2 = uPalette2
    self.uPalette3 = uPalette3
    self.uFlags = uFlags
  }
}

// MARK: - Beat Grid & Musical Key

public struct VisualizerBeatInput: Equatable, Sendable {
  public var bpm: Double?
  public var beatOffsetMs: Double?
  public var energy: Double?
  public var danceability: Double?
  public var introEndMs: Double?
  public var outroStartMs: Double?
  public var keyIndex: Int?
  public var camelot: String?
  public var key: String?

  public init(
    bpm: Double? = nil,
    beatOffsetMs: Double? = nil,
    energy: Double? = nil,
    danceability: Double? = nil,
    introEndMs: Double? = nil,
    outroStartMs: Double? = nil,
    keyIndex: Int? = nil,
    camelot: String? = nil,
    key: String? = nil
  ) {
    self.bpm = bpm
    self.beatOffsetMs = beatOffsetMs
    self.energy = energy
    self.danceability = danceability
    self.introEndMs = introEndMs
    self.outroStartMs = outroStartMs
    self.keyIndex = keyIndex
    self.camelot = camelot
    self.key = key
  }
}

public struct VisualizerBeatState: Equatable, Sendable {
  public let bpm: Double
  public let beatLocked: Bool
  /// 0..1 within current beat.
  public let beatPhase: Float
  /// 0..1 sharp exponential envelope peaking on each beat.
  public let beatPulse: Float
  /// 0..1 within a 4-beat bar.
  public let barPhase: Float
  /// Monotonic 4-bar phrase index.
  public let phraseIndex: Int
  /// 0 = intro, 1 = body, 2 = outro.
  public let sectionState: Int
  /// 0..1 track-level energy.
  public let trackEnergy: Float
  /// 0..1 track-level danceability.
  public let danceability: Float
  /// 0..23 Camelot/key index (0..11 minor 1A..12A, 12..23 major 1B..12B).
  public let keyIndex: Int

  private static let pitchClasses: [String: Int] = [
    "c": 0, "b#": 0,
    "c#": 1, "db": 1,
    "d": 2,
    "d#": 3, "eb": 3,
    "e": 4, "fb": 4,
    "f": 5, "e#": 5,
    "f#": 6, "gb": 6,
    "g": 7,
    "g#": 8, "ab": 8,
    "a": 9,
    "a#": 10, "bb": 10,
    "b": 11, "cb": 11,
  ]
  private static let minorPcToWheel = [4, 11, 6, 1, 8, 3, 10, 5, 0, 7, 2, 9]
  private static let majorPcToWheel = [7, 2, 9, 4, 11, 6, 1, 8, 3, 10, 5, 0]

  /// Parses Camelot notation ("8A", "11B") or musical key ("A minor", "F# major") into 0..23.
  /// Defaults to 7 (8A / A minor).
  public static func parseKeyIndex(camelot: String? = nil, key: String? = nil) -> Int {
    if let camelot {
      let trimmed = camelot.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
      if trimmed.count >= 2, let last = trimmed.last, (last == "A" || last == "B") {
        let numPart = trimmed.dropLast().trimmingCharacters(in: .whitespaces)
        if let num = Int(numPart), (1...12).contains(num) {
          return (num - 1) + (last == "B" ? 12 : 0)
        }
      }
    }
    if let key {
      let cleaned = key
        .trimmingCharacters(in: .whitespacesAndNewlines)
        .lowercased()
        .replacingOccurrences(of: "♯", with: "#")
        .replacingOccurrences(of: "♭", with: "b")
      if !cleaned.isEmpty {
        let chars = Array(cleaned)
        if ("a"..."g").contains(chars[0]) {
          var idx = 1
          var pitch = String(chars[0])
          if idx < chars.count && (chars[idx] == "#" || chars[idx] == "b") {
            pitch.append(chars[idx])
            idx += 1
          }
          let rest = String(chars[idx...]).trimmingCharacters(in: .whitespaces)
          if let pc = pitchClasses[pitch] {
            if rest.isEmpty || rest == "maj" || rest == "major" {
              return 12 + majorPcToWheel[pc]
            }
            if rest == "m" || rest == "min" || rest == "minor" {
              return minorPcToWheel[pc]
            }
          }
        }
      }
    }
    return 7
  }

  /// Computes beat phase, bar phase, phrase index, and song section state from playback position.
  public static func compute(positionMs: Double, input: VisualizerBeatInput? = nil) -> VisualizerBeatState {
    let rawBpm = input?.bpm
    let hasRealBpm = rawBpm.map { $0.isFinite && $0 >= 40 && $0 <= 240 } ?? false
    let bpm = hasRealBpm ? rawBpm! : 120.0
    let beatMs = 60_000.0 / bpm
    let offset = (input?.beatOffsetMs.flatMap { $0.isFinite ? $0 : nil }) ?? 0.0
    let safePos = positionMs.isFinite ? positionMs : 0.0
    let beatsElapsed = max(0.0, (safePos - offset) / beatMs)
    let beatPhase = Float(beatsElapsed - floor(beatsElapsed))
    let beatPulse = Float(exp(-Double(beatPhase) * 6.5))
    let barBeats = beatsElapsed / 4.0
    let barPhase = Float(barBeats - floor(barBeats))
    let phraseIndex = Int(floor(beatsElapsed / 16.0))

    let sectionState: Int
    if let introEnd = input?.introEndMs, introEnd.isFinite, introEnd > 0, safePos < introEnd {
      sectionState = 0
    } else if let outroStart = input?.outroStartMs, outroStart.isFinite, outroStart > 0, safePos >= outroStart {
      sectionState = 2
    } else {
      sectionState = 1
    }

    let resolvedKeyIndex: Int
    if let explicit = input?.keyIndex {
      resolvedKeyIndex = max(0, min(23, explicit))
    } else {
      resolvedKeyIndex = parseKeyIndex(camelot: input?.camelot, key: input?.key)
    }

    let trackEnergy = clamp01(Float((input?.energy.flatMap { $0.isFinite ? $0 : nil }) ?? 0.55))
    let danceability = clamp01(Float((input?.danceability.flatMap { $0.isFinite ? $0 : nil }) ?? 0.5))

    return VisualizerBeatState(
      bpm: bpm,
      beatLocked: hasRealBpm && input?.beatOffsetMs != nil,
      beatPhase: beatPhase,
      beatPulse: beatPulse,
      barPhase: barPhase,
      phraseIndex: phraseIndex,
      sectionState: sectionState,
      trackEnergy: trackEnergy,
      danceability: danceability,
      keyIndex: resolvedKeyIndex
    )
  }
}

// MARK: - Visualizer Audio Frame & Feature Processor

public struct VisualizerFrame: Sendable {
  public static let spectrumBins = 64
  public static let waveformSamples = 128

  public var spectrum: [Float]
  public var peaks: [Float]
  public var smoothSpectrum: [Float]
  public var prevSpectrum: [Float]
  public var waveformL: [Float]
  public var waveformR: [Float]
  public var subBass: Float
  public var bass: Float
  public var mid: Float
  public var vocal: Float
  public var high: Float
  public var energy: Float
  public var onset: Float
  public var centroid: Float
  public var stereoWidth: Float
  public var rmsL: Float
  public var rmsR: Float

  public init() {
    spectrum = [Float](repeating: 0, count: Self.spectrumBins)
    peaks = [Float](repeating: 0, count: Self.spectrumBins)
    smoothSpectrum = [Float](repeating: 0, count: Self.spectrumBins)
    prevSpectrum = [Float](repeating: 0, count: Self.spectrumBins)
    waveformL = [Float](repeating: 0, count: Self.waveformSamples)
    waveformR = [Float](repeating: 0, count: Self.waveformSamples)
    subBass = 0
    bass = 0
    mid = 0
    vocal = 0
    high = 0
    energy = 0
    onset = 0
    centroid = 0.35
    stereoWidth = 0.25
    rmsL = 0
    rmsR = 0
  }
}

/// Processes 64-band dB snapshots into adaptive normalized spectrum, peak caps, musical bands,
/// spectral flux onset, centroid, and stereo metrics; also synthesizes beat-grid fallback frames.
public final class VisualizerAudioProcessor {
  private static let dynamicRangeDb: Float = 36
  private static let floorDb: Float = -88
  private static let ceilingMinDb: Float = -52
  private static let ceilingDefaultDb: Float = -26

  private var ceilingDb: Float = ceilingDefaultDb
  private var rawDb = [Float](repeating: floorDb, count: VisualizerFrame.spectrumBins)
  private var prevMag = [Float](repeating: 0, count: VisualizerFrame.spectrumBins)
  private var peakHold = [Float](repeating: 0, count: VisualizerFrame.spectrumBins)
  private var peakVel = [Float](repeating: 0, count: VisualizerFrame.spectrumBins)
  private var fluxAvg: Float = 0.04
  private var onsetEnv: Float = 0

  public init() {}

  public func reset() {
    ceilingDb = Self.ceilingDefaultDb
    for i in 0..<VisualizerFrame.spectrumBins {
      rawDb[i] = Self.floorDb
      prevMag[i] = 0
      peakHold[i] = 0
      peakVel[i] = 0
    }
    fluxAvg = 0.04
    onsetEnv = 0
  }

  /// Updates `out` from a `SpectrumMeter` rich snapshot.
  public func update(from snapshot: RichSpectrumSnapshot, dtSec: Double, into out: inout VisualizerFrame) {
    update(
      bandsDb: snapshot.bandsDb,
      waveL: snapshot.waveL,
      waveR: snapshot.waveR,
      rmsL: snapshot.rmsL,
      rmsR: snapshot.rmsR,
      stereoWidth: snapshot.stereoWidth,
      dtSec: dtSec,
      into: &out
    )
  }

  /// Updates `out` from pre-binned 64-band dBFS levels and optional stereo waveforms.
  public func update(
    bandsDb: [Float],
    waveL: [Float]?,
    waveR: [Float]?,
    rmsL: Float? = nil,
    rmsR: Float? = nil,
    stereoWidth: Float? = nil,
    dtSec: Double,
    into out: inout VisualizerFrame
  ) {
    let dt = Float(min(max(dtSec, 1.0 / 240.0), 0.1))
    let bins = VisualizerFrame.spectrumBins
    var frameMaxDb = Self.floorDb
    let count = min(bandsDb.count, bins)
    for i in 0..<count {
      let db = bandsDb[i]
      let val = db.isFinite ? db : Self.floorDb
      rawDb[i] = val
      if val > frameMaxDb { frameMaxDb = val }
    }
    for i in count..<bins {
      rawDb[i] = Self.floorDb
    }

    let targetCeiling = max(frameMaxDb, Self.ceilingMinDb)
    if targetCeiling > ceilingDb {
      let rise = 1 - exp(-dt * 14)
      ceilingDb += (targetCeiling - ceilingDb) * rise
    } else {
      let fall = 1 - exp(-dt * 0.75)
      ceilingDb += (targetCeiling - ceilingDb) * fall
    }

    let floorVal = ceilingDb - Self.dynamicRangeDb
    let invRange = 1 / Self.dynamicRangeDb
    let specAttack = 1 - exp(-dt * 34)
    let specRelease = 1 - exp(-dt * 12)
    let smoothLerp = 1 - exp(-dt * 7.5)

    var flux: Float = 0
    var weightedFreq: Float = 0
    var magSum: Float = 0
    let invLastBin = 1 / Float(bins - 1)

    for i in 0..<bins {
      out.prevSpectrum[i] = out.spectrum[i]
      let norm = clamp01((rawDb[i] - floorVal) * invRange)
      let shaped = powf(norm, 1.12)
      let prev = out.spectrum[i]
      let next = prev + (shaped - prev) * (shaped > prev ? specAttack : specRelease)
      out.spectrum[i] = next
      out.smoothSpectrum[i] += (next - out.smoothSpectrum[i]) * smoothLerp

      if next >= peakHold[i] {
        peakHold[i] = next
        peakVel[i] = 0
      } else {
        peakVel[i] += dt * 1.45
        peakHold[i] = max(next, peakHold[i] - peakVel[i] * dt)
      }
      out.peaks[i] = peakHold[i]

      let diff = shaped - prevMag[i]
      if diff > 0 { flux += diff }
      prevMag[i] = shaped

      weightedFreq += Float(i) * invLastBin * next
      magSum += next
    }

    out.subBass = bandMean(out.spectrum, 0, 10)
    out.bass = bandMean(out.spectrum, 10, 24)
    out.mid = bandMean(out.spectrum, 24, 44)
    out.vocal = bandMean(out.spectrum, 26, 49)
    out.high = bandMean(out.spectrum, 44, 64)
    out.energy = clamp01(out.subBass * 0.25 + out.bass * 0.3 + out.mid * 0.28 + out.high * 0.17)
    out.centroid = magSum > 1e-4 ? clamp01(weightedFreq / magSum) : 0.35

    let normFlux = flux / Float(bins)
    fluxAvg += (normFlux - fluxAvg) * (1 - exp(-dt * 4))
    let rawSpike = max(0, (normFlux - fluxAvg * 1.32) * 8.5)
    if rawSpike > onsetEnv {
      onsetEnv = min(1, rawSpike)
    } else {
      onsetEnv *= exp(-dt * 9.5)
    }
    out.onset = clamp01(onsetEnv)

    updateWaveforms(waveL: waveL, waveR: waveR, rmsL: rmsL, rmsR: rmsR, stereoWidth: stereoWidth, into: &out)
  }

  /// Zero-bandwidth TrackSonic beat-grid synthesizer for paused, Atmos passthrough, or remote fallback.
  public func synthesize(
    timeSec: Double,
    beat: VisualizerBeatState,
    playing: Bool,
    dtSec: Double,
    into out: inout VisualizerFrame
  ) {
    let dt = Float(min(max(dtSec, 1.0 / 240.0), 0.1))
    let sectionScale: Float = beat.sectionState == 0 ? 0.68 : (beat.sectionState == 2 ? 0.62 : 1.0)
    let energyBase: Float = playing ? (0.35 + 0.65 * beat.trackEnergy) * sectionScale : 0.06
    let kick: Float = playing ? beat.beatPulse * (0.45 + 0.55 * beat.danceability) : 0
    let beatInBar = beat.barPhase * 4
    let distSnare = min(abs(beatInBar - 1), abs(beatInBar - 3))
    let snareHit: Float = playing && distSnare < 0.25
      ? exp(-distSnare * 18) * (0.4 + 0.6 * beat.trackEnergy)
      : 0

    let smoothLerp = 1 - exp(-dt * 8)
    let specLerp = 1 - exp(-dt * 18)
    let bins = VisualizerFrame.spectrumBins
    let t = Float(timeSec)

    for i in 0..<bins {
      out.prevSpectrum[i] = out.spectrum[i]
      let u = Float(i) / Float(bins - 1)
      let bassD = (u - 0.12) / 0.18
      let bassProfile = exp(-(bassD * bassD)) * (0.48 + 0.62 * kick)
      let midD = (u - 0.44) / 0.24
      let midSin = sin(t * 2.1 + u * 8.0)
      let midProfile = exp(-(midD * midD)) * (0.32 + 0.34 * midSin * midSin + 0.35 * snareHit)
      let highD = (u - 0.8) / 0.22
      let highSin = sin(t * 5.7 + Float(i) * 0.9)
      let highProfile = exp(-(highD * highD)) * (0.18 + 0.28 * highSin * highSin + 0.4 * snareHit)
      let target = clamp01((bassProfile + midProfile + highProfile) * energyBase)
      let next = out.spectrum[i] + (target - out.spectrum[i]) * specLerp
      out.spectrum[i] = next
      out.smoothSpectrum[i] += (next - out.smoothSpectrum[i]) * smoothLerp
      out.peaks[i] = next >= out.peaks[i] ? next : max(next, out.peaks[i] - dt * 0.45)
    }

    out.subBass = bandMean(out.spectrum, 0, 10)
    out.bass = bandMean(out.spectrum, 10, 24)
    out.mid = bandMean(out.spectrum, 24, 44)
    out.vocal = bandMean(out.spectrum, 26, 49)
    out.high = bandMean(out.spectrum, 44, 64)
    out.energy = clamp01(out.subBass * 0.25 + out.bass * 0.3 + out.mid * 0.28 + out.high * 0.17)
    out.onset = clamp01(max(kick * 0.78, snareHit * 0.92))
    out.centroid = clamp01(0.28 + 0.42 * out.high + 0.22 * out.mid)

    let amp: Float = playing ? 0.24 + 0.48 * out.energy : 0.03
    let f1 = Float(2.0 + Double(beat.keyIndex % 5) * 0.5)
    let f2 = f1 * 1.5
    let phase = Float(timeSec * (beat.bpm / 60.0) * Double.pi)
    let n = VisualizerFrame.waveformSamples
    let twoPiOverN = Float(Double.pi * 2.0) / Float(n)
    for i in 0..<n {
      let ang = Float(i) * twoPiOverN
      let l = sin(ang * f1 + phase) * 0.65 + sin(ang * f2 - phase * 1.3) * 0.35
      let r = sin(ang * f1 + phase + 0.65) * 0.65 + cos(ang * f2 + phase * 1.1) * 0.35
      out.waveformL[i] = max(-1, min(1, l * amp))
      out.waveformR[i] = max(-1, min(1, r * amp))
    }
    out.rmsL = clamp01(amp * 0.92)
    out.rmsR = clamp01(amp * 0.88)
    out.stereoWidth = playing ? 0.45 : 0.1
  }

  private func updateWaveforms(
    waveL: [Float]?,
    waveR: [Float]?,
    rmsL: Float?,
    rmsR: Float?,
    stereoWidth: Float?,
    into out: inout VisualizerFrame
  ) {
    let n = VisualizerFrame.waveformSamples
    guard let waveL, !waveL.isEmpty else {
      for i in 0..<n {
        out.waveformL[i] = 0
        out.waveformR[i] = 0
      }
      out.rmsL = rmsL.map(clamp01) ?? 0
      out.rmsR = rmsR.map(clamp01) ?? 0
      out.stereoWidth = stereoWidth.map(clamp01) ?? 0
      return
    }

    let hasStereo = waveR != nil && waveR!.count == waveL.count
    let right = hasStereo ? waveR! : waveL
    let len = waveL.count
    let trigger: Int
    let strideVal: Int
    if len == n {
      trigger = 0
      strideVal = 1
    } else {
      let span = min(len, 512)
      let maxSearch = max(0, len - span)
      var found = 0
      if maxSearch > 1 {
        for i in 1..<min(maxSearch, len - 2) {
          if waveL[i - 1] <= 0 && waveL[i] > 0 {
            found = i
            break
          }
        }
      }
      trigger = found
      strideVal = max(1, (len - trigger) / n)
    }

    var sumL2: Float = 0
    var sumR2: Float = 0
    var sumMid2: Float = 0
    var sumSide2: Float = 0
    for i in 0..<n {
      let idx = min(len - 1, trigger + i * strideVal)
      let l = max(-1, min(1, waveL[idx]))
      let r = max(-1, min(1, right[idx]))
      out.waveformL[i] = l
      out.waveformR[i] = r
      sumL2 += l * l
      sumR2 += r * r
      let mid = (l + r) * 0.5
      let side = (l - r) * 0.5
      sumMid2 += mid * mid
      sumSide2 += side * side
    }

    let invN = 1 / Float(n)
    out.rmsL = rmsL.map(clamp01) ?? clamp01(sqrt(sumL2 * invN) * 2.15)
    out.rmsR = rmsR.map(clamp01) ?? clamp01(sqrt(sumR2 * invN) * 2.15)
    if let stereoWidth {
      out.stereoWidth = clamp01(stereoWidth)
    } else if !hasStereo {
      out.stereoWidth = 0.18
    } else {
      let m = sqrt(sumMid2 * invN)
      let s = sqrt(sumSide2 * invN)
      out.stereoWidth = (m + s > 1e-5) ? clamp01((s / (m + s)) * 2.0) : 0
    }
  }
}

// MARK: - 48-Byte Binary Telemetry Codec & Jitter Buffer

public struct TelemetryFrame: Equatable, Sendable {
  public let serverTimeMs: Double
  public let playing: Bool
  public let stereoValid: Bool
  public let beatLocked: Bool
  public let bass: Float
  public let mid: Float
  public let high: Float
  public let onset: Float
  public let rmsL: Float
  public let rmsR: Float
  /// 32 quantized log-spaced spectrum bands (0..1).
  public let bands: [Float]

  public init(
    serverTimeMs: Double,
    playing: Bool,
    stereoValid: Bool,
    beatLocked: Bool,
    bass: Float,
    mid: Float,
    high: Float,
    onset: Float,
    rmsL: Float,
    rmsR: Float,
    bands: [Float]
  ) {
    self.serverTimeMs = serverTimeMs
    self.playing = playing
    self.stereoValid = stereoValid
    self.beatLocked = beatLocked
    self.bass = bass
    self.mid = mid
    self.high = high
    self.onset = onset
    self.rmsL = rmsL
    self.rmsR = rmsR
    self.bands = bands
  }
}

public enum VisualizerTelemetry {
  public static let magic: UInt8 = 0x51
  public static let frameBytes = 48
  public static let bandCount = 32

  private static let flagPlaying: UInt8 = 1 << 0
  private static let flagStereoValid: UInt8 = 1 << 1
  private static let flagBeatLocked: UInt8 = 1 << 2

  public static func encode(
    serverTimeMs: Double,
    playing: Bool,
    stereoValid: Bool = false,
    beatLocked: Bool = false,
    bass: Float,
    mid: Float,
    high: Float,
    onset: Float,
    rmsL: Float,
    rmsR: Float,
    spectrum: [Float]
  ) -> Data {
    var bytes = [UInt8](repeating: 0, count: frameBytes)
    bytes[0] = magic
    var flags: UInt8 = 0
    if playing { flags |= flagPlaying }
    if stereoValid { flags |= flagStereoValid }
    if beatLocked { flags |= flagBeatLocked }
    bytes[1] = flags

    var bits = serverTimeMs.bitPattern.littleEndian
    for i in 0..<8 {
      bytes[2 + i] = UInt8(truncatingIfNeeded: bits)
      bits >>= 8
    }

    bytes[10] = clampByte(bass)
    bytes[11] = clampByte(mid)
    bytes[12] = clampByte(high)
    bytes[13] = clampByte(onset)
    bytes[14] = clampByte(rmsL)
    bytes[15] = clampByte(rmsR)

    if spectrum.count >= VisualizerFrame.spectrumBins {
      for i in 0..<bandCount {
        let avg = (spectrum[i * 2] + spectrum[i * 2 + 1]) * 0.5
        bytes[16 + i] = clampByte(avg)
      }
    } else if !spectrum.isEmpty {
      for i in 0..<bandCount {
        let idx = min(spectrum.count - 1, i)
        bytes[16 + i] = clampByte(spectrum[idx])
      }
    }
    return Data(bytes)
  }

  public static func encode(
    frame: VisualizerFrame,
    serverTimeMs: Double,
    playing: Bool,
    beatLocked: Bool = false
  ) -> Data {
    encode(
      serverTimeMs: serverTimeMs,
      playing: playing,
      stereoValid: frame.stereoWidth > 0.01,
      beatLocked: beatLocked,
      bass: frame.bass,
      mid: frame.mid,
      high: frame.high,
      onset: frame.onset,
      rmsL: frame.rmsL,
      rmsR: frame.rmsR,
      spectrum: frame.spectrum
    )
  }

  public static func decode(_ data: Data) -> TelemetryFrame? {
    guard data.count == frameBytes else { return nil }
    return data.withUnsafeBytes { raw -> TelemetryFrame? in
      guard let base = raw.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return nil }
      guard base[0] == magic else { return nil }
      var bits: UInt64 = 0
      for i in 0..<8 {
        bits |= UInt64(base[2 + i]) << UInt64(i * 8)
      }
      let serverTimeMs = Double(bitPattern: UInt64(littleEndian: bits))
      guard serverTimeMs.isFinite else { return nil }

      let flags = base[1]
      var bands = [Float](repeating: 0, count: bandCount)
      for i in 0..<bandCount {
        bands[i] = Float(base[16 + i]) / 255.0
      }

      return TelemetryFrame(
        serverTimeMs: serverTimeMs,
        playing: (flags & flagPlaying) != 0,
        stereoValid: (flags & flagStereoValid) != 0,
        beatLocked: (flags & flagBeatLocked) != 0,
        bass: Float(base[10]) / 255.0,
        mid: Float(base[11]) / 255.0,
        high: Float(base[12]) / 255.0,
        onset: Float(base[13]) / 255.0,
        rmsL: Float(base[14]) / 255.0,
        rmsR: Float(base[15]) / 255.0,
        bands: bands
      )
    }
  }
}

public func encodeTelemetryFrame(
  serverTimeMs: Double,
  playing: Bool,
  stereoValid: Bool = false,
  beatLocked: Bool = false,
  bass: Float,
  mid: Float,
  high: Float,
  onset: Float,
  rmsL: Float,
  rmsR: Float,
  spectrum: [Float]
) -> Data {
  VisualizerTelemetry.encode(
    serverTimeMs: serverTimeMs,
    playing: playing,
    stereoValid: stereoValid,
    beatLocked: beatLocked,
    bass: bass,
    mid: mid,
    high: high,
    onset: onset,
    rmsL: rmsL,
    rmsR: rmsR,
    spectrum: spectrum
  )
}

public func decodeTelemetryFrame(_ data: Data) -> TelemetryFrame? {
  VisualizerTelemetry.decode(data)
}

/// Thread-safe ~100 ms jitter buffer for remote & Listen Together visualizer telemetry.
public final class RemoteTelemetryBuffer {
  private static let maxQueuedFrames = 48

  private let lock = NSLock()
  private let delayMs: Double
  private let staleMs: Double
  private var queue: [TelemetryFrame] = []
  private var lastArrivalLocalMs: Double = -.infinity
  private var phaseAccum: Float = 0

  public init(delayMs: Double = 100, staleMs: Double = 650) {
    self.delayMs = delayMs
    self.staleMs = staleMs
  }

  public func clear() {
    lock.lock()
    queue.removeAll(keepingCapacity: true)
    lastArrivalLocalMs = -.infinity
    lock.unlock()
  }

  @discardableResult
  public func push(_ data: Data, localNowMs: Double = Date().timeIntervalSince1970 * 1000) -> Bool {
    guard let frame = VisualizerTelemetry.decode(data) else { return false }
    return push(frame, localNowMs: localNowMs)
  }

  @discardableResult
  public func push(base64: String, localNowMs: Double = Date().timeIntervalSince1970 * 1000) -> Bool {
    guard let data = Data(base64Encoded: base64) else { return false }
    return push(data, localNowMs: localNowMs)
  }

  @discardableResult
  public func push(_ frame: TelemetryFrame, localNowMs: Double = Date().timeIntervalSince1970 * 1000) -> Bool {
    lock.lock()
    defer { lock.unlock() }
    lastArrivalLocalMs = localNowMs

    if let last = queue.last {
      if frame.serverTimeMs < last.serverTimeMs - 2000 {
        queue = [frame]
        return true
      }
      if frame.serverTimeMs <= last.serverTimeMs {
        return true
      }
    }

    queue.append(frame)
    if queue.count > Self.maxQueuedFrames {
      queue.removeFirst(queue.count - Self.maxQueuedFrames)
    }
    return true
  }

  public func isLive(localNowMs: Double = Date().timeIntervalSince1970 * 1000) -> Bool {
    lock.lock()
    defer { lock.unlock() }
    return !queue.isEmpty && (localNowMs - lastArrivalLocalMs) <= staleMs
  }

  /// Samples the interpolated live telemetry at `serverNowMs - delayMs` into `out`.
  /// Returns `true` when live telemetry populated `out`, or `false` when caller should fall back.
  public func sample(
    serverNowMs: Double,
    dtSec: Double,
    into out: inout VisualizerFrame,
    localNowMs: Double = Date().timeIntervalSince1970 * 1000
  ) -> Bool {
    lock.lock()
    defer { lock.unlock() }

    guard !queue.isEmpty, (localNowMs - lastArrivalLocalMs) <= staleMs else { return false }

    let targetTime = serverNowMs - delayMs
    while queue.count > 2 && queue[1].serverTimeMs <= targetTime {
      queue.removeFirst()
    }

    var a = queue[0]
    var b = a
    var alpha: Float = 0

    if queue.count >= 2 {
      for i in 0..<(queue.count - 1) {
        let curr = queue[i]
        let next = queue[i + 1]
        if targetTime >= curr.serverTimeMs && targetTime <= next.serverTimeMs {
          a = curr
          b = next
          let span = max(1.0, next.serverTimeMs - curr.serverTimeMs)
          alpha = clamp01(Float((targetTime - curr.serverTimeMs) / span))
          break
        }
        if i == queue.count - 2 && targetTime > next.serverTimeMs {
          a = next
          b = next
          alpha = 0
        }
      }
    }

    if let latest = queue.last, serverNowMs - latest.serverTimeMs > staleMs + delayMs {
      return false
    }

    let dt = Float(min(max(dtSec, 1.0 / 240.0), 0.1))
    let smoothLerp = 1 - exp(-dt * 8.5)
    let bins = VisualizerFrame.spectrumBins
    let teleBands = VisualizerTelemetry.bandCount
    let invLastBin = 1 / Float(bins - 1)

    var weightedFreq: Float = 0
    var magSum: Float = 0
    for i in 0..<bins {
      out.prevSpectrum[i] = out.spectrum[i]
      let pos = Float(i) * invLastBin * Float(teleBands - 1)
      let i0 = Int(floor(pos))
      let i1 = min(teleBands - 1, i0 + 1)
      let frac = pos - Float(i0)

      let valA = a.bands[i0] * (1 - frac) + a.bands[i1] * frac
      let valB = b.bands[i0] * (1 - frac) + b.bands[i1] * frac
      let val = clamp01(valA + (valB - valA) * alpha)

      out.spectrum[i] = val
      out.smoothSpectrum[i] += (val - out.smoothSpectrum[i]) * smoothLerp
      out.peaks[i] = val >= out.peaks[i] ? val : max(val, out.peaks[i] - dt * 0.55)

      weightedFreq += Float(i) * invLastBin * val
      magSum += val
    }

    func lerp(_ x: Float, _ y: Float) -> Float { clamp01(x + (y - x) * alpha) }
    out.bass = lerp(a.bass, b.bass)
    out.mid = lerp(a.mid, b.mid)
    out.high = lerp(a.high, b.high)
    out.onset = lerp(a.onset, b.onset)
    out.rmsL = lerp(a.rmsL, b.rmsL)
    out.rmsR = lerp(a.rmsR, b.rmsR)

    out.subBass = bandMean(out.spectrum, 0, 10)
    out.vocal = bandMean(out.spectrum, 26, 49)
    out.energy = clamp01(out.subBass * 0.25 + out.bass * 0.3 + out.mid * 0.28 + out.high * 0.17)
    out.centroid = magSum > 1e-4 ? clamp01(weightedFreq / magSum) : 0.35

    let rmsDiff = abs(out.rmsL - out.rmsR)
    let rmsSum = out.rmsL + out.rmsR
    out.stereoWidth = (a.stereoValid || b.stereoValid)
      ? clamp01(0.32 + (rmsSum > 1e-4 ? rmsDiff / rmsSum : 0))
      : 0.18

    // Reconstruct phase-coherent stereo waveform from live bands + L/R RMS.
    phaseAccum += dt * (4.5 + out.energy * 6.0)
    let p = phaseAccum
    let ampL = max(0.02, out.rmsL * 0.85)
    let ampR = max(0.02, out.rmsR * 0.85)
    let stereoPhase = 0.55 + out.stereoWidth * 0.9
    let n = VisualizerFrame.waveformSamples
    let twoPiOverN = Float(Double.pi * 2.0) / Float(n)
    for i in 0..<n {
      let u = Float(i) * twoPiOverN
      let wL =
        sin(u * 2 + p) * (0.45 + 0.45 * out.bass) +
        sin(u * 5 - p * 1.4) * (0.25 + 0.35 * out.mid) +
        sin(u * 11 + p * 2.3) * (0.12 + 0.28 * out.high)
      let wR =
        sin(u * 2 + p + stereoPhase) * (0.45 + 0.45 * out.bass) +
        sin(u * 5 - p * 1.4 - stereoPhase * 0.7) * (0.25 + 0.35 * out.mid) +
        cos(u * 11 + p * 2.1) * (0.12 + 0.28 * out.high)
      out.waveformL[i] = max(-1, min(1, wL * ampL))
      out.waveformR[i] = max(-1, min(1, wR * ampR))
    }

    return true
  }
}

// MARK: - ThumbHash Decoder & 4-Color Cover Palette Extractor

public struct VisualizerPalette: Equatable, Sendable {
  public var ground: SIMD3<Float>
  public var primary: SIMD3<Float>
  public var secondary: SIMD3<Float>
  public var accent: SIMD3<Float>

  public static let `default` = VisualizerPalette(
    ground: SIMD3(0.05, 0.06, 0.11),
    primary: SIMD3(0.22, 0.34, 0.68),
    secondary: SIMD3(0.68, 0.28, 0.62),
    accent: SIMD3(0.42, 0.88, 0.94)
  )

  public init(
    ground: SIMD3<Float>,
    primary: SIMD3<Float>,
    secondary: SIMD3<Float>,
    accent: SIMD3<Float>
  ) {
    self.ground = ground
    self.primary = primary
    self.secondary = secondary
    self.accent = accent
  }

  public static func hexToRGB(_ hex: String) -> SIMD3<Float>? {
    let trimmed = hex.trimmingCharacters(in: .whitespacesAndNewlines)
    let clean = trimmed.hasPrefix("#") ? String(trimmed.dropFirst()) : trimmed
    guard clean.count == 6, let value = UInt32(clean, radix: 16) else { return nil }
    return SIMD3(
      Float((value >> 16) & 0xFF) / 255.0,
      Float((value >> 8) & 0xFF) / 255.0,
      Float(value & 0xFF) / 255.0
    )
  }

  public static func fromHexStrings(_ hexes: [String]) -> VisualizerPalette? {
    guard hexes.count >= 4,
          let c0 = hexToRGB(hexes[0]),
          let c1 = hexToRGB(hexes[1]),
          let c2 = hexToRGB(hexes[2]),
          let c3 = hexToRGB(hexes[3]) else { return nil }
    return VisualizerPalette(ground: c0, primary: c1, secondary: c2, accent: c3)
  }

  /// Decodes a base64 ThumbHash into top-down RGBA8 pixels (Evan Wallace's ThumbHash algorithm).
  public static func decodeThumbHash(_ base64: String) -> (width: Int, height: Int, rgba: [UInt8])? {
    let trimmed = base64.trimmingCharacters(in: .whitespacesAndNewlines)
    let length = trimmed.utf8.count
    guard (6...40).contains(length), length % 4 != 1 else { return nil }
    let padded = trimmed + String(repeating: "=", count: (4 - length % 4) % 4)
    guard let data = Data(base64Encoded: padded), data.count >= 5 else { return nil }
    let bytes = Array(data)

    let header24 = Int(bytes[0]) | (Int(bytes[1]) << 8) | (Int(bytes[2]) << 16)
    let header16 = Int(bytes[3]) | (Int(bytes[4]) << 8)
    let hasAlpha = (header24 & 0x800000) != 0
    if hasAlpha && bytes.count < 6 { return nil }
    let isLandscape = (header16 & 0x8000) != 0
    let longSide = hasAlpha ? 5 : 7
    let shortSide = header16 & 7
    guard (1...longSide).contains(shortSide) else { return nil }
    let lxRaw = isLandscape ? longSide : shortSide
    let lyRaw = isLandscape ? shortSide : longSide
    let lx = max(3, lxRaw)
    let ly = max(3, lyRaw)

    let lDC = Double(header24 & 63) / 63.0
    let pDC = Double((header24 >> 6) & 63) / 31.5 - 1.0
    let qDC = Double((header24 >> 12) & 63) / 31.5 - 1.0
    let lScale = Double((header24 >> 18) & 31) / 31.0
    let pScale = Double((header16 >> 3) & 63) / 63.0
    let qScale = Double((header16 >> 9) & 63) / 63.0
    let aDC = hasAlpha ? Double(bytes[5] & 15) / 15.0 : 1.0
    let aScale = hasAlpha ? Double(bytes[5] >> 4) / 15.0 : 0.0

    func freqs(_ nx: Int, _ ny: Int) -> [(Int, Int)] {
      var list: [(Int, Int)] = []
      for cy in 0..<ny {
        var cx = cy == 0 ? 1 : 0
        while cx * ny < nx * (ny - cy) {
          list.append((cx, cy))
          cx += 1
        }
      }
      return list
    }

    let lFreq = freqs(lx, ly)
    let cFreq = freqs(3, 3)
    let aFreq = hasAlpha ? freqs(5, 5) : []
    let acStart = hasAlpha ? 6 : 5
    let totalAC = lFreq.count + 2 * cFreq.count + aFreq.count
    guard bytes.count >= acStart + (totalAC + 1) / 2 else { return nil }

    var acIndex = 0
    func readAC(_ count: Int, scale: Double) -> [Double] {
      (0..<count).map { _ in
        let packed = bytes[acStart + (acIndex >> 1)]
        let nibble = (packed >> ((acIndex & 1) << 2)) & 15
        acIndex += 1
        return (Double(nibble) / 7.5 - 1.0) * scale
      }
    }

    let lAC = readAC(lFreq.count, scale: lScale)
    let pAC = readAC(cFreq.count, scale: pScale * 1.25)
    let qAC = readAC(cFreq.count, scale: qScale * 1.25)
    let aAC = hasAlpha ? readAC(aFreq.count, scale: aScale) : []

    let ratio = Double(lxRaw) / Double(lyRaw)
    let width = max(1, Int((ratio > 1 ? 32.0 : 32.0 * ratio).rounded()))
    let height = max(1, Int((ratio > 1 ? 32.0 / ratio : 32.0).rounded()))

    let fxCount = max(lx, hasAlpha ? 5 : 3)
    let fyCount = max(ly, hasAlpha ? 5 : 3)
    let fxTable: [[Double]] = (0..<width).map { x in
      let angle = Double.pi / Double(width) * (Double(x) + 0.5)
      return (0..<fxCount).map { cos(angle * Double($0)) }
    }
    let fyTable: [[Double]] = (0..<height).map { y in
      let angle = Double.pi / Double(height) * (Double(y) + 0.5)
      return (0..<fyCount).map { cos(angle * Double($0)) * 2.0 }
    }

    var rgba = [UInt8](repeating: 0, count: width * height * 4)
    var outIdx = 0
    for y in 0..<height {
      let fy = fyTable[y]
      for x in 0..<width {
        let fx = fxTable[x]
        var l = lDC
        var p = pDC
        var q = qDC
        var a = aDC

        for i in 0..<lFreq.count {
          let (cx, cy) = lFreq[i]
          l += lAC[i] * fx[cx] * fy[cy]
        }
        for i in 0..<cFreq.count {
          let (cx, cy) = cFreq[i]
          let basis = fx[cx] * fy[cy]
          p += pAC[i] * basis
          q += qAC[i] * basis
        }
        if hasAlpha {
          for i in 0..<aFreq.count {
            let (cx, cy) = aFreq[i]
            a += aAC[i] * fx[cx] * fy[cy]
          }
        }

        let b = l - (2.0 / 3.0) * p
        let r = (3.0 * l - b + q) / 2.0
        let g = r - q
        rgba[outIdx] = UInt8(max(0, min(255, Int(255.0 * min(1.0, max(0.0, r))))))
        rgba[outIdx + 1] = UInt8(max(0, min(255, Int(255.0 * min(1.0, max(0.0, g))))))
        rgba[outIdx + 2] = UInt8(max(0, min(255, Int(255.0 * min(1.0, max(0.0, b))))))
        rgba[outIdx + 3] = UInt8(max(0, min(255, Int(255.0 * min(1.0, max(0.0, a))))))
        outIdx += 4
      }
    }
    return (width, height, rgba)
  }

  /// Extracts a 4-color cover palette (ground, primary, secondary, accent) from RGBA pixels or fallback hex.
  public static func extract(fromRGBA rgba: [UInt8]?, fallbackHex: String? = nil) -> VisualizerPalette {
    struct Bucket {
      var r: Float = 0
      var g: Float = 0
      var b: Float = 0
      var w: Float = 0
    }
    struct Candidate {
      let h: Float
      let s: Float
      let l: Float
      let score: Float
    }

    var buckets: [Int: Bucket] = [:]
    if let rgba, rgba.count >= 4 {
      var i = 0
      while i + 3 < rgba.count {
        let a = Float(rgba[i + 3]) / 255.0
        if a >= 0.25 {
          let r = Float(rgba[i]) / 255.0
          let g = Float(rgba[i + 1]) / 255.0
          let b = Float(rgba[i + 2]) / 255.0
          let (h, s, l) = rgbToHsl(r, g, b)
          let hBin = min(23, max(0, Int(floor(h * 24.0))))
          let lBin = l < 0.3 ? 0 : (l < 0.7 ? 1 : 2)
          let key = hBin * 3 + lBin
          let weight = a * (0.35 + s * 1.65)
          var bucket = buckets[key] ?? Bucket()
          bucket.r += r * weight
          bucket.g += g * weight
          bucket.b += b * weight
          bucket.w += weight
          buckets[key] = bucket
        }
        i += 4
      }
    }

    var candidates: [Candidate] = buckets.values.compactMap { b in
      guard b.w > 0 else { return nil }
      let (h, s, l) = rgbToHsl(b.r / b.w, b.g / b.w, b.b / b.w)
      let midBias = 1.0 - abs(l - 0.52) * 1.15
      let score = b.w * (0.25 + s * 1.9) * max(0.2, midBias)
      return Candidate(h: h, s: s, l: l, score: score)
    }
    candidates.sort { $0.score > $1.score }

    let seedRgb = fallbackHex.flatMap(hexToRGB)
    if candidates.isEmpty {
      guard let seed = seedRgb else { return .default }
      let (h, s, _) = rgbToHsl(seed.x, seed.y, seed.z)
      let sat = max(s, 0.42)
      return VisualizerPalette(
        ground: hslToRgb(h, min(sat * 0.75, 0.55), 0.10),
        primary: hslToRgb(h, clamp01(sat * 1.05), 0.42),
        secondary: hslToRgb(h + 0.11, clamp01(sat * 1.10), 0.54),
        accent: hslToRgb(h - 0.08, max(sat, 0.65), 0.72)
      )
    }

    let best = candidates[0]
    let second = candidates.first { hueDistance($0.h, best.h) >= 0.09 && $0.s >= 0.16 }
      ?? Candidate(h: (best.h + 0.14).truncatingRemainder(dividingBy: 1), s: max(best.s, 0.48), l: clamp01(best.l + 0.08), score: 0)
    let third = candidates.first {
      hueDistance($0.h, best.h) >= 0.07 && hueDistance($0.h, second.h) >= 0.07 && $0.s >= 0.18
    } ?? Candidate(h: (second.h + 0.16).truncatingRemainder(dividingBy: 1), s: max(best.s, second.s, 0.62), l: 0.72, score: 0)

    let baseSat = max(best.s, 0.22)
    return VisualizerPalette(
      ground: hslToRgb(best.h, clamp01(baseSat * 0.75), 0.09),
      primary: hslToRgb(best.h, clamp01(max(best.s * 1.15, 0.34)), clamp01(min(max(best.l, 0.32), 0.52))),
      secondary: hslToRgb(second.h, clamp01(max(second.s * 1.2, 0.44)), clamp01(min(max(second.l, 0.44), 0.62))),
      accent: hslToRgb(third.h, clamp01(max(third.s * 1.2, 0.58)), clamp01(min(max(third.l, 0.64), 0.80)))
    )
  }

  /// Convenience: decodes base64 ThumbHash and extracts a 4-color palette.
  public static func fromThumbHash(_ base64: String, fallbackHex: String? = nil) -> VisualizerPalette {
    guard let decoded = decodeThumbHash(base64) else {
      return extract(fromRGBA: nil, fallbackHex: fallbackHex)
    }
    return extract(fromRGBA: decoded.rgba, fallbackHex: fallbackHex)
  }

  private static func rgbToHsl(_ r: Float, _ g: Float, _ b: Float) -> (Float, Float, Float) {
    let hi = max(r, g, b)
    let lo = min(r, g, b)
    let l = (hi + lo) * 0.5
    if hi == lo { return (0, 0, l) }
    let d = hi - lo
    let s = l > 0.5 ? d / (2 - hi - lo) : d / (hi + lo)
    var h: Float = 0
    if hi == r {
      h = (g - b) / d + (g < b ? 6 : 0)
    } else if hi == g {
      h = (b - r) / d + 2
    } else {
      h = (r - g) / d + 4
    }
    return (h / 6, s, l)
  }

  private static func hslToRgb(_ h: Float, _ s: Float, _ l: Float) -> SIMD3<Float> {
    let hue = ((h.truncatingRemainder(dividingBy: 1)) + 1).truncatingRemainder(dividingBy: 1)
    if s == 0 { return SIMD3(l, l, l) }
    let q = l < 0.5 ? l * (1 + s) : l + s - l * s
    let p = 2 * l - q
    func channel(_ t: Float) -> Float {
      var x = t
      if x < 0 { x += 1 }
      if x > 1 { x -= 1 }
      if x < 1.0 / 6.0 { return p + (q - p) * 6 * x }
      if x < 0.5 { return q }
      if x < 2.0 / 3.0 { return p + (q - p) * (2.0 / 3.0 - x) * 6 }
      return p
    }
    return SIMD3(clamp01(channel(hue + 1.0 / 3.0)), clamp01(channel(hue)), clamp01(channel(hue - 1.0 / 3.0)))
  }

  private static func hueDistance(_ a: Float, _ b: Float) -> Float {
    let d = abs(a - b)
    return d > 0.5 ? 1 - d : d
  }
}

// MARK: - Metal GPU Visualizer Renderer

public enum MetalVisualizerError: Error, LocalizedError {
  case missingFunction(String)
  case failedToCreateSampler
  case failedToCreateTexture

  public var errorDescription: String? {
    switch self {
    case .missingFunction(let name): return "Missing Metal shader function: \(name)"
    case .failedToCreateSampler: return "Failed to create Metal sampler state"
    case .failedToCreateTexture: return "Failed to create Metal visualizer texture"
    }
  }
}

public final class MetalVisualizerRenderer {
  public struct RenderParams: Sendable {
    public var timeSec: Float
    public var dtSec: Float
    public var playing: Bool
    public var reducedMotion: Bool
    public var overlayDim: Float
    public var ambient: Bool
    public var lightMode: Bool
    public var quality: Float
    public var frame: VisualizerFrame
    public var beat: VisualizerBeatState
    public var palette: VisualizerPalette

    public init(
      timeSec: Float,
      dtSec: Float,
      playing: Bool,
      reducedMotion: Bool = false,
      overlayDim: Float = 0,
      ambient: Bool = false,
      lightMode: Bool = false,
      quality: Float = 1,
      frame: VisualizerFrame,
      beat: VisualizerBeatState,
      palette: VisualizerPalette = .default
    ) {
      self.timeSec = timeSec
      self.dtSec = dtSec
      self.playing = playing
      self.reducedMotion = reducedMotion
      self.overlayDim = overlayDim
      self.ambient = ambient
      self.lightMode = lightMode
      self.quality = quality
      self.frame = frame
      self.beat = beat
      self.palette = palette
    }
  }

  private enum ShaderKey: Hashable {
    case liquidAura
    case feedbackWarpPass
    case feedbackWarpDisplay
    case studioScopePass
    case studioScopeDisplay
    case sonicRidge
    case harmonicCymatics
    case coverStage

    var mslSource: String {
      switch self {
      case .liquidAura: return VisualizerShaders.liquidAuraMSL
      case .feedbackWarpPass: return VisualizerShaders.feedbackWarpPassMSL
      case .feedbackWarpDisplay: return VisualizerShaders.feedbackWarpDisplayMSL
      case .studioScopePass: return VisualizerShaders.studioScopePassMSL
      case .studioScopeDisplay: return VisualizerShaders.studioScopeDisplayMSL
      case .sonicRidge: return VisualizerShaders.sonicRidgeMSL
      case .harmonicCymatics: return VisualizerShaders.harmonicCymaticsMSL
      case .coverStage: return VisualizerShaders.coverStageMSL
      }
    }

    var functionName: String {
      switch self {
      case .liquidAura: return VisualizerShaders.liquidAuraFunction
      case .feedbackWarpPass: return VisualizerShaders.feedbackWarpPassFunction
      case .feedbackWarpDisplay: return VisualizerShaders.feedbackWarpDisplayFunction
      case .studioScopePass: return VisualizerShaders.studioScopePassFunction
      case .studioScopeDisplay: return VisualizerShaders.studioScopeDisplayFunction
      case .sonicRidge: return VisualizerShaders.sonicRidgeFunction
      case .harmonicCymatics: return VisualizerShaders.harmonicCymaticsFunction
      case .coverStage: return VisualizerShaders.coverStageFunction
      }
    }
  }

  private struct PipelineKey: Hashable {
    let shader: ShaderKey
    let pixelFormat: MTLPixelFormat
  }

  private static let historyRows = 64
  private static let audioRingSize = 3
  private static let historyRingSize = 2

  public let device: MTLDevice
  public private(set) var lastError: Error?

  private let vertexFunction: MTLFunction
  private let samplerState: MTLSamplerState
  private var fragmentFunctions: [ShaderKey: MTLFunction] = [:]
  private var pipelines: [PipelineKey: MTLRenderPipelineState] = [:]

  private var audioTextures: [MTLTexture]
  private var audioTextureIndex = 0
  private var audioData = [UInt8](repeating: 0, count: VisualizerFrame.waveformSamples * 4 * 4)

  private var historyTextures: [MTLTexture]
  private var historyTextureIndex = 0
  private var historyData = [UInt8](repeating: 0, count: VisualizerFrame.spectrumBins * historyRows * 4)
  private var historyAccumSec: Float = 0

  private var coverTexture: MTLTexture
  private var fallbackTexture: MTLTexture
  private var hasCover = false

  private var pingTextures: (MTLTexture, MTLTexture)?
  private var pingWidth = 0
  private var pingHeight = 0
  private var pingIndex = 0
  private var needsPingPongClear = false
  private var lastMode: VisualizerMode?

  public init(device: MTLDevice) throws {
    self.device = device

    let vertexLib = try device.makeLibrary(source: VisualizerShaders.vertexMSL, options: nil)
    guard let vertexFn = vertexLib.makeFunction(name: "vertexMain") else {
      throw MetalVisualizerError.missingFunction("vertexMain")
    }
    self.vertexFunction = vertexFn

    let samplerDesc = MTLSamplerDescriptor()
    samplerDesc.minFilter = .linear
    samplerDesc.magFilter = .linear
    samplerDesc.sAddressMode = .clampToEdge
    samplerDesc.tAddressMode = .clampToEdge
    guard let sampler = device.makeSamplerState(descriptor: samplerDesc) else {
      throw MetalVisualizerError.failedToCreateSampler
    }
    self.samplerState = sampler

    let cpuMode = Self.cpuWritableStorageMode(for: device)

    var audios: [MTLTexture] = []
    for _ in 0..<Self.audioRingSize {
      let tex = try Self.makeUploadTexture(
        device: device,
        width: VisualizerFrame.waveformSamples,
        height: 4,
        storageMode: cpuMode
      )
      audios.append(tex)
    }
    self.audioTextures = audios

    var histories: [MTLTexture] = []
    for _ in 0..<Self.historyRingSize {
      let tex = try Self.makeUploadTexture(
        device: device,
        width: VisualizerFrame.spectrumBins,
        height: Self.historyRows,
        storageMode: cpuMode
      )
      histories.append(tex)
    }
    self.historyTextures = histories

    self.coverTexture = try Self.makeUploadTexture(device: device, width: 1, height: 1, storageMode: cpuMode)
    self.fallbackTexture = try Self.makeUploadTexture(device: device, width: 1, height: 1, storageMode: cpuMode)

    let defaultCover: [UInt8] = [16, 16, 20, 255]
    defaultCover.withUnsafeBytes { raw in
      self.coverTexture.replace(
        region: MTLRegionMake2D(0, 0, 1, 1),
        mipmapLevel: 0,
        withBytes: raw.baseAddress!,
        bytesPerRow: 4
      )
    }
    let blackPixel: [UInt8] = [0, 0, 0, 255]
    blackPixel.withUnsafeBytes { raw in
      self.fallbackTexture.replace(
        region: MTLRegionMake2D(0, 0, 1, 1),
        mipmapLevel: 0,
        withBytes: raw.baseAddress!,
        bytesPerRow: 4
      )
    }
  }

  /// Uploads top-down RGBA8Unorm pixels for `uCoverTex`.
  public func updateCoverRGBA(_ rgba: [UInt8], width: Int, height: Int) {
    guard width > 0, height > 0, rgba.count >= width * height * 4 else { return }
    let cpuMode = Self.cpuWritableStorageMode(for: device)
    if coverTexture.width != width || coverTexture.height != height {
      guard let nextTex = try? Self.makeUploadTexture(
        device: device,
        width: width,
        height: height,
        storageMode: cpuMode
      ) else { return }
      coverTexture = nextTex
    }
    rgba.withUnsafeBytes { raw in
      coverTexture.replace(
        region: MTLRegionMake2D(0, 0, width, height),
        mipmapLevel: 0,
        withBytes: raw.baseAddress!,
        bytesPerRow: width * 4
      )
    }
    hasCover = true
  }

  /// Resets `uCoverTex` to its dark placeholder and marks `hasCover = false`.
  public func clearCover() {
    hasCover = false
    let cpuMode = Self.cpuWritableStorageMode(for: device)
    if coverTexture.width != 1 || coverTexture.height != 1,
       let nextTex = try? Self.makeUploadTexture(device: device, width: 1, height: 1, storageMode: cpuMode) {
      coverTexture = nextTex
    }
    let defaultCover: [UInt8] = [16, 16, 20, 255]
    defaultCover.withUnsafeBytes { raw in
      coverTexture.replace(
        region: MTLRegionMake2D(0, 0, 1, 1),
        mipmapLevel: 0,
        withBytes: raw.baseAddress!,
        bytesPerRow: 4
      )
    }
  }

  /// Clears spectrogram terrain history and marks feedback buffers to clear on the next frame.
  public func resetHistory() {
    historyData.withUnsafeMutableBufferPointer { $0.update(repeating: 0) }
    historyAccumSec = 0
    for tex in historyTextures {
      historyData.withUnsafeBytes { raw in
        tex.replace(
          region: MTLRegionMake2D(0, 0, VisualizerFrame.spectrumBins, Self.historyRows),
          mipmapLevel: 0,
          withBytes: raw.baseAddress!,
          bytesPerRow: VisualizerFrame.spectrumBins * 4
        )
      }
    }
    needsPingPongClear = true
  }

  /// Explicitly compiles and caches pipeline states for `mode` (useful in tests or warm-up).
  public func warmPipeline(for mode: VisualizerMode, pixelFormat: MTLPixelFormat = .bgra8Unorm) throws {
    if mode.usesFeedback {
      let passKey: ShaderKey = mode == .feedbackWarp ? .feedbackWarpPass : .studioScopePass
      let displayKey: ShaderKey = mode == .feedbackWarp ? .feedbackWarpDisplay : .studioScopeDisplay
      _ = try pipeline(for: passKey, pixelFormat: .rgba8Unorm)
      _ = try pipeline(for: displayKey, pixelFormat: pixelFormat)
    } else {
      _ = try pipeline(for: singlePassShader(for: mode), pixelFormat: pixelFormat)
    }
  }

  /// Encodes a complete visualizer frame into `commandBuffer` rendering to `targetTexture`.
  @discardableResult
  public func encode(
    into commandBuffer: MTLCommandBuffer,
    targetTexture: MTLTexture,
    mode: VisualizerMode,
    width: Int,
    height: Int,
    scale: Float,
    params: RenderParams
  ) -> Bool {
    let w = max(1, width)
    let h = max(1, height)

    if lastMode != mode {
      if mode.usesFeedback { needsPingPongClear = true }
      lastMode = mode
    }

    let currentAudioTex = uploadAudioTexture(frame: params.frame)
    let currentHistoryTex: MTLTexture
    if mode.usesHistory {
      currentHistoryTex = pushHistoryRow(frame: params.frame, dtSec: params.dtSec, playing: params.playing)
    } else {
      currentHistoryTex = historyTextures[historyTextureIndex]
    }

    var uniforms = makeUniforms(width: w, height: h, scale: scale, params: params)

    do {
      if mode.usesFeedback {
        try ensurePingPong(width: w, height: h)
        guard let (tex0, tex1) = pingTextures else { return false }

        if needsPingPongClear {
          clearTexture(tex0, in: commandBuffer)
          clearTexture(tex1, in: commandBuffer)
          pingIndex = 0
          needsPingPongClear = false
        }

        let readTex = pingIndex == 0 ? tex0 : tex1
        let writeTex = pingIndex == 0 ? tex1 : tex0
        let passKey: ShaderKey = mode == .feedbackWarp ? .feedbackWarpPass : .studioScopePass
        let displayKey: ShaderKey = mode == .feedbackWarp ? .feedbackWarpDisplay : .studioScopeDisplay

        let passPipeline = try pipeline(for: passKey, pixelFormat: writeTex.pixelFormat)
        let displayPipeline = try pipeline(for: displayKey, pixelFormat: targetTexture.pixelFormat)

        // Pass 0: render feedback pass into ping-pong write texture.
        encodePass(
          into: commandBuffer,
          target: writeTex,
          pipeline: passPipeline,
          uniforms: &uniforms,
          audioTex: currentAudioTex,
          prevTex: readTex,
          historyTex: currentHistoryTex
        )

        // Pass 1: composite to final target texture sampling newly written ping-pong texture.
        encodePass(
          into: commandBuffer,
          target: targetTexture,
          pipeline: displayPipeline,
          uniforms: &uniforms,
          audioTex: currentAudioTex,
          prevTex: writeTex,
          historyTex: currentHistoryTex
        )

        pingIndex = 1 - pingIndex
      } else {
        let key = singlePassShader(for: mode)
        let pipe = try pipeline(for: key, pixelFormat: targetTexture.pixelFormat)
        encodePass(
          into: commandBuffer,
          target: targetTexture,
          pipeline: pipe,
          uniforms: &uniforms,
          audioTex: currentAudioTex,
          prevTex: fallbackTexture,
          historyTex: currentHistoryTex
        )
      }
      lastError = nil
      return true
    } catch {
      lastError = error
      return false
    }
  }

  private func singlePassShader(for mode: VisualizerMode) -> ShaderKey {
    switch mode {
    case .liquidAura: return .liquidAura
    case .sonicRidge: return .sonicRidge
    case .harmonicCymatics: return .harmonicCymatics
    case .coverStage: return .coverStage
    case .feedbackWarp, .studioScope: return .liquidAura
    }
  }

  private func pipeline(for shader: ShaderKey, pixelFormat: MTLPixelFormat) throws -> MTLRenderPipelineState {
    let key = PipelineKey(shader: shader, pixelFormat: pixelFormat)
    if let existing = pipelines[key] { return existing }

    let fragFn: MTLFunction
    if let cached = fragmentFunctions[shader] {
      fragFn = cached
    } else {
      let lib = try device.makeLibrary(source: shader.mslSource, options: nil)
      guard let fn = lib.makeFunction(name: shader.functionName) else {
        throw MetalVisualizerError.missingFunction(shader.functionName)
      }
      fragmentFunctions[shader] = fn
      fragFn = fn
    }

    let desc = MTLRenderPipelineDescriptor()
    desc.vertexFunction = vertexFunction
    desc.fragmentFunction = fragFn
    desc.colorAttachments[0].pixelFormat = pixelFormat
    let state = try device.makeRenderPipelineState(descriptor: desc)
    pipelines[key] = state
    return state
  }

  private func encodePass(
    into commandBuffer: MTLCommandBuffer,
    target: MTLTexture,
    pipeline: MTLRenderPipelineState,
    uniforms: inout VisualizerUniforms,
    audioTex: MTLTexture,
    prevTex: MTLTexture,
    historyTex: MTLTexture
  ) {
    let passDesc = MTLRenderPassDescriptor()
    passDesc.colorAttachments[0].texture = target
    passDesc.colorAttachments[0].loadAction = .dontCare
    passDesc.colorAttachments[0].storeAction = .store

    guard let encoder = commandBuffer.makeRenderCommandEncoder(descriptor: passDesc) else { return }
    encoder.setViewport(MTLViewport(
      originX: 0,
      originY: 0,
      width: Double(target.width),
      height: Double(target.height),
      znear: 0,
      zfar: 1
    ))
    encoder.setRenderPipelineState(pipeline)
    encoder.setFragmentBytes(&uniforms, length: MemoryLayout<VisualizerUniforms>.stride, index: 0)
    encoder.setFragmentTexture(audioTex, index: 1)
    encoder.setFragmentSamplerState(samplerState, index: 1)
    encoder.setFragmentTexture(prevTex, index: 2)
    encoder.setFragmentSamplerState(samplerState, index: 2)
    encoder.setFragmentTexture(historyTex, index: 3)
    encoder.setFragmentSamplerState(samplerState, index: 3)
    encoder.setFragmentTexture(coverTexture, index: 4)
    encoder.setFragmentSamplerState(samplerState, index: 4)
    encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
    encoder.endEncoding()
  }

  private func clearTexture(_ texture: MTLTexture, in commandBuffer: MTLCommandBuffer) {
    let desc = MTLRenderPassDescriptor()
    desc.colorAttachments[0].texture = texture
    desc.colorAttachments[0].loadAction = .clear
    desc.colorAttachments[0].clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 1)
    desc.colorAttachments[0].storeAction = .store
    if let encoder = commandBuffer.makeRenderCommandEncoder(descriptor: desc) {
      encoder.endEncoding()
    }
  }

  private func ensurePingPong(width: Int, height: Int) throws {
    let targetW = max(1, min(width, 1920))
    let targetH = max(1, min(height, 1080))
    if pingTextures != nil && pingWidth == targetW && pingHeight == targetH { return }

    let desc = MTLTextureDescriptor.texture2DDescriptor(
      pixelFormat: .rgba8Unorm,
      width: targetW,
      height: targetH,
      mipmapped: false
    )
    desc.usage = [.shaderRead, .renderTarget]
    desc.storageMode = .private

    guard let t0 = device.makeTexture(descriptor: desc),
          let t1 = device.makeTexture(descriptor: desc) else {
      throw MetalVisualizerError.failedToCreateTexture
    }
    pingTextures = (t0, t1)
    pingWidth = targetW
    pingHeight = targetH
    pingIndex = 0
    needsPingPongClear = true
  }

  private func uploadAudioTexture(frame: VisualizerFrame) -> MTLTexture {
    let w = VisualizerFrame.waveformSamples
    let bins = VisualizerFrame.spectrumBins
    let scaleBins = Float(bins - 1) / Float(w - 1)

    for x in 0..<w {
      let pos = Float(x) * scaleBins
      let i0 = Int(floor(pos))
      let i1 = min(bins - 1, i0 + 1)
      let frac = pos - Float(i0)
      let invFrac = 1 - frac

      let spec = frame.spectrum[i0] * invFrac + frame.spectrum[i1] * frac
      let peak = frame.peaks[i0] * invFrac + frame.peaks[i1] * frac
      let prev = frame.prevSpectrum[i0] * invFrac + frame.prevSpectrum[i1] * frac
      let smooth = frame.smoothSpectrum[i0] * invFrac + frame.smoothSpectrum[i1] * frac

      let r0 = x * 4
      audioData[r0] = clampByte(spec)
      audioData[r0 + 1] = clampByte(peak)
      audioData[r0 + 2] = 0
      audioData[r0 + 3] = 255

      let r1 = (w + x) * 4
      audioData[r1] = clampByte(frame.waveformL[x] * 0.5 + 0.5)
      audioData[r1 + 1] = clampByte(frame.waveformR[x] * 0.5 + 0.5)
      audioData[r1 + 2] = 0
      audioData[r1 + 3] = 255

      let r2 = (w * 2 + x) * 4
      audioData[r2] = clampByte(prev)
      audioData[r2 + 1] = 0
      audioData[r2 + 2] = 0
      audioData[r2 + 3] = 255

      let r3 = (w * 3 + x) * 4
      audioData[r3] = clampByte(smooth)
      audioData[r3 + 1] = 0
      audioData[r3 + 2] = 0
      audioData[r3 + 3] = 255
    }

    audioTextureIndex = (audioTextureIndex + 1) % audioTextures.count
    let tex = audioTextures[audioTextureIndex]
    audioData.withUnsafeBytes { raw in
      tex.replace(
        region: MTLRegionMake2D(0, 0, w, 4),
        mipmapLevel: 0,
        withBytes: raw.baseAddress!,
        bytesPerRow: w * 4
      )
    }
    return tex
  }

  private func pushHistoryRow(frame: VisualizerFrame, dtSec: Float, playing: Bool) -> MTLTexture {
    let step = min(max(dtSec, 0), 0.1) * (playing ? 1.0 : 0.25)
    historyAccumSec += step
    let interval: Float = 1.0 / 32.0
    guard historyAccumSec >= interval else {
      return historyTextures[historyTextureIndex]
    }
    historyAccumSec = historyAccumSec.truncatingRemainder(dividingBy: interval)

    let bins = VisualizerFrame.spectrumBins
    let rowBytes = bins * 4
    let shiftCount = rowBytes * (Self.historyRows - 1)
    historyData.withUnsafeMutableBytes { raw in
      guard let base = raw.baseAddress else { return }
      memmove(base.advanced(by: rowBytes), base, shiftCount)
    }
    for x in 0..<bins {
      let off = x * 4
      historyData[off] = clampByte(frame.spectrum[x])
      historyData[off + 1] = clampByte(frame.smoothSpectrum[x])
      historyData[off + 2] = 0
      historyData[off + 3] = 255
    }

    historyTextureIndex = (historyTextureIndex + 1) % historyTextures.count
    let tex = historyTextures[historyTextureIndex]
    historyData.withUnsafeBytes { raw in
      tex.replace(
        region: MTLRegionMake2D(0, 0, bins, Self.historyRows),
        mipmapLevel: 0,
        withBytes: raw.baseAddress!,
        bytesPerRow: rowBytes
      )
    }
    return tex
  }

  private func makeUniforms(width: Int, height: Int, scale: Float, params: RenderParams) -> VisualizerUniforms {
    let f = params.frame
    let b = params.beat
    let pal = params.palette
    return VisualizerUniforms(
      uResolution: SIMD4(Float(width), Float(height), scale, Float(width) / Float(max(height, 1))),
      uTime: SIMD4(params.timeSec, params.dtSec, params.playing ? 1 : 0, params.reducedMotion ? 1 : 0),
      uBands: SIMD4(f.subBass, f.bass, f.mid, f.high),
      uFeatures: SIMD4(f.vocal, f.energy, f.onset, f.centroid),
      uStereo: SIMD4(f.stereoWidth, f.rmsL, f.rmsR, params.overlayDim),
      uBeat: SIMD4(b.beatPhase, b.beatPulse, b.barPhase, Float(b.phraseIndex)),
      uTrack: SIMD4(b.trackEnergy, b.danceability, Float(b.sectionState), Float(b.keyIndex)),
      uPalette0: SIMD4(pal.ground.x, pal.ground.y, pal.ground.z, 1),
      uPalette1: SIMD4(pal.primary.x, pal.primary.y, pal.primary.z, 1),
      uPalette2: SIMD4(pal.secondary.x, pal.secondary.y, pal.secondary.z, 1),
      uPalette3: SIMD4(pal.accent.x, pal.accent.y, pal.accent.z, 1),
      uFlags: SIMD4(hasCover ? 1 : 0, params.ambient ? 1 : 0, params.quality, params.lightMode ? 1 : 0)
    )
  }

  private static func cpuWritableStorageMode(for device: MTLDevice) -> MTLStorageMode {
    #if os(macOS)
    return device.hasUnifiedMemory ? .shared : .managed
    #else
    return .shared
    #endif
  }

  private static func makeUploadTexture(
    device: MTLDevice,
    width: Int,
    height: Int,
    storageMode: MTLStorageMode
  ) throws -> MTLTexture {
    let desc = MTLTextureDescriptor.texture2DDescriptor(
      pixelFormat: .rgba8Unorm,
      width: width,
      height: height,
      mipmapped: false
    )
    desc.usage = [.shaderRead]
    desc.storageMode = storageMode
    guard let tex = device.makeTexture(descriptor: desc) else {
      throw MetalVisualizerError.failedToCreateTexture
    }
    return tex
  }
}

// MARK: - Math Helpers

private func clamp01(_ x: Float) -> Float {
  x < 0 ? 0 : (x > 1 ? 1 : x)
}

private func clampByte(_ x: Float) -> UInt8 {
  let n = Int((x * 255.0).rounded())
  return UInt8(max(0, min(255, n)))
}

private func bandMean(_ arr: [Float], _ start: Int, _ end: Int) -> Float {
  let hi = min(end, arr.count)
  guard hi > start else { return 0 }
  var sum: Float = 0
  for i in start..<hi { sum += arr[i] }
  return clamp01(sum / Float(hi - start))
}
