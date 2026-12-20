import {
  SPECTRUM_BINS,
  TELEMETRY_BANDS,
  TELEMETRY_FRAME_BYTES,
  TELEMETRY_FRAME_MAGIC,
  WAVEFORM_SAMPLES,
  type TelemetryFrame,
  type VisualizerFrame,
} from './types.js'

const FLAG_PLAYING = 1 << 0
const FLAG_STEREO_VALID = 1 << 1
const FLAG_BEAT_LOCKED = 1 << 2

function clampByte(v: number): number {
  const n = Math.round(v * 255)
  return n < 0 ? 0 : n > 255 ? 255 : n
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v
}

/**
 * Encodes a live audio frame into a fixed 48-byte binary telemetry payload (~1.2–1.4 KB/s at 25–30 Hz):
 *  [0]     magic/version (0x51)
 *  [1]     flags (playing | stereoValid | beatLocked)
 *  [2..9]  serverTimeMs (float64 LE)
 *  [10]    bass (uint8)
 *  [11]    mid (uint8)
 *  [12]    high (uint8)
 *  [13]    onset (uint8)
 *  [14]    rmsL (uint8)
 *  [15]    rmsR (uint8)
 *  [16..47] 32 quantized log-spaced spectrum bands (uint8, 20 Hz..16 kHz)
 */
export function encodeTelemetryFrame(
  input: {
    serverTimeMs: number
    playing: boolean
    stereoValid?: boolean
    beatLocked?: boolean
    bass: number
    mid: number
    high: number
    onset: number
    rmsL: number
    rmsR: number
    /** Either 32 bands directly or 64 bands (paired and averaged into 32). */
    spectrum: Float32Array
  },
  out: Uint8Array = new Uint8Array(TELEMETRY_FRAME_BYTES),
): Uint8Array {
  if (out.byteLength < TELEMETRY_FRAME_BYTES) {
    throw new Error(`Telemetry buffer must be at least ${TELEMETRY_FRAME_BYTES} bytes`)
  }
  const view = new DataView(out.buffer, out.byteOffset, TELEMETRY_FRAME_BYTES)
  out[0] = TELEMETRY_FRAME_MAGIC
  let flags = 0
  if (input.playing) flags |= FLAG_PLAYING
  if (input.stereoValid) flags |= FLAG_STEREO_VALID
  if (input.beatLocked) flags |= FLAG_BEAT_LOCKED
  out[1] = flags
  view.setFloat64(2, input.serverTimeMs, true)
  out[10] = clampByte(input.bass)
  out[11] = clampByte(input.mid)
  out[12] = clampByte(input.high)
  out[13] = clampByte(input.onset)
  out[14] = clampByte(input.rmsL)
  out[15] = clampByte(input.rmsR)

  const src = input.spectrum
  if (src.length >= SPECTRUM_BINS) {
    for (let i = 0; i < TELEMETRY_BANDS; i++) {
      const avg = (src[i * 2]! + src[i * 2 + 1]!) * 0.5
      out[16 + i] = clampByte(avg)
    }
  } else {
    for (let i = 0; i < TELEMETRY_BANDS; i++) {
      const idx = Math.min(src.length - 1, i)
      out[16 + i] = idx >= 0 ? clampByte(src[idx]!) : 0
    }
  }
  return out.byteLength === TELEMETRY_FRAME_BYTES ? out : out.subarray(0, TELEMETRY_FRAME_BYTES)
}

/** Convenience encoder directly from a populated VisualizerFrame. */
export function encodeVisualizerFrame(
  frame: VisualizerFrame,
  serverTimeMs: number,
  playing: boolean,
  beatLocked = false,
  out?: Uint8Array,
): Uint8Array {
  return encodeTelemetryFrame(
    {
      serverTimeMs,
      playing,
      stereoValid: frame.stereoWidth > 0.01,
      beatLocked,
      bass: frame.bass,
      mid: frame.mid,
      high: frame.high,
      onset: frame.onset,
      rmsL: frame.rmsL,
      rmsR: frame.rmsR,
      spectrum: frame.spectrum,
    },
    out,
  )
}

