import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, readdir, rename, stat, unlink, utimes, writeFile } from 'node:fs/promises'
import { setPriority } from 'node:os'
import path from 'node:path'
import { PassThrough, type Readable } from 'node:stream'
import { encodeEnvelopeHeader } from '@squirmy/client-core'
import { RealFft } from '@squirmy/client-core/fft'
import {
  VISUALIZER_ENVELOPE_HEADER_BYTES,
  VISUALIZER_ENVELOPE_HOP_MS,
  VISUALIZER_ENVELOPE_STRIDE,
} from '@squirmy/contracts'
import { getConfig } from '../../config.js'
import { notFound } from '../../lib/errors.js'
import { audioInput } from '../../lib/ffmpeg.js'
import { libraryPath } from '../streaming/files.js'
import type { MediaFile } from '../streaming/profiles.js'

const SAMPLE_RATE = 32_000
const FFT_SIZE = 1024
const HOP_FRAMES = (SAMPLE_RATE * VISUALIZER_ENVELOPE_HOP_MS) / 1000 // 640 exact frames per 20 ms
const MAX_SECONDS = 30 * 60 // cap at 30 min, matching sonic analysis
const DECODER_NICENESS = 15
const MAX_CACHE_BYTES = 256 * 1024 * 1024 // 256 MiB LRU cache
const PRUNE_MIN_INTERVAL_MS = 60_000
const EDGES = Array.from({ length: 33 }, (_, i) => (20 * 800 ** (i / 32) * FFT_SIZE) / SAMPLE_RATE)
const HANN = Float64Array.from({ length: FFT_SIZE }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / FFT_SIZE))

type InFlight = {
  chunks: Buffer[]
  listeners: Set<PassThrough>
  ready: Promise<void>
  done: boolean
  error: Error | null
}

const inFlight = new Map<string, InFlight>()
let lastPruneAt = 0

function cacheDir(): string {
  return path.join(getConfig().SQUIRMY_DATA_DIR, 'visualizers')
}

function cacheKeyOf(file: Pick<MediaFile, 'id' | 'audioHash' | 'size' | 'mtime'>): string {
  const mtimeMs = file.mtime instanceof Date ? file.mtime.getTime() : Number(file.mtime)
  const raw = file.audioHash
    ? `v1:${file.audioHash}`
    : `v1:${file.id}:${file.size}:${mtimeMs}`
  return createHash('sha256').update(raw).digest('hex').slice(0, 32)
}

function clampByte(value: number): number {
  return Math.round(Math.max(0, Math.min(1, value)) * 255)
}

function percentile(values: Float32Array, count: number, p: number): number {
  if (count <= 0) return -24
  const sorted = Float32Array.from(values.subarray(0, count)).sort()
  const idx = Math.min(count - 1, Math.max(0, Math.floor(count * p)))
  return sorted[idx]!
}

/**
 * Computes 50 Hz zero-phase-centered FFT & stereo frames from stereo 32 kHz s16le PCM.
 * Emits progressive streaming frames immediately (with an adaptive ceiling) and produces
 * a whole-track mastered binary buffer on finish.
 */
class EnvelopeEncoder {
  private readonly fft = new RealFft(FFT_SIZE)
  private readonly leftRing = new Float64Array(FFT_SIZE)
  private readonly rightRing = new Float64Array(FFT_SIZE)
  private readonly leftWin = new Float64Array(FFT_SIZE)
  private readonly rightWin = new Float64Array(FFT_SIZE)
  private readonly leftPow = new Float64Array(FFT_SIZE / 2 + 1)
  private readonly rightPow = new Float64Array(FFT_SIZE / 2 + 1)
  private readonly prevLive = new Float32Array(32)
  private readonly rawBands: Float32Array[] = []
  private readonly rawMeta: Float32Array[] = [] // [leftRms, rightRms, width, centroid, framePeakDb]
  private ringWrite = 0
  private ringFilled = 0
  private hopPending = 0
  private liveCeiling = -24
  private pendingCarry: Buffer = Buffer.alloc(0)
  readonly durationMs: number

