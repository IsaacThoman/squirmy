import type { VisualizerSync } from '@squirmy/contracts'
import {
  VISUALIZER_ENVELOPE_HEADER_BYTES,
  VISUALIZER_ENVELOPE_HOP_MS,
  VISUALIZER_ENVELOPE_MAGIC,
  VISUALIZER_ENVELOPE_STRIDE,
  VISUALIZER_ENVELOPE_VERSION,
} from '@squirmy/contracts/runtime'

/** Decoded & interpolated feature frame at a given track position. */
export type VisualizerTimelineSample = {
  /** 32 log-spaced bands (20 Hz–16 kHz), each 0..1. */
  bands: Float32Array
  sub: number
  bass: number
  mid: number
  vocal: number
  high: number
  onset: number
  leftRms: number
  rightRms: number
  width: number
  centroid: number
}

export function createTimelineSample(): VisualizerTimelineSample {
  return {
    bands: new Float32Array(32),
    sub: 0,
    bass: 0,
    mid: 0,
    vocal: 0,
    high: 0,
    onset: 0,
    leftRms: 0,
    rightRms: 0,
    width: 0,
    centroid: 0,
  }
}

/** Encodes a 16-byte `SVIS` v1 binary header. */
export function encodeEnvelopeHeader(durationMs: number, frameCount: number): Uint8Array {
  const header = new Uint8Array(VISUALIZER_ENVELOPE_HEADER_BYTES)
  const view = new DataView(header.buffer)
  view.setUint32(0, VISUALIZER_ENVELOPE_MAGIC, true)
  header[4] = VISUALIZER_ENVELOPE_VERSION
  header[5] = VISUALIZER_ENVELOPE_HOP_MS
  header[6] = VISUALIZER_ENVELOPE_STRIDE
  header[7] = 0
  view.setUint32(8, Math.max(0, Math.round(durationMs)) >>> 0, true)
  view.setUint32(12, Math.max(0, Math.round(frameCount)) >>> 0, true)
  return header
}

/**
 * Progressive parser and sub-frame interpolator for `SVIS` v1 binary audio envelopes.
 * Accepts arbitrary HTTP stream chunks or a complete buffer, and interpolates linearly
 * between adjacent 20 ms hops at any display refresh rate (60/120 Hz) with zero allocations.
 */
export class VisualizerEnvelope {
  private buffer = new Uint8Array(0)
  private used = 0
  private parsedHeader = false
  private _hopMs = VISUALIZER_ENVELOPE_HOP_MS
  private _stride = VISUALIZER_ENVELOPE_STRIDE
  private _durationMs = 0
  private _declaredFrames = 0
  private _complete = false

  get hopMs(): number { return this._hopMs }
  get stride(): number { return this._stride }
  get durationMs(): number { return this._durationMs }
  get declaredFrames(): number { return this._declaredFrames }
  get complete(): boolean { return this._complete }
  get byteLength(): number { return this.used }

  /** Number of complete frames currently available in memory. */
  get frameCount(): number {
    if (!this.parsedHeader || this.used < VISUALIZER_ENVELOPE_HEADER_BYTES) return 0
    return Math.floor((this.used - VISUALIZER_ENVELOPE_HEADER_BYTES) / this._stride)
  }

  /** Raw valid bytes collected so far (for handing off to a native renderer). */
  bytes(): Uint8Array {
    return this.buffer.subarray(0, this.used)
  }

  /** Appends a chunk from a stream or a full buffer. Returns false if the header is invalid. */
  append(chunk: Uint8Array): boolean {
    if (chunk.byteLength === 0) return true
    this.ensureCapacity(this.used + chunk.byteLength)
    this.buffer.set(chunk, this.used)
    this.used += chunk.byteLength
    if (!this.parsedHeader && this.used >= VISUALIZER_ENVELOPE_HEADER_BYTES) {
      const view = new DataView(this.buffer.buffer, this.buffer.byteOffset, VISUALIZER_ENVELOPE_HEADER_BYTES)
      const magic = view.getUint32(0, true)
      const version = this.buffer[4]!
      const hopMs = this.buffer[5]!
      const stride = this.buffer[6]!
      if (magic !== VISUALIZER_ENVELOPE_MAGIC || version !== VISUALIZER_ENVELOPE_VERSION || hopMs <= 0 || stride < VISUALIZER_ENVELOPE_STRIDE) {
        this.used = 0
        return false
      }
      this._hopMs = hopMs
      this._stride = stride
      this._durationMs = view.getUint32(8, true)
      this._declaredFrames = view.getUint32(12, true)
      this.parsedHeader = true
    }
    return true
  }

