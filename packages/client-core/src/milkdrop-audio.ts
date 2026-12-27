export const MILKDROP_FFT_SIZE = 1024

const BAND_COUNT = 32
const SAMPLE_RATE = 44_100
const TWO_PI = Math.PI * 2

// Log-spaced center frequencies across 20 Hz..16 kHz matching SVIS's 32 bands.
const BAND_FREQUENCIES = Float64Array.from(
  { length: BAND_COUNT },
  (_, index) => 20 * 800 ** ((index + 0.5) / BAND_COUNT),
)

// Slight golden-ratio initial phase spread avoids an unnatural impulse spike at t=0.
const INITIAL_PHASES = Float64Array.from(
  { length: BAND_COUNT },
  (_, index) => (index * 2.399963229728653) % TWO_PI,
)

// Unit phasor increments per sample avoid calling Math.sin() in the 32 x 1024 inner loop.
const STEP_COS = Float64Array.from(
  { length: BAND_COUNT },
  (_, index) => Math.cos((TWO_PI * BAND_FREQUENCIES[index]!) / SAMPLE_RATE),
)
const STEP_SIN = Float64Array.from(
  { length: BAND_COUNT },
  (_, index) => Math.sin((TWO_PI * BAND_FREQUENCIES[index]!) / SAMPLE_RATE),
)
const STEREO_FACTOR = Float64Array.from(
  { length: BAND_COUNT },
  (_, index) => (0.15 + 1.15 * (index / (BAND_COUNT - 1))) * Math.PI * 0.5,
)
const ONSET_STEP_COS = Math.cos(0.37)
const ONSET_STEP_SIN = Math.sin(0.37)

export type MilkdropAudioLevels = {
  readonly timeByteArray: Uint8Array
  readonly timeByteArrayL: Uint8Array
  readonly timeByteArrayR: Uint8Array
}

export type MilkdropSynthInput = {
  readonly bands: ArrayLike<number>
  readonly onset?: number
  readonly leftRms?: number
  readonly rightRms?: number
  readonly width?: number
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0
  return value <= 0 ? 0 : value >= 1 ? 1 : value
}

function clampByte(value: number): number {
  const rounded = Math.round(128 + value * 127)
  return rounded <= 0 ? 0 : rounded >= 255 ? 255 : rounded
}

/**
 * Synthesizes a phase-coherent stereo 1024-sample PCM waveform (`Uint8Array` centered at 128)
 * from Squirmy's 32- or 64-band `SVIS` / socket visualizer features so MilkDrop reacts cleanly
 * during remote playback (Connect / Listen Together) without streaming raw audio.
 */
export class MilkdropWaveformSynth {
  readonly timeByteArray = new Uint8Array(MILKDROP_FFT_SIZE)
  readonly timeByteArrayL = new Uint8Array(MILKDROP_FFT_SIZE)
  readonly timeByteArrayR = new Uint8Array(MILKDROP_FFT_SIZE)
  private readonly phases = new Float64Array(INITIAL_PHASES)
  private readonly amplitudes = new Float64Array(BAND_COUNT)
  private readonly accL = new Float64Array(MILKDROP_FFT_SIZE)
  private readonly accR = new Float64Array(MILKDROP_FFT_SIZE)
  private readonly levels: MilkdropAudioLevels

  constructor() {
    this.levels = {
      timeByteArray: this.timeByteArray,
      timeByteArrayL: this.timeByteArrayL,
      timeByteArrayR: this.timeByteArrayR,
    }
    this.reset()
  }

  reset(): void {
    this.phases.set(INITIAL_PHASES)
    this.amplitudes.fill(0)
    this.timeByteArray.fill(128)
    this.timeByteArrayL.fill(128)
    this.timeByteArrayR.fill(128)
  }

