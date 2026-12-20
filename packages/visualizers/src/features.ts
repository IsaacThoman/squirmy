import {
  SPECTRUM_BINS,
  WAVEFORM_SAMPLES,
  type VisualizerBeatState,
  type VisualizerFrame,
} from './types.js'

const MIN_FREQ_HZ = 20
const MAX_FREQ_HZ = 16_000
const LOG_RATIO = Math.log(MAX_FREQ_HZ / MIN_FREQ_HZ)
const DYNAMIC_RANGE_DB = 36
const FLOOR_DB = -88
const CEILING_MIN_DB = -52
const CEILING_DEFAULT_DB = -26

function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x
}

/** Precomputes log-spaced frequency edges for 64 spectrum bins across 20 Hz..16 kHz. */
export const SPECTRUM_EDGES_HZ: Float32Array = (() => {
  const edges = new Float32Array(SPECTRUM_BINS + 1)
  for (let i = 0; i <= SPECTRUM_BINS; i++) {
    edges[i] = MIN_FREQ_HZ * Math.exp((i / SPECTRUM_BINS) * LOG_RATIO)
  }
  return edges
})()

/**
 * Extracts rich, normalized audio features (64 log-spaced bins with adaptive auto-ceiling,
 * peak-hold caps, 5 musical frequency bands, spectral flux onset detector, spectral centroid,
 * L/R waveforms, L/R RMS, and stereo width) with zero per-frame allocations.
 */
export class AudioFeatureExtractor {
  private ceilingDb = CEILING_DEFAULT_DB
  private readonly rawDb = new Float32Array(SPECTRUM_BINS)
  private readonly prevMag = new Float32Array(SPECTRUM_BINS)
  private readonly peakHold = new Float32Array(SPECTRUM_BINS)
  private readonly peakVel = new Float32Array(SPECTRUM_BINS)
  private fluxAvg = 0.04
  private onsetEnv = 0

  reset(): void {
    this.ceilingDb = CEILING_DEFAULT_DB
    this.rawDb.fill(FLOOR_DB)
    this.prevMag.fill(0)
    this.peakHold.fill(0)
    this.peakVel.fill(0)
    this.fluxAvg = 0.04
    this.onsetEnv = 0
  }