/** Validates and decodes a 48-byte binary telemetry frame. Returns null on malformed payloads. */
export function decodeTelemetryFrame(raw: ArrayBuffer | ArrayBufferView): TelemetryFrame | null {
  const bytes =
    raw instanceof ArrayBuffer
      ? new Uint8Array(raw)
      : new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
  if (bytes.byteLength !== TELEMETRY_FRAME_BYTES) return null
  if (bytes[0] !== TELEMETRY_FRAME_MAGIC) return null

  const view = new DataView(bytes.buffer, bytes.byteOffset, TELEMETRY_FRAME_BYTES)
  const serverTimeMs = view.getFloat64(2, true)
  if (!Number.isFinite(serverTimeMs)) return null

  const flags = bytes[1]!
  const bands = new Float32Array(TELEMETRY_BANDS)
  for (let i = 0; i < TELEMETRY_BANDS; i++) {
    bands[i] = bytes[16 + i]! / 255
  }

  return {
    serverTimeMs,
    playing: (flags & FLAG_PLAYING) !== 0,
    stereoValid: (flags & FLAG_STEREO_VALID) !== 0,
    beatLocked: (flags & FLAG_BEAT_LOCKED) !== 0,
    bass: bytes[10]! / 255,
    mid: bytes[11]! / 255,
    high: bytes[12]! / 255,
    onset: bytes[13]! / 255,
    rmsL: bytes[14]! / 255,
    rmsR: bytes[15]! / 255,
    bands,
  }
}

const DEFAULT_BUFFER_DELAY_MS = 100
const STALE_TIMEOUT_MS = 650
const MAX_QUEUED_FRAMES = 48

/**
 * Clock-synced jitter buffer for remote & Listen Together visualizer telemetry.
 * Buffers ~100 ms of timestamped frames from the active playback device and linearly
 * interpolates between adjacent frames at 60/120 Hz, smoothly upsampling 32 -> 64 bands.
 */
export class TelemetryJitterBuffer {
  private readonly delayMs: number
  private readonly staleMs: number
  private queue: TelemetryFrame[] = []
  private lastArrivalLocalMs = -Infinity
  private phaseAccum = 0

  constructor(options?: { delayMs?: number; staleMs?: number }) {
    this.delayMs = options?.delayMs ?? DEFAULT_BUFFER_DELAY_MS
    this.staleMs = options?.staleMs ?? STALE_TIMEOUT_MS
  }

  clear(): void {
    this.queue = []
    this.lastArrivalLocalMs = -Infinity
  }

  push(raw: ArrayBuffer | ArrayBufferView | TelemetryFrame, localNowMs = Date.now()): boolean {
    const frame =
      raw instanceof ArrayBuffer || ArrayBuffer.isView(raw) ? decodeTelemetryFrame(raw) : raw
    if (!frame) return false

    this.lastArrivalLocalMs = localNowMs

    // Keep queue ordered by serverTimeMs, dropping out-of-order duplicates.
    if (this.queue.length > 0) {
      const last = this.queue[this.queue.length - 1]!
      if (frame.serverTimeMs < last.serverTimeMs - 2000) {
        // Clock jumped backwards (e.g. device handoff); reset buffer cleanly.
        this.queue = [frame]
        return true
      }
      if (frame.serverTimeMs <= last.serverTimeMs) {
        return true
      }
    }

    this.queue.push(frame)
    if (this.queue.length > MAX_QUEUED_FRAMES) {
      this.queue.splice(0, this.queue.length - MAX_QUEUED_FRAMES)
    }
    return true
  }

  /** True if fresh live telemetry has arrived recently. */
  isLive(localNowMs = Date.now()): boolean {
    return this.queue.length > 0 && localNowMs - this.lastArrivalLocalMs <= this.staleMs
  }