  synthesize(input: MilkdropSynthInput, dtSeconds: number): MilkdropAudioLevels {
    const dt = Number.isFinite(dtSeconds) ? Math.max(0, Math.min(0.1, dtSeconds)) : 0
    const { bands } = input
    const bandLen = bands.length
    let energySum = 0

    for (let k = 0; k < BAND_COUNT; k++) {
      let level = 0
      if (bandLen >= BAND_COUNT) {
        const start = Math.floor((k * bandLen) / BAND_COUNT)
        const end = Math.max(start + 1, Math.floor(((k + 1) * bandLen) / BAND_COUNT))
        for (let j = start; j < end; j++) {
          level = Math.max(level, clamp01(bands[j] ?? 0))
        }
      } else if (bandLen > 0) {
        level = clamp01(bands[Math.floor((k * bandLen) / BAND_COUNT)] ?? 0)
      }
      // Emphasize spectral peaks slightly so MilkDrop's bass/mid/treb ratios stay lively.
      const amp = level * level
      this.amplitudes[k] = amp
      energySum += amp
    }

    const onset = clamp01(input.onset ?? 0)
    if (energySum < 1e-6 && onset < 1e-6) {
      this.timeByteArray.fill(128)
      this.timeByteArrayL.fill(128)
      this.timeByteArrayR.fill(128)
      return this.levels
    }

    const width = clamp01(input.width ?? 0)
    const leftRms = clamp01(input.leftRms ?? 0)
    const rightRms = clamp01(input.rightRms ?? 0)
    const stereoRms = leftRms + rightRms
    const leftBalance = stereoRms > 1e-4 ? Math.min(1.35, (2 * leftRms) / stereoRms) : 1
    const rightBalance = stereoRms > 1e-4 ? Math.min(1.35, (2 * rightRms) / stereoRms) : 1

    // Normalize sum so typical music peaks around +/-0.85 without constant hard clipping.
    const norm = 0.85 / Math.max(1.8, Math.sqrt(energySum * 2.2))

    const accL = this.accL
    const accR = this.accR
    accL.fill(0)
    accR.fill(0)

    // Advance oscillator phases smoothly by dt and accumulate each active band via unit-phasor recurrence.
    for (let k = 0; k < BAND_COUNT; k++) {
      const phase = (this.phases[k]! + TWO_PI * BAND_FREQUENCIES[k]! * dt) % TWO_PI
      this.phases[k] = phase
      const amp = this.amplitudes[k]!
      if (amp < 1e-4) continue
      // Stereo decorrelation grows smoothly with frequency and stereo width:
      // sin(phi - s) = cos(s)*sin(phi) - sin(s)*cos(phi), sin(phi + s) = cos(s)*sin(phi) + sin(s)*cos(phi).
      const stereoShift = width * STEREO_FACTOR[k]!
      const aCos = amp * Math.cos(stereoShift)
      const aSin = amp * Math.sin(stereoShift)
      let c = Math.cos(phase)
      let s = Math.sin(phase)
      const dc = STEP_COS[k]!
      const ds = STEP_SIN[k]!
      for (let n = 0; n < MILKDROP_FFT_SIZE; n++) {
        const mid = aCos * s
        const side = aSin * c
        accL[n] = accL[n]! + (mid - side)
        accR[n] = accR[n]! + (mid + side)
        const nextC = c * dc - s * ds
        s = s * dc + c * ds
        c = nextC
      }
    }

    // Use a gentle onset transient envelope across the first quarter of the window.
    const onsetGain = onset * 0.28
    if (onsetGain > 1e-4) {
      let tc = Math.cos(this.phases[18]!)
      let ts = Math.sin(this.phases[18]!)
      const rScale = 1 - width * 0.35
      for (let n = 0; n < 256; n++) {
        const transient = ts * (1 - n / 256) * onsetGain
        accL[n] = accL[n]! + transient
        accR[n] = accR[n]! + transient * rScale
        const nextC = tc * ONSET_STEP_COS - ts * ONSET_STEP_SIN
        ts = ts * ONSET_STEP_COS + tc * ONSET_STEP_SIN
        tc = nextC
      }
    }

    const scaleL = norm * leftBalance
    const scaleR = norm * rightBalance
    const outM = this.timeByteArray
    const outL = this.timeByteArrayL
    const outR = this.timeByteArrayR
    for (let n = 0; n < MILKDROP_FFT_SIZE; n++) {
      const l = Math.tanh(accL[n]! * scaleL)
      const r = Math.tanh(accR[n]! * scaleR)
      const m = 0.5 * (l + r)
      outM[n] = clampByte(m)
      outL[n] = clampByte(l)
      outR[n] = clampByte(r)
    }

    return this.levels
  }
}