  /**
   * Updates `out` from Web Audio / FFT frequency dB bins and time-domain waveforms.
   * `freqDb` length is N/2 (e.g. 1024 for 2048 FFT) in dBFS.
   */
  updateFromDb(
    freqDb: Float32Array,
    sampleRate: number,
    waveL: Float32Array | null,
    waveR: Float32Array | null,
    dtSec: number,
    out: VisualizerFrame,
  ): void {
    const dt = Math.min(Math.max(dtSec, 1 / 240), 0.1)
    const binCount = freqDb.length
    const nyquist = Math.max(sampleRate * 0.5, 8_000)
    const hzPerBin = nyquist / Math.max(binCount, 1)

    let frameMaxDb = FLOOR_DB
    for (let i = 0; i < SPECTRUM_BINS; i++) {
      const fLo = SPECTRUM_EDGES_HZ[i]!
      const fHi = SPECTRUM_EDGES_HZ[i + 1]!
      const k0 = Math.max(1, Math.floor(fLo / hzPerBin))
      const k1 = Math.min(binCount - 1, Math.max(k0, Math.ceil(fHi / hzPerBin)))

      // Peak-weighted band energy (retains crisp harmonics while smoothing wide high bands)
      let maxDb = FLOOR_DB
      let sumLin = 0
      let count = 0
      for (let k = k0; k <= k1; k++) {
        const db = freqDb[k]!
        if (Number.isFinite(db)) {
          if (db > maxDb) maxDb = db
          sumLin += Math.pow(10, Math.max(db, FLOOR_DB) * 0.1)
          count++
        }
      }
      const avgDb = count > 0 ? 10 * Math.log10(sumLin / count + 1e-12) : FLOOR_DB
      // Subtle tilt compensation (+3 dB/octave above 200 Hz) so highs match perceived brightness
      const centerHz = Math.sqrt(fLo * fHi)
      const tiltDb = centerHz > 200 ? Math.log2(centerHz / 200) * 2.2 : 0
      const bandDb = maxDb * 0.55 + avgDb * 0.45 + tiltDb
      this.rawDb[i] = bandDb
      if (bandDb > frameMaxDb) frameMaxDb = bandDb
    }

    // Adaptive auto-ceiling: fast rise on loud hits, slow glide down so quiet passages breathe.
    const targetCeiling = Math.max(frameMaxDb, CEILING_MIN_DB)
    if (targetCeiling > this.ceilingDb) {
      const rise = 1 - Math.exp(-dt * 14)
      this.ceilingDb += (targetCeiling - this.ceilingDb) * rise
    } else {
      const fall = 1 - Math.exp(-dt * 0.75)
      this.ceilingDb += (targetCeiling - this.ceilingDb) * fall
    }

    const floor = this.ceilingDb - DYNAMIC_RANGE_DB
    const invRange = 1 / DYNAMIC_RANGE_DB
    const specAttack = 1 - Math.exp(-dt * 34)
    const specRelease = 1 - Math.exp(-dt * 12)
    const smoothLerp = 1 - Math.exp(-dt * 7.5)

    let flux = 0
    let weightedFreq = 0
    let magSum = 0

    for (let i = 0; i < SPECTRUM_BINS; i++) {
      out.prevSpectrum[i] = out.spectrum[i]!
      const norm = clamp01((this.rawDb[i]! - floor) * invRange)
      const shaped = Math.pow(norm, 1.12)
      const prev = out.spectrum[i]!
      const k = shaped > prev ? specAttack : specRelease
      const next = prev + (shaped - prev) * k
      out.spectrum[i] = next
      out.smoothSpectrum[i] = out.smoothSpectrum[i]! + (next - out.smoothSpectrum[i]!) * smoothLerp

      // Falling peak-hold caps with gravity acceleration
      if (next >= this.peakHold[i]!) {
        this.peakHold[i] = next
        this.peakVel[i] = 0
      } else {
        this.peakVel[i] = this.peakVel[i]! + dt * 1.45
        this.peakHold[i] = Math.max(next, this.peakHold[i]! - this.peakVel[i]! * dt)
      }
      out.peaks[i] = this.peakHold[i]!

      const diff = shaped - this.prevMag[i]!
      if (diff > 0) flux += diff
      this.prevMag[i] = shaped

      weightedFreq += (i / (SPECTRUM_BINS - 1)) * next
      magSum += next
    }

    // Musical band averages (indices mapped to SPECTRUM_EDGES_HZ across 20..16000 Hz)
    out.subBass = bandMean(out.spectrum, 0, 10)   // ~20..60 Hz
    out.bass = bandMean(out.spectrum, 10, 24)     // ~60..250 Hz
    out.mid = bandMean(out.spectrum, 24, 44)      // ~250..2000 Hz
    out.vocal = bandMean(out.spectrum, 26, 49)    // ~300..3400 Hz
    out.high = bandMean(out.spectrum, 44, 64)     // ~2000..16000 Hz
    out.energy = clamp01(out.subBass * 0.25 + out.bass * 0.3 + out.mid * 0.28 + out.high * 0.17)
    out.centroid = magSum > 1e-4 ? clamp01(weightedFreq / magSum) : 0.35

    // Half-wave rectified spectral flux onset detector
    const normFlux = flux / SPECTRUM_BINS
    this.fluxAvg += (normFlux - this.fluxAvg) * (1 - Math.exp(-dt * 4))
    const rawSpike = Math.max(0, (normFlux - this.fluxAvg * 1.32) * 8.5)
    if (rawSpike > this.onsetEnv) {
      this.onsetEnv = Math.min(1, rawSpike)
    } else {
      this.onsetEnv *= Math.exp(-dt * 9.5)
    }
    out.onset = clamp01(this.onsetEnv)

    // Stereo waveform capture with zero-crossing trigger stabilization for crisp oscilloscopes
    updateWaveforms(waveL, waveR, out)
  }

