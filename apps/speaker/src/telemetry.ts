import {
  AudioFeatureExtractor,
  createVisualizerFrame,
  encodeVisualizerFrame,
  RealFft,
  type VisualizerFrame,
} from '@squirmy/visualizers'
import type { PcmTap, PcmTapSlice } from './engine.js'

const FFT_SIZE = 2048
const FFT_MASK = FFT_SIZE - 1
const HALF_FFT = FFT_SIZE >> 1
const WAVE_WINDOW = 1024
const DEFAULT_INTERVAL_MS = 40
const INV_S32 = 1 / 2_147_483_648
const INV_S16 = 1 / 32_768
/**
 * Coherent gain of a Hann window is 0.5, and a real cosine splits across ±f, so a full-scale
 * sine wave yields |X[k]| = N / 4. Dividing power by (N / 4)^2 puts 0 dBFS tones at 0 dBFS.
 */
const POWER_SCALE = 1 / ((FFT_SIZE * 0.25) * (FFT_SIZE * 0.25))
const FLOOR_DB = -120
const LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1

/**
 * Integer decimation factor targeting ~44.1–48 kHz effective FFT rate so bass bin resolution
 * (~23 Hz/bin) and Raspberry Pi CPU load remain constant even on 96–192 kHz Hi-Res streams.
 */
export function decimationFactor(sampleRate: number): number {
  return Math.max(1, Math.round(sampleRate / 48_000))
}

export type SpeakerTelemetryOptions = {
  /** Invoked at ~25 Hz with each encoded 48-byte telemetry frame. */
  onFrame: (frame: Uint8Array) => void
  /** Estimated server epoch milliseconds. Defaults to `Date.now`. */
  serverNow?: () => number
  /** Target emission interval in milliseconds. Defaults to 40 (~25 Hz). */
  intervalMs?: number
}

/**
 * Pure-JS live visualizer telemetry analyzer for the speaker's pre-gain PCM tap.
 * Converts decoded `s16le`/`s32le` interleaved PCM into Hann-windowed 2048-point FFT spectra,
 * feeds `AudioFeatureExtractor`, and emits packed 48-byte telemetry frames at ~25 Hz.
 */
export class SpeakerTelemetry {
  private readonly onFrame: (frame: Uint8Array) => void
  private readonly serverNow: () => number
  private readonly intervalMs: number
  private readonly fft = new RealFft(FFT_SIZE)
  private readonly extractor = new AudioFeatureExtractor()
  private readonly frame: VisualizerFrame = createVisualizerFrame()

  private readonly hann = new Float32Array(FFT_SIZE)
  private readonly ringL = new Float32Array(FFT_SIZE)
  private readonly ringR = new Float32Array(FFT_SIZE)
  private readonly waveL = new Float32Array(WAVE_WINDOW)
  private readonly waveR = new Float32Array(WAVE_WINDOW)
  private readonly windowed = new Float32Array(FFT_SIZE)
  private readonly power = new Float32Array(HALF_FFT + 1)
  private readonly freqDb = new Float32Array(HALF_FFT)

  private sampleRate = 0
  private factor = 1
  private effectiveRate = 48_000
  private emitEverySamples = Math.round((48_000 * DEFAULT_INTERVAL_MS) / 1000)

  private ringPos = 0
  private ringFilled = 0
  private decimSumL = 0
  private decimSumR = 0
  private decimCount = 0
  private samplesSinceEmit = 0

  /** Bound `PcmTap` callback suitable for `engine.setPcmTap(telemetry.tap)`. */
  readonly tap: PcmTap = (slice) => this.push(slice)