  constructor(durationMs: number) {
    this.durationMs = durationMs
    // Pre-fill half a window of zeros so hop 0 is centered at t = 0 ms (0 ms group delay).
    const half = FFT_SIZE >> 1
    this.ringWrite = half
    this.ringFilled = half
    this.hopPending = HOP_FRAMES - half
  }

  /** Consumes an arbitrary s16le stereo chunk and returns newly completed 40-byte live frames. */
  push(chunk: Buffer): Buffer | null {
    const bytes = this.pendingCarry.length ? Buffer.concat([this.pendingCarry, chunk]) : chunk
    const usable = bytes.length - (bytes.length % 4)
    this.pendingCarry = bytes.subarray(usable)
    if (usable === 0) return null

    const outFrames: Uint8Array[] = []
    const mask = FFT_SIZE - 1
    for (let pos = 0; pos < usable; pos += 4) {
      const l = bytes.readInt16LE(pos) / 32768
      const r = bytes.readInt16LE(pos + 2) / 32768
      this.leftRing[this.ringWrite] = l
      this.rightRing[this.ringWrite] = r
      this.ringWrite = (this.ringWrite + 1) & mask
      if (this.ringFilled < FFT_SIZE) this.ringFilled++
      this.hopPending++
      if (this.ringFilled === FFT_SIZE && this.hopPending >= HOP_FRAMES) {
        this.hopPending -= HOP_FRAMES
        outFrames.push(this.measureFrame())
      }
    }
    if (outFrames.length === 0) return null
    const merged = Buffer.allocUnsafe(outFrames.length * VISUALIZER_ENVELOPE_STRIDE)
    for (let i = 0; i < outFrames.length; i++) {
      merged.set(outFrames[i]!, i * VISUALIZER_ENVELOPE_STRIDE)
    }
    return merged
  }