  /**
   * Samples the interpolated live telemetry at `serverNowMs - delayMs` into `out`.
   * Returns `true` when live telemetry populated `out`, or `false` if caller should fall back.
   */
  sample(serverNowMs: number, dtSec: number, out: VisualizerFrame, localNowMs = Date.now()): boolean {
    if (!this.isLive(localNowMs) || this.queue.length === 0) return false

    const targetTime = serverNowMs - this.delayMs

    // Drop old frames no longer needed for interpolation (keep one frame before targetTime).
    while (this.queue.length > 2 && this.queue[1]!.serverTimeMs <= targetTime) {
      this.queue.shift()
    }

    let a = this.queue[0]!
    let b = a
    let alpha = 0

    if (this.queue.length >= 2) {
      for (let i = 0; i < this.queue.length - 1; i++) {
        const curr = this.queue[i]!
        const next = this.queue[i + 1]!
        if (targetTime >= curr.serverTimeMs && targetTime <= next.serverTimeMs) {
          a = curr
          b = next
          const span = Math.max(1, next.serverTimeMs - curr.serverTimeMs)
          alpha = clamp01((targetTime - curr.serverTimeMs) / span)
          break
        }
        if (i === this.queue.length - 2 && targetTime > next.serverTimeMs) {
          a = next
          b = next
          alpha = 0
        }
      }
    }

    // If the newest buffered frame is way behind serverNowMs, consider stream stale.
    const latest = this.queue[this.queue.length - 1]!
    if (serverNowMs - latest.serverTimeMs > this.staleMs + this.delayMs) {
      return false
    }

    const dt = Math.min(Math.max(dtSec, 1 / 240), 0.1)
    const smoothLerp = 1 - Math.exp(-dt * 8.5)

    // Smoothly upsample 32 -> 64 bands using linear interpolation across adjacent pairs.
    let weightedFreq = 0
    let magSum = 0
    for (let i = 0; i < SPECTRUM_BINS; i++) {
      out.prevSpectrum[i] = out.spectrum[i]!
      const pos = (i / (SPECTRUM_BINS - 1)) * (TELEMETRY_BANDS - 1)
      const i0 = Math.floor(pos)
      const i1 = Math.min(TELEMETRY_BANDS - 1, i0 + 1)
      const frac = pos - i0

      const valA = a.bands[i0]! * (1 - frac) + a.bands[i1]! * frac
      const valB = b.bands[i0]! * (1 - frac) + b.bands[i1]! * frac
      const val = clamp01(valA + (valB - valA) * alpha)

      out.spectrum[i] = val
      out.smoothSpectrum[i] = out.smoothSpectrum[i]! + (val - out.smoothSpectrum[i]!) * smoothLerp
      out.peaks[i] = val >= out.peaks[i]! ? val : Math.max(val, out.peaks[i]! - dt * 0.55)

      weightedFreq += (i / (SPECTRUM_BINS - 1)) * val
      magSum += val
    }

    const lerp = (x: number, y: number): number => clamp01(x + (y - x) * alpha)
    out.bass = lerp(a.bass, b.bass)
    out.mid = lerp(a.mid, b.mid)
    out.high = lerp(a.high, b.high)
    out.onset = lerp(a.onset, b.onset)
    out.rmsL = lerp(a.rmsL, b.rmsL)
    out.rmsR = lerp(a.rmsR, b.rmsR)

    // Reconstruct subBass and vocal from the 64-bin spectrum.
    let subSum = 0
    for (let i = 0; i < 10; i++) subSum += out.spectrum[i]!
    out.subBass = clamp01(subSum / 10)
    let vocSum = 0
    for (let i = 26; i < 49; i++) vocSum += out.spectrum[i]!
    out.vocal = clamp01(vocSum / 23)

    out.energy = clamp01(out.subBass * 0.25 + out.bass * 0.3 + out.mid * 0.28 + out.high * 0.17)
    out.centroid = magSum > 1e-4 ? clamp01(weightedFreq / magSum) : 0.35

    const rmsDiff = Math.abs(out.rmsL - out.rmsR)
    const rmsSum = out.rmsL + out.rmsR
    out.stereoWidth = a.stereoValid || b.stereoValid ? clamp01(0.32 + (rmsSum > 1e-4 ? rmsDiff / rmsSum : 0)) : 0.18

    // Reconstruct phase-coherent stereo waveform from live bands + L/R RMS so scope & warp dance in lockstep.
    this.phaseAccum += dt * (4.5 + out.energy * 6.0)
    const p = this.phaseAccum
    const ampL = Math.max(0.02, out.rmsL * 0.85)
    const ampR = Math.max(0.02, out.rmsR * 0.85)
    const stereoPhase = 0.55 + out.stereoWidth * 0.9
    for (let i = 0; i < WAVEFORM_SAMPLES; i++) {
      const u = (i / WAVEFORM_SAMPLES) * Math.PI * 2
      const wL =
        Math.sin(u * 2 + p) * (0.45 + 0.45 * out.bass) +
        Math.sin(u * 5 - p * 1.4) * (0.25 + 0.35 * out.mid) +
        Math.sin(u * 11 + p * 2.3) * (0.12 + 0.28 * out.high)
      const wR =
        Math.sin(u * 2 + p + stereoPhase) * (0.45 + 0.45 * out.bass) +
        Math.sin(u * 5 - p * 1.4 - stereoPhase * 0.7) * (0.25 + 0.35 * out.mid) +
        Math.cos(u * 11 + p * 2.1) * (0.12 + 0.28 * out.high)
      out.waveformL[i] = Math.max(-1, Math.min(1, wL * ampL))
      out.waveformR[i] = Math.max(-1, Math.min(1, wR * ampR))
    }

    return true
  }
}