  markComplete(): void {
    this._complete = true
  }

  /** Linearly interpolates the feature frame at `positionMs` into `out`. */
  sampleAt(positionMs: number, out: VisualizerTimelineSample): boolean {
    const count = this.frameCount
    if (count === 0 || !Number.isFinite(positionMs)) return false
    const clampedPos = Math.max(0, positionMs)
    const exact = clampedPos / this._hopMs
    const maxIndex = count - 1
    // While streaming progressively, don't freeze on an early frame if playback is far ahead.
    if (!this._complete && exact > maxIndex + 25) return false
    const i0 = Math.min(maxIndex, Math.floor(exact))
    const i1 = Math.min(maxIndex, i0 + 1)
    const alpha = Math.max(0, Math.min(1, exact - i0))
    const inv = 1 - alpha
    const o0 = VISUALIZER_ENVELOPE_HEADER_BYTES + i0 * this._stride
    const o1 = VISUALIZER_ENVELOPE_HEADER_BYTES + i1 * this._stride
    const buf = this.buffer
    const scale = 1 / 255
    let sub = 0
    let vocal = 0
    for (let i = 0; i < 32; i++) {
      const value = (buf[o0 + i]! * inv + buf[o1 + i]! * alpha) * scale
      out.bands[i] = value
      if (i < 6 && value > sub) sub = value
      if (i >= 13 && i < 25 && value > vocal) vocal = value
    }
    out.sub = sub
    out.vocal = vocal
    out.bass = (buf[o0 + 32]! * inv + buf[o1 + 32]! * alpha) * scale
    out.mid = (buf[o0 + 33]! * inv + buf[o1 + 33]! * alpha) * scale
    out.high = (buf[o0 + 34]! * inv + buf[o1 + 34]! * alpha) * scale
    out.onset = (buf[o0 + 35]! * inv + buf[o1 + 35]! * alpha) * scale
    out.leftRms = (buf[o0 + 36]! * inv + buf[o1 + 36]! * alpha) * scale
    out.rightRms = (buf[o0 + 37]! * inv + buf[o1 + 37]! * alpha) * scale
    out.width = (buf[o0 + 38]! * inv + buf[o1 + 38]! * alpha) * scale
    out.centroid = (buf[o0 + 39]! * inv + buf[o1 + 39]! * alpha) * scale
    return true
  }

  /** Blends an outgoing track's frame into `out` during a crossfade (`weight` in 0..1). */
  blendInto(positionMs: number, weight: number, out: VisualizerTimelineSample, scratch: VisualizerTimelineSample): void {
    const w = Math.max(0, Math.min(1, weight))
    if (w <= 0 || !this.sampleAt(positionMs, scratch)) return
    const keep = 1 - w
    for (let i = 0; i < 32; i++) {
      out.bands[i] = Math.max(out.bands[i]! * keep, scratch.bands[i]! * w)
    }
    out.sub = Math.max(out.sub * keep, scratch.sub * w)
    out.bass = Math.max(out.bass * keep, scratch.bass * w)
    out.mid = Math.max(out.mid * keep, scratch.mid * w)
    out.vocal = Math.max(out.vocal * keep, scratch.vocal * w)
    out.high = Math.max(out.high * keep, scratch.high * w)
    out.onset = Math.max(out.onset * keep, scratch.onset * w)
    out.leftRms = out.leftRms * keep + scratch.leftRms * w
    out.rightRms = out.rightRms * keep + scratch.rightRms * w
    out.width = out.width * keep + scratch.width * w
    out.centroid = out.centroid * keep + scratch.centroid * w
  }

  private ensureCapacity(needed: number): void {
    if (needed <= this.buffer.byteLength) return
    let next = Math.max(4096, this.buffer.byteLength || 4096)
    while (next < needed) next *= 2
    const grown = new Uint8Array(next)
    if (this.used > 0) grown.set(this.buffer.subarray(0, this.used))
    this.buffer = grown
  }
}