  /** Flushes trailing half-window zeros so the final samples are centered cleanly, then masters the track. */
  finish(): Buffer {
    const mask = FFT_SIZE - 1
    const half = FFT_SIZE >> 1
    for (let i = 0; i < half; i++) {
      this.leftRing[this.ringWrite] = 0
      this.rightRing[this.ringWrite] = 0
      this.ringWrite = (this.ringWrite + 1) & mask
      if (this.ringFilled < FFT_SIZE) this.ringFilled++
      this.hopPending++
      if (this.ringFilled === FFT_SIZE && this.hopPending >= HOP_FRAMES) {
        this.hopPending -= HOP_FRAMES
        this.measureFrame()
      }
    }

    const frameCount = this.rawBands.length
    const out = Buffer.allocUnsafe(VISUALIZER_ENVELOPE_HEADER_BYTES + frameCount * VISUALIZER_ENVELOPE_STRIDE)
    const duration = this.durationMs > 0 ? this.durationMs : frameCount * VISUALIZER_ENVELOPE_HOP_MS
    out.set(encodeEnvelopeHeader(duration, frameCount), 0)
    if (frameCount === 0) return out

    // Whole-track mastering pass: anchor ceiling to track's 97th percentile loudness
    // while letting quiet passages breathe with a gentle local ceiling.
    const peaks = new Float32Array(frameCount)
    for (let f = 0; f < frameCount; f++) peaks[f] = this.rawMeta[f]![4]!
    const trackPeakDb = Math.max(-46, percentile(peaks, frameCount, 0.97))
    const floorCeiling = Math.max(-50, trackPeakDb - 14)

    // Precompute normalized band frames and raw spectral flux so onsets normalize cleanly per track.
    const normalized = new Array<Float32Array>(frameCount)
    const rawFlux = new Float32Array(frameCount)
    let ceiling = Math.max(floorCeiling, trackPeakDb - 4)
    for (let f = 0; f < frameCount; f++) {
      const db = this.rawBands[f]!
      const framePeak = peaks[f]!
      ceiling = Math.max(floorCeiling, ceiling - 2.2 * (VISUALIZER_ENVELOPE_HOP_MS / 1000))
      if (framePeak > ceiling) ceiling = Math.min(trackPeakDb + 3, framePeak)
      const norm = new Float32Array(32)
      let flux = 0
      const prev = f > 0 ? normalized[f - 1]! : null
      for (let b = 0; b < 32; b++) {
        const value = Math.max(0, Math.min(1, 1 + (db[b]! - ceiling) / 46))
        norm[b] = value
        if (prev) {
          // Weight bass & snare bands slightly more in onset flux so beats stand out clearly.
          const weight = b < 14 ? 1.25 : 0.85
          flux += Math.max(0, value - prev[b]!) * weight
        }
      }
      normalized[f] = norm
      rawFlux[f] = flux
    }

    const fluxScale = Math.max(1.2, percentile(rawFlux, frameCount, 0.985))
    for (let f = 0; f < frameCount; f++) {
      const norm = normalized[f]!
      const meta = this.rawMeta[f]!
      const base = VISUALIZER_ENVELOPE_HEADER_BYTES + f * VISUALIZER_ENVELOPE_STRIDE
      let bass = 0
      let mid = 0
      let high = 0
      for (let b = 0; b < 32; b++) {
        const v = norm[b]!
        out[base + b] = clampByte(v)
        if (b < 12 && v > bass) bass = v
        else if (b >= 12 && b < 23 && v > mid) mid = v
        else if (b >= 23 && v > high) high = v
      }
      const onset = Math.min(1, rawFlux[f]! / fluxScale)
      out[base + 32] = clampByte(bass)
      out[base + 33] = clampByte(mid)
      out[base + 34] = clampByte(high)
      out[base + 35] = clampByte(onset)
      out[base + 36] = clampByte(meta[0]!)
      out[base + 37] = clampByte(meta[1]!)
      out[base + 38] = clampByte(meta[2]!)
      out[base + 39] = clampByte(meta[3]!)
    }
    return out
  }

  private measureFrame(): Uint8Array {
    const mask = FFT_SIZE - 1
    let ll = 0
    let rr = 0
    let side = 0
    for (let i = 0; i < FFT_SIZE; i++) {
      const idx = (this.ringWrite + i) & mask
      const l = this.leftRing[idx]!
      const r = this.rightRing[idx]!
      const w = HANN[i]!
      this.leftWin[i] = l * w
      this.rightWin[i] = r * w
      ll += l * l
      rr += r * r
      side += (l - r) * (l - r)
    }

    this.fft.power(this.leftWin, this.leftPow)
    this.fft.power(this.rightWin, this.rightPow)

    const dbBands = new Float32Array(32)
    let totalMag = 0
    let centroid = 0
    let framePeakDb = -80
    for (let b = 0; b < 32; b++) {
      const from = Math.max(1, Math.floor(EDGES[b]!))
      const until = Math.min(this.leftPow.length, Math.ceil(EDGES[b + 1]!))
      let power = 0
      for (let bin = from; bin < until; bin++) {
        power += this.leftPow[bin]! + this.rightPow[bin]!
      }
      const mag = Math.sqrt(power * 8) / FFT_SIZE
      totalMag += mag
      centroid += (mag * b) / 31
      const db = 20 * Math.log10(mag + 1e-8)
      dbBands[b] = db
      if (db > framePeakDb) framePeakDb = db
    }
    const normCentroid = centroid / Math.max(totalMag, 1e-8)
    const leftRms = Math.min(1, Math.sqrt(ll / FFT_SIZE))
    const rightRms = Math.min(1, Math.sqrt(rr / FFT_SIZE))
    const width = Math.min(1, Math.sqrt(side / Math.max(1e-10, 2 * (ll + rr))))

    this.rawBands.push(dbBands)
    this.rawMeta.push(Float32Array.from([leftRms, rightRms, width, normCentroid, framePeakDb]))

    // Live streaming frame using fast-adapting ceiling so cold starts animate immediately.
    this.liveCeiling = Math.max(-48, this.liveCeiling - 2.5 * (VISUALIZER_ENVELOPE_HOP_MS / 1000))
    if (framePeakDb > this.liveCeiling) this.liveCeiling = framePeakDb
    const live = new Uint8Array(VISUALIZER_ENVELOPE_STRIDE)
    let bass = 0
    let mid = 0
    let high = 0
    let flux = 0
    for (let b = 0; b < 32; b++) {
      const v = Math.max(0, Math.min(1, 1 + (dbBands[b]! - this.liveCeiling) / 46))
      live[b] = clampByte(v)
      if (b < 12 && v > bass) bass = v
      else if (b >= 12 && b < 23 && v > mid) mid = v
      else if (b >= 23 && v > high) high = v
      flux += Math.max(0, v - this.prevLive[b]!)
      this.prevLive[b] = v
    }
    live[32] = clampByte(bass)
    live[33] = clampByte(mid)
    live[34] = clampByte(high)
    live[35] = clampByte(Math.min(1, flux / 2.5))
    live[36] = clampByte(leftRms)
    live[37] = clampByte(rightRms)
    live[38] = clampByte(width)
    live[39] = clampByte(normCentroid)
    return live
  }
}