  /**
   * Updates `out` from pre-binned 64-band dB levels (e.g., native FFT output) + stereo waveforms.
   */
  updateFromBinnedDb(
    bandsDb: Float32Array,
    waveL: Float32Array | null,
    waveR: Float32Array | null,
    dtSec: number,
    out: VisualizerFrame,
  ): void {
    const dt = Math.min(Math.max(dtSec, 1 / 240), 0.1)
    let frameMaxDb = FLOOR_DB
    const len = Math.min(bandsDb.length, SPECTRUM_BINS)
    for (let i = 0; i < len; i++) {
      const db = bandsDb[i]!
      const val = Number.isFinite(db) ? db : FLOOR_DB
      this.rawDb[i] = val
      if (val > frameMaxDb) frameMaxDb = val
    }
    for (let i = len; i < SPECTRUM_BINS; i++) this.rawDb[i] = FLOOR_DB

    const targetCeiling = Math.max(frameMaxDb, CEILING_MIN_DB)
    if (targetCeiling > this.ceilingDb) {
      this.ceilingDb += (targetCeiling - this.ceilingDb) * (1 - Math.exp(-dt * 14))
    } else {
      this.ceilingDb += (targetCeiling - this.ceilingDb) * (1 - Math.exp(-dt * 0.75))
    }

    const floor = this.ceilingDb - DYNAMIC_RANGE_DB
    const invRange = 1 / DYNAMIC_RANGE_DB
    const specAttack = 1 - Math.exp(-dt * 34)
    const specRelease = 1 - Math.exp(-dt * 12)
    const smoothLerp = 1 - Math.exp(-dt * 7.5)

    let flux = 0
    let weightedFreq = 0
    let magSum = 0

    for (let i = 0; i < SPECTRUM_BINS; i++) {
      out.prevSpectrum[i] = out.spectrum[i]!
      const shaped = Math.pow(clamp01((this.rawDb[i]! - floor) * invRange), 1.12)
      const prev = out.spectrum[i]!
      const next = prev + (shaped - prev) * (shaped > prev ? specAttack : specRelease)
      out.spectrum[i] = next
      out.smoothSpectrum[i] = out.smoothSpectrum[i]! + (next - out.smoothSpectrum[i]!) * smoothLerp

      if (next >= this.peakHold[i]!) {
        this.peakHold[i] = next
        this.peakVel[i] = 0
      } else {
        this.peakVel[i] = this.peakVel[i]! + dt * 1.45
        this.peakHold[i] = Math.max(next, this.peakHold[i]! - this.peakVel[i]! * dt)
      }
      out.peaks[i] = this.peakHold[i]!

      const diff = shaped - this.prevMag[i]!
      if (diff > 0) flux += diff
      this.prevMag[i] = shaped

      weightedFreq += (i / (SPECTRUM_BINS - 1)) * next
      magSum += next
    }

    out.subBass = bandMean(out.spectrum, 0, 10)
    out.bass = bandMean(out.spectrum, 10, 24)
    out.mid = bandMean(out.spectrum, 24, 44)
    out.vocal = bandMean(out.spectrum, 26, 49)
    out.high = bandMean(out.spectrum, 44, 64)
    out.energy = clamp01(out.subBass * 0.25 + out.bass * 0.3 + out.mid * 0.28 + out.high * 0.17)
    out.centroid = magSum > 1e-4 ? clamp01(weightedFreq / magSum) : 0.35

    const normFlux = flux / SPECTRUM_BINS
    this.fluxAvg += (normFlux - this.fluxAvg) * (1 - Math.exp(-dt * 4))
    const rawSpike = Math.max(0, (normFlux - this.fluxAvg * 1.32) * 8.5)
    this.onsetEnv = rawSpike > this.onsetEnv ? Math.min(1, rawSpike) : this.onsetEnv * Math.exp(-dt * 9.5)
    out.onset = clamp01(this.onsetEnv)

    updateWaveforms(waveL, waveR, out)
  }
}

function bandMean(arr: Float32Array, start: number, end: number): number {
  let sum = 0
  const hi = Math.min(end, arr.length)
  const count = Math.max(1, hi - start)
  for (let i = start; i < hi; i++) sum += arr[i]!
  return clamp01(sum / count)
}

function findZeroCrossing(samples: Float32Array, maxSearch: number): number {
  const limit = Math.min(maxSearch, samples.length - 2)
  for (let i = 1; i < limit; i++) {
    if (samples[i - 1]! <= 0 && samples[i]! > 0) return i
  }
  return 0
}

function updateWaveforms(waveL: Float32Array | null, waveR: Float32Array | null, out: VisualizerFrame): void {
  if (!waveL || waveL.length === 0) {
    out.waveformL.fill(0)
    out.waveformR.fill(0)
    out.rmsL = 0
    out.rmsR = 0
    out.stereoWidth = 0
    return
  }

  const right = waveR && waveR.length === waveL.length ? waveR : waveL
  const isMonoSource = right === waveL
  const len = waveL.length
  const span = Math.min(len, 512)
  const trigger = len > span ? findZeroCrossing(waveL, len - span) : 0
  const usable = Math.max(1, len - trigger)
  const stride = Math.max(1, Math.floor(usable / WAVEFORM_SAMPLES))

  let sumL2 = 0
  let sumR2 = 0
  let sumMid2 = 0
  let sumSide2 = 0

  for (let i = 0; i < WAVEFORM_SAMPLES; i++) {
    const idx = Math.min(len - 1, trigger + i * stride)
    const l = waveL[idx]!
    const r = right[idx]!
    out.waveformL[i] = Math.max(-1, Math.min(1, l))
    out.waveformR[i] = Math.max(-1, Math.min(1, r))
    sumL2 += l * l
    sumR2 += r * r
    const mid = (l + r) * 0.5
    const side = (l - r) * 0.5
    sumMid2 += mid * mid
    sumSide2 += side * side
  }

  // Scale RMS gently to visual 0..1 meter range (typical mastered music sits around 0.15..0.45 RMS)
  out.rmsL = clamp01(Math.sqrt(sumL2 / WAVEFORM_SAMPLES) * 2.15)
  out.rmsR = clamp01(Math.sqrt(sumR2 / WAVEFORM_SAMPLES) * 2.15)
  if (isMonoSource) {
    out.stereoWidth = 0.18
  } else {
    const m = Math.sqrt(sumMid2 / WAVEFORM_SAMPLES)
    const s = Math.sqrt(sumSide2 / WAVEFORM_SAMPLES)
    out.stereoWidth = m + s > 1e-5 ? clamp01((s / (m + s)) * 2.0) : 0
  }
}