const SLEW_SNAP_MS = 60
const SLEW_TIME_CONSTANT_MS = 250

export type VisualizerPlayhead = {
  entryId: string | null
  fileId: string | null
  positionMs: number
  rate: number
  crossfade: { fileId: string; positionMs: number; mix: number } | null
}

/**
 * Smooth PLL playhead follower for remote visualizers.
 * Locks onto `visualizer:sync` beacons (with fallback to session snapshots), gently slewing
 * small clock drift (<60 ms) so there is never a visible jump, and snapping immediately on
 * seeks or track changes.
 */
export class VisualizerClock {
  private entryId: string | null = null
  private fileId: string | null = null
  private basePosMs = 0
  private baseLocalMs = 0
  private rate = 0
  private hasBeacon = false
  private slewMs = 0
  private slewAtLocalMs = 0
  private offsetMs = 0
  private crossfade: { fileId: string; basePosMs: number; mix: number } | null = null

  setOffsetMs(offsetMs: number): void {
    this.offsetMs = Number.isFinite(offsetMs) ? Math.max(-500, Math.min(500, offsetMs)) : 0
  }

  /** Applies a precision heard-position beacon from the active device. */
  setSync(sync: VisualizerSync | null, serverNowMs: number, localNowMs: number): void {
    if (!sync) {
      this.hasBeacon = false
      this.crossfade = null
      return
    }
    const elapsed = Math.max(0, serverNowMs - sync.at)
    const targetPos = sync.positionMs + elapsed * sync.rate
    const sameEntry = this.entryId === sync.entryId && this.hasBeacon
    if (sameEntry && sync.rate > 0 && this.rate > 0) {
      const current = this.rawPositionAt(localNowMs)
      const error = current - targetPos
      if (Math.abs(error) < SLEW_SNAP_MS) {
        this.slewMs = error
        this.slewAtLocalMs = localNowMs
      } else {
        this.slewMs = 0
      }
    } else {
      this.slewMs = 0
    }
    this.entryId = sync.entryId
    this.fileId = sync.fileId ?? this.fileId
    this.basePosMs = targetPos
    this.baseLocalMs = localNowMs
    this.rate = sync.rate
    this.hasBeacon = true
    this.crossfade = sync.crossfade
      ? { fileId: sync.crossfade.fileId, basePosMs: sync.crossfade.positionMs + elapsed * sync.rate, mix: sync.crossfade.mix }
      : null
  }

  /** Fallback anchor from session state when no precision beacon has arrived yet. */
  setFallback(
    entryId: string | null,
    fileId: string | null,
    positionMs: number,
    anchorAt: number,
    rate: number,
    serverNowMs: number,
    localNowMs: number,
  ): void {
    if (this.hasBeacon && this.entryId === entryId) {
      if (fileId && !this.fileId) this.fileId = fileId
      if (rate === 0) {
        this.basePosMs = this.rawPositionAt(localNowMs)
        this.baseLocalMs = localNowMs
        this.rate = 0
      }
      return
    }
    this.hasBeacon = false
    this.crossfade = null
    this.slewMs = 0
    this.entryId = entryId
    this.fileId = fileId
    const elapsed = rate > 0 ? Math.max(0, serverNowMs - anchorAt) : 0
    this.basePosMs = positionMs + elapsed * rate
    this.baseLocalMs = localNowMs
    this.rate = rate
  }

  reset(): void {
    this.entryId = null
    this.fileId = null
    this.basePosMs = 0
    this.baseLocalMs = 0
    this.rate = 0
    this.hasBeacon = false
    this.slewMs = 0
    this.crossfade = null
  }

  positionAt(localNowMs: number): VisualizerPlayhead {
    const pos = Math.max(0, this.rawPositionAt(localNowMs) + this.offsetMs)
    const dt = Math.max(0, localNowMs - this.baseLocalMs)
    const crossfade = this.crossfade
      ? { fileId: this.crossfade.fileId, positionMs: Math.max(0, this.crossfade.basePosMs + dt * this.rate + this.offsetMs), mix: this.crossfade.mix }
      : null
    return { entryId: this.entryId, fileId: this.fileId, positionMs: pos, rate: this.rate, crossfade }
  }