async function pruneCacheIfNeeded(): Promise<void> {
  const now = Date.now()
  if (now - lastPruneAt < PRUNE_MIN_INTERVAL_MS) return
  lastPruneAt = now
  const dir = cacheDir()
  const names = await readdir(dir).catch(() => [])
  const entries = (await Promise.all(
    names
      .filter((name) => name.endsWith('.vis'))
      .map(async (name) => {
        const full = path.join(dir, name)
        const info = await stat(full).catch(() => null)
        return info ? { full, bytes: info.size, mtimeMs: info.mtimeMs } : null
      }),
  )).filter((entry): entry is NonNullable<typeof entry> => entry !== null)

  let total = entries.reduce((sum, entry) => sum + entry.bytes, 0)
  if (total <= MAX_CACHE_BYTES) return
  entries.sort((a, b) => a.mtimeMs - b.mtimeMs)
  for (const entry of entries) {
    if (total <= MAX_CACHE_BYTES * 0.85) break
    await unlink(entry.full).catch(() => {})
    total -= entry.bytes
  }
}

function attachStream(job: InFlight): PassThrough {
  const stream = new PassThrough()
  for (const chunk of job.chunks) stream.write(chunk)
  if (job.done) {
    if (job.error) stream.destroy(job.error)
    else stream.end()
    return stream
  }
  job.listeners.add(stream)
  stream.once('close', () => { job.listeners.delete(stream) })
  return stream
}