  constructor(options: SpeakerTelemetryOptions) {
    this.onFrame = options.onFrame
    this.serverNow = options.serverNow ?? (() => Date.now())
    this.intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS
    for (let i = 0; i < FFT_SIZE; i++) {
      this.hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / FFT_SIZE))
    }
  }

  /** Clears buffered samples and adaptive feature state when demand turns off or restarts. */
  reset(): void {
    this.sampleRate = 0
    this.factor = 1
    this.effectiveRate = 48_000
    this.emitEverySamples = Math.max(1, Math.round((this.effectiveRate * this.intervalMs) / 1000))
    this.clearRing()
    this.extractor.reset()
    this.frame.spectrum.fill(0)
    this.frame.peaks.fill(0)
    this.frame.smoothSpectrum.fill(0)
    this.frame.prevSpectrum.fill(0)
    this.frame.waveformL.fill(0)
    this.frame.waveformR.fill(0)
    this.frame.subBass = 0
    this.frame.bass = 0
    this.frame.mid = 0
    this.frame.vocal = 0
    this.frame.high = 0
    this.frame.energy = 0
    this.frame.onset = 0
    this.frame.centroid = 0.35
    this.frame.stereoWidth = 0.25
    this.frame.rmsL = 0
    this.frame.rmsR = 0
  }

  /** Ingests one heard pre-gain PCM slice from `PcmEngine`. */
  push(slice: PcmTapSlice): void {
    const { pcm, frameOffset, frameCount, format, playing } = slice
    const channels = format.channels
    if (frameCount <= 0 || channels <= 0 || format.sampleRate <= 0) return

    const wide = format.encoding === 's32le'
    const sampleBytes = wide ? 4 : 2
    const frameBytes = channels * sampleBytes
    const startByte = frameOffset * frameBytes
    if (startByte < 0 || startByte >= pcm.length) return
    const available = Math.floor((pcm.length - startByte) / frameBytes)
    const count = Math.min(frameCount, available)
    if (count <= 0) return

    if (format.sampleRate !== this.sampleRate) {
      this.configureRate(format.sampleRate)
    }

    const scale = wide ? INV_S32 : INV_S16
    const stereo = channels > 1
    const aligned = LITTLE_ENDIAN && (pcm.byteOffset + startByte) % sampleBytes === 0

    if (aligned) {
      const samples = wide
        ? new Int32Array(pcm.buffer, pcm.byteOffset + startByte, count * channels)
        : new Int16Array(pcm.buffer, pcm.byteOffset + startByte, count * channels)
      if (this.factor === 1) {
        for (let i = 0; i < count; i++) {
          const base = i * channels
          const l = samples[base]! * scale
          const r = stereo ? samples[base + 1]! * scale : l
          this.pushDecimated(l, r, playing, count - 1 - i)
        }
      } else {
        const invFactor = 1 / this.factor
        for (let i = 0; i < count; i++) {
          const base = i * channels
          const l = samples[base]! * scale
          const r = stereo ? samples[base + 1]! * scale : l
          this.decimSumL += l
          this.decimSumR += r
          this.decimCount++
          if (this.decimCount >= this.factor) {
            const avgL = this.decimSumL * invFactor
            const avgR = this.decimSumR * invFactor
            this.decimSumL = 0
            this.decimSumR = 0
            this.decimCount = 0
            this.pushDecimated(avgL, avgR, playing, (count - 1 - i) / this.factor)
          }
        }
      }
      return
    }

    const view = new DataView(pcm.buffer, pcm.byteOffset + startByte, count * frameBytes)
    const invFactor = 1 / this.factor
    for (let i = 0; i < count; i++) {
      const base = i * frameBytes
      const l = (wide ? view.getInt32(base, true) : view.getInt16(base, true)) * scale
      const r = stereo
        ? (wide ? view.getInt32(base + sampleBytes, true) : view.getInt16(base + sampleBytes, true)) * scale
        : l
      if (this.factor === 1) {
        this.pushDecimated(l, r, playing, count - 1 - i)
      } else {
        this.decimSumL += l
        this.decimSumR += r
        this.decimCount++
        if (this.decimCount >= this.factor) {
          const avgL = this.decimSumL * invFactor
          const avgR = this.decimSumR * invFactor
          this.decimSumL = 0
          this.decimSumR = 0
          this.decimCount = 0
          this.pushDecimated(avgL, avgR, playing, (count - 1 - i) / this.factor)
        }
      }
    }
  }

  private configureRate(sampleRate: number): void {
    this.sampleRate = sampleRate
    this.factor = decimationFactor(sampleRate)
    this.effectiveRate = sampleRate / this.factor
    this.emitEverySamples = Math.max(1, Math.round((this.effectiveRate * this.intervalMs) / 1000))
    this.clearRing()
  }

  private clearRing(): void {
    this.ringL.fill(0)
    this.ringR.fill(0)
    this.ringPos = 0
    this.ringFilled = 0
    this.decimSumL = 0
    this.decimSumR = 0
    this.decimCount = 0
    this.samplesSinceEmit = 0
  }

  private pushDecimated(l: number, r: number, playing: boolean, remainingDecimated: number): void {
    this.ringL[this.ringPos] = l
    this.ringR[this.ringPos] = r
    this.ringPos = (this.ringPos + 1) & FFT_MASK
    if (this.ringFilled < FFT_SIZE) this.ringFilled++
    this.samplesSinceEmit++
    if (this.ringFilled >= FFT_SIZE && this.samplesSinceEmit >= this.emitEverySamples) {
      this.emitFrame(playing, remainingDecimated)
    }
  }

  private emitFrame(playing: boolean, remainingDecimated: number): void {
    const waveStart = FFT_SIZE - WAVE_WINDOW
    for (let i = 0; i < FFT_SIZE; i++) {
      const idx = (this.ringPos + i) & FFT_MASK
      const l = this.ringL[idx]!
      const r = this.ringR[idx]!
      this.windowed[i] = (l + r) * 0.5 * this.hann[i]!
      if (i >= waveStart) {
        const w = i - waveStart
        this.waveL[w] = l
        this.waveR[w] = r
      }
    }

    this.fft.power(this.windowed, this.power)
    for (let k = 0; k < HALF_FFT; k++) {
      const p = this.power[k]! * POWER_SCALE
      this.freqDb[k] = p > 1e-12 ? 10 * Math.log10(p) : FLOOR_DB
    }

    const dtSec = this.samplesSinceEmit / this.effectiveRate
    this.samplesSinceEmit = 0
    this.extractor.updateFromDb(this.freqDb, this.effectiveRate, this.waveL, this.waveR, dtSec, this.frame)

    const serverTimeMs = this.serverNow() - (remainingDecimated / this.effectiveRate) * 1000
    const bytes = encodeVisualizerFrame(this.frame, serverTimeMs, playing)
    this.onFrame(bytes)
  }
}