/**
 * Zero-bandwidth TrackSonic beat-grid synthesizer: drives smooth, musical visuals
 * when local audio is unavailable (remote device without telemetry, Dolby Atmos passthrough, or paused).
 */
export function synthesizeVisualizerFrame(
  out: VisualizerFrame,
  timeSec: number,
  beat: VisualizerBeatState,
  playing: boolean,
  dtSec: number,
): void {
  const dt = Math.min(Math.max(dtSec, 1 / 240), 0.1)
  const sectionScale = beat.sectionState === 0 ? 0.68 : beat.sectionState === 2 ? 0.62 : 1.0
  const energyBase = playing ? (0.35 + 0.65 * beat.trackEnergy) * sectionScale : 0.06
  const kick = playing ? beat.beatPulse * (0.45 + 0.55 * beat.danceability) : 0
  // Snare hit on beats 2 and 4 of a 4-beat bar
  const beatInBar = beat.barPhase * 4
  const snareHit =
    playing && (Math.abs(beatInBar - 1) < 0.25 || Math.abs(beatInBar - 3) < 0.25)
      ? Math.exp(-Math.min(Math.abs(beatInBar - 1), Math.abs(beatInBar - 3)) * 18) * (0.4 + 0.6 * beat.trackEnergy)
      : 0

  const smoothLerp = 1 - Math.exp(-dt * 8)

  for (let i = 0; i < SPECTRUM_BINS; i++) {
    out.prevSpectrum[i] = out.spectrum[i]!
    const u = i / (SPECTRUM_BINS - 1)
    const bassProfile = Math.exp(-Math.pow((u - 0.12) / 0.18, 2)) * (0.48 + 0.62 * kick)
    const midProfile =
      Math.exp(-Math.pow((u - 0.44) / 0.24, 2)) *
      (0.32 + 0.34 * Math.sin(timeSec * 2.1 + u * 8.0) ** 2 + 0.35 * snareHit)
    const highProfile =
      Math.exp(-Math.pow((u - 0.8) / 0.22, 2)) *
      (0.18 + 0.28 * Math.sin(timeSec * 5.7 + i * 0.9) ** 2 + 0.4 * snareHit)
    const target = clamp01((bassProfile + midProfile + highProfile) * energyBase)
    const next = out.spectrum[i]! + (target - out.spectrum[i]!) * (1 - Math.exp(-dt * 18))
    out.spectrum[i] = next
    out.smoothSpectrum[i] = out.smoothSpectrum[i]! + (next - out.smoothSpectrum[i]!) * smoothLerp
    out.peaks[i] = next >= out.peaks[i]! ? next : Math.max(next, out.peaks[i]! - dt * 0.45)
  }

  out.subBass = bandMean(out.spectrum, 0, 10)
  out.bass = bandMean(out.spectrum, 10, 24)
  out.mid = bandMean(out.spectrum, 24, 44)
  out.vocal = bandMean(out.spectrum, 26, 49)
  out.high = bandMean(out.spectrum, 44, 64)
  out.energy = clamp01(out.subBass * 0.25 + out.bass * 0.3 + out.mid * 0.28 + out.high * 0.17)
  out.onset = clamp01(Math.max(kick * 0.78, snareHit * 0.92))
  out.centroid = clamp01(0.28 + 0.42 * out.high + 0.22 * out.mid)

  const amp = playing ? 0.24 + 0.48 * out.energy : 0.03
  const f1 = 2 + (beat.keyIndex % 5) * 0.5
  const f2 = f1 * 1.5
  const phase = timeSec * (beat.bpm / 60) * Math.PI
  for (let i = 0; i < WAVEFORM_SAMPLES; i++) {
    const t = (i / WAVEFORM_SAMPLES) * Math.PI * 2
    const l = Math.sin(t * f1 + phase) * 0.65 + Math.sin(t * f2 - phase * 1.3) * 0.35
    const r = Math.sin(t * f1 + phase + 0.65) * 0.65 + Math.cos(t * f2 + phase * 1.1) * 0.35
    out.waveformL[i] = Math.max(-1, Math.min(1, l * amp))
    out.waveformR[i] = Math.max(-1, Math.min(1, r * amp))
  }
  out.rmsL = clamp01(amp * 0.92)
  out.rmsR = clamp01(amp * 0.88)
  out.stereoWidth = playing ? 0.45 : 0.1
}