function startGeneration(cacheKey: string, filePath: string, durationMs: number): InFlight {
  const header = Buffer.from(encodeEnvelopeHeader(durationMs, 0))
  let resolveReady!: () => void
  let rejectReady!: (error: Error) => void
  let settledReady = false
  const ready = new Promise<void>((resolve, reject) => {
    resolveReady = () => { if (!settledReady) { settledReady = true; resolve() } }
    rejectReady = (err) => { if (!settledReady) { settledReady = true; reject(err) } }
  })
  // Prevent unhandled rejection if a shared job fails after all callers already detached.
  ready.catch(() => {})
  const job: InFlight = { chunks: [header], listeners: new Set(), ready, done: false, error: null }
  inFlight.set(cacheKey, job)

  const encoder = new EnvelopeEncoder(durationMs)
  const child = spawn(getConfig().FFMPEG_PATH, [
    '-v', 'error', '-nostdin', ...audioInput(filePath),
    '-map', '0:a:0', '-vn', '-ac', '2', '-ar', String(SAMPLE_RATE), '-t', String(MAX_SECONDS),
    '-f', 's16le', '-',
  ], { stdio: ['ignore', 'pipe', 'pipe'] })
  try {
    if (child.pid) setPriority(child.pid, DECODER_NICENESS)
  } catch {
    // Container may disallow priority changes.
  }

  let stderr = ''
  const fail = (error: Error) => {
    if (job.done) return
    job.done = true
    job.error = error
    inFlight.delete(cacheKey)
    rejectReady(error)
    for (const listener of job.listeners) listener.destroy(error)
    job.listeners.clear()
  }

  child.stdout.on('data', (chunk: Buffer) => {
    if (job.done) return
    try {
      const frames = encoder.push(chunk)
      if (!frames) return
      job.chunks.push(frames)
      resolveReady()
      for (const listener of job.listeners) {
        if (!listener.destroyed) listener.write(frames)
      }
    } catch (error) {
      child.kill('SIGKILL')
      fail(error as Error)
    }
  })

  child.stderr.on('data', (chunk: Buffer) => {
    if (stderr.length < 2000) stderr += chunk.toString()
  })

  child.on('error', (error) => fail(error))
  child.on('close', (code) => {
    if (job.done) return
    if (code !== 0) {
      fail(notFound(stderr.trim().split('\n').at(-1) || `ffmpeg exited with ${code}`, 'not_available'))
      return
    }
    let mastered: Buffer
    try {
      mastered = encoder.finish()
    } catch (error) {
      fail(error as Error)
      return
    }
    job.done = true
    inFlight.delete(cacheKey)
    resolveReady()
    for (const listener of job.listeners) {
      if (!listener.destroyed) listener.end()
    }
    job.listeners.clear()

    // Persist the whole-track mastered envelope atomically for all subsequent requests.
    const dir = cacheDir()
    const target = path.join(dir, `${cacheKey}.vis`)
    const tmp = path.join(dir, `${cacheKey}.${process.pid}.${Date.now()}.tmp`)
    void mkdir(dir, { recursive: true })
      .then(() => writeFile(tmp, mastered))
      .then(() => rename(tmp, target))
      .then(() => pruneCacheIfNeeded())
      .catch(() => unlink(tmp).catch(() => {}))
  })

  return job
}

export type VisualizerEnvelopeResult =
  | { kind: 'cached'; body: Readable; bytes: number; etag: string }
  | { kind: 'stream'; body: Readable }

/**
 * Returns a cached whole-track mastered `.vis` envelope if present on disk, or starts a
 * single shared progressive ffmpeg generation and streams frames immediately.
 */
export async function openVisualizerEnvelope(
  file: Pick<MediaFile, 'id' | 'rootId' | 'relPath' | 'audioHash' | 'size' | 'mtime' | 'durationMs'>,
): Promise<VisualizerEnvelopeResult> {
  const key = cacheKeyOf(file)
  const cachedPath = path.join(cacheDir(), `${key}.vis`)
  const cached = await stat(cachedPath).catch(() => null)
  if (cached && cached.size >= VISUALIZER_ENVELOPE_HEADER_BYTES) {
    // Touch mtime lazily for LRU retention without failing on read-only errors.
    if (Date.now() - cached.mtimeMs > 5 * 60_000) {
      const now = new Date()
      void utimes(cachedPath, now, now).catch(() => {})
    }
    return { kind: 'cached', body: createReadStream(cachedPath), bytes: cached.size, etag: `"vis-${key}"` }
  }

  const running = inFlight.get(key)
  if (running) {
    await running.ready
    return { kind: 'stream', body: attachStream(running) }
  }

  const diskPath = await libraryPath(file)
  const job = startGeneration(key, diskPath, file.durationMs ?? 0)
  await job.ready
  return { kind: 'stream', body: attachStream(job) }
}
