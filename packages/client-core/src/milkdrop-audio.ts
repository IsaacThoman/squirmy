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

    // Advance oscillator phases smoothly by dt so consecutive frames are phase-coherent.
    for (let k = 0; k < BAND_COUNT; k++) {
      this.phases[k] = (this.phases[k]! + TWO_PI * BAND_FREQUENCIES[k]! * dt) % TWO_PI
    }

    // Use a gentle onset transient envelope across the first quarter of the window.
    const onsetGain = onset * 0.28

    for (let n = 0; n < MILKDROP_FFT_SIZE; n++) {
      const t = n / SAMPLE_RATE
      let sampleL = 0
      let sampleR = 0
      for (let k = 0; k < BAND_COUNT; k++) {
        const amp = this.amplitudes[k]!
        if (amp < 1e-4) continue
        const basePhase = this.phases[k]! + TWO_PI * BAND_FREQUENCIES[k]! * t
        // Stereo decorrelation grows smoothly with frequency and stereo width.
        const stereoShift = width * (0.15 + 1.15 * (k / (BAND_COUNT - 1))) * Math.PI * 0.5
        sampleL += amp * Math.sin(basePhase - stereoShift)
        sampleR += amp * Math.sin(basePhase + stereoShift)
      }

      if (onsetGain > 1e-4 && n < 256) {
        const env = (1 - n / 256) * onsetGain
        const transient = Math.sin(n * 0.37 + this.phases[18]!) * env
        sampleL += transient
        sampleR += transient * (1 - width * 0.35)
      }

      const l = Math.tanh(sampleL * norm * leftBalance)
      const r = Math.tanh(sampleR * norm * rightBalance)
      const m = 0.5 * (l + r)
      this.timeByteArray[n] = clampByte(m)
      this.timeByteArrayL[n] = clampByte(l)
      this.timeByteArrayR[n] = clampByte(r)
    }

    return this.levels
  }
}