  private rawPositionAt(localNowMs: number): number {
    const dt = Math.max(0, localNowMs - this.baseLocalMs)
    let pos = this.basePosMs + dt * this.rate
    if (this.slewMs !== 0) {
      const slewDt = Math.max(0, localNowMs - this.slewAtLocalMs)
      const remaining = this.slewMs * Math.exp(-slewDt / SLEW_TIME_CONSTANT_MS)
      if (Math.abs(remaining) < 0.25) this.slewMs = 0
      else pos += remaining
    }
    return pos
  }
}

function followAsymmetric(current: number, target: number, dt: number, attackSec: number, releaseSec: number): number {
  const tau = target > current ? attackSec : releaseSec
  const k = 1 - Math.exp(-dt / Math.max(1e-4, tau))
  return current + (target - current) * k
}

export type VisualizerMotionInput = {
  sub: number
  bass: number
  mid: number
  vocal: number
  high: number
  onset: number
  centroid: number
  width?: number
}

/**
 * Shared asymmetric attack/release envelope smoother and beat-phase integrator.
 * Keeps motion punchy on kicks (~10 ms attack) and silky on decay (~140–190 ms release)
 * across 60 and 120 Hz displays for both local and remote visualizers.
 */
export class VisualizerMotion {
  sub = 0
  bass = 0
  mid = 0
  vocal = 0
  high = 0
  onset = 0
  centroid = 0.5
  width = 0
  energy = 0
  beatPulse = 0
  flowPhase = 0

  step(input: VisualizerMotionInput, dtSeconds: number, positionMs: number, bpm?: number | null, beatOffsetMs?: number | null): void {
    const dt = Math.max(0, Math.min(0.1, dtSeconds))
    this.sub = followAsymmetric(this.sub, input.sub, dt, 0.012, 0.16)
    this.bass = followAsymmetric(this.bass, input.bass, dt, 0.014, 0.17)
    this.mid = followAsymmetric(this.mid, input.mid, dt, 0.018, 0.14)
    this.vocal = followAsymmetric(this.vocal, input.vocal, dt, 0.018, 0.15)
    this.high = followAsymmetric(this.high, input.high, dt, 0.01, 0.095)
    // Instant transient capture with crisp exponential bloom so hits pulse instead of twitching.
    this.onset = followAsymmetric(this.onset, input.onset, dt, 0.006, 0.19)
    this.centroid = followAsymmetric(this.centroid, input.centroid, dt, 0.06, 0.06)
    this.width = followAsymmetric(this.width, input.width ?? 0, dt, 0.08, 0.08)
    const instantEnergy = 0.35 * this.sub + 0.3 * this.bass + 0.2 * this.mid + 0.15 * this.high
    this.energy = followAsymmetric(this.energy, instantEnergy, dt, 0.12, 0.36)

    if (bpm && bpm > 40 && bpm < 240) {
      const periodMs = 60_000 / bpm
      const shifted = positionMs - (beatOffsetMs ?? 0)
      const phase = ((shifted % periodMs) + periodMs) % periodMs / periodMs
      const gridPulse = Math.exp(-phase / 0.22)
      const weight = 0.25 + 0.75 * Math.min(1, this.sub * 0.7 + this.bass * 0.5)
      this.beatPulse = followAsymmetric(this.beatPulse, gridPulse * weight, dt, 0.015, 0.12)
    } else {
      this.beatPulse = followAsymmetric(this.beatPulse, Math.min(1, this.sub * 0.65 + this.onset * 0.5), dt, 0.015, 0.16)
    }

    // Audio-driven flow speed: glides softly in quiet verses and surges during energetic choruses.
    this.flowPhase += dt * (0.16 + 0.34 * this.energy + 0.24 * this.bass + 0.22 * this.onset)
  }

  reset(): void {
    this.sub = 0
    this.bass = 0
    this.mid = 0
    this.vocal = 0
    this.high = 0
    this.onset = 0
    this.centroid = 0.5
    this.width = 0
    this.energy = 0
    this.beatPulse = 0
  }
}
