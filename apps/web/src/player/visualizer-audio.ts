import type { VisualizerSync } from '@squirmy/contracts'
import { publishVisualizer, type SquirmySocket, type VisualizerSample } from '@squirmy/client-core/socket'
import type { BrowserEngine } from './engine/types'

const edges = Float32Array.from({ length: 65 }, (_, i) => 20 * 800 ** (i / 64))
const clamp = (x: number) => Math.max(0, Math.min(1, x))

/** The same 48 dB window and hop-independent ceiling decay as VisualizerAnalyzer. */
export class AudioFrame {
  readonly bands = new Float32Array(64)
  private readonly levels = new Float32Array(64)
  private ceiling = -50
  onset = 0
  centroid = 0
  width = 0

  private loudest(start: number, end: number) {
    let peak = 0
    for (let i = start; i < end; i++) peak = Math.max(peak, this.bands[i])
    return peak
  }

  get sub() { return this.loudest(0, 11) }
  get bass() { return this.loudest(11, 24) }
  get mid() { return this.loudest(24, 45) }
  get vocal() { return this.loudest(26, 49) }
  get high() { return this.loudest(45, 64) }

  remote(sample: VisualizerSample | null) {
    for (let i = 0; i < 64; i++) this.bands[i] = sample?.bands[i >> 1] ?? 0
    this.onset = sample?.onset ?? 0
    this.centroid = sample?.centroid ?? 0
    this.width = sample?.width ?? 0
  }

  analyze(bins: Float32Array, sampleRate: number, seconds: number) {
    const hz = sampleRate / (bins.length * 2)
    let weight = 0, centroid = 0
    this.ceiling = Math.max(-50, this.ceiling - 3 * seconds)
    for (let i = 0; i < 64; i++) {
      const end = Math.min(bins.length, Math.ceil(edges[i + 1] / hz))
      let power = 0
      for (let j = Math.max(1, Math.floor(edges[i] / hz)); j < end; j++) {
        if (Number.isFinite(bins[j])) power += 10 ** (bins[j] / 10)
      }
      weight += Math.sqrt(power)
      centroid += Math.sqrt(power) * i / 63
      this.levels[i] = 10 * Math.log10(power + 1e-12)
      this.ceiling = Math.max(this.levels[i], this.ceiling)
    }
    this.centroid = centroid / Math.max(1e-8, weight)
    let flux = 0
    for (let i = 0; i < 64; i++) {
      const level = clamp(1 + (this.levels[i] - this.ceiling) / 48)
      flux += Math.max(0, level - this.bands[i])
      this.bands[i] = level
    }
    this.onset = clamp(flux / 5)
    this.width = 0
  }
}

/** Read the engine's existing FFT without adding nodes to the playback graph. */
export class VisualizerTap {
  readonly frame = new AudioFrame()
  private readonly bins: Float32Array<ArrayBuffer>
  readonly node: AnalyserNode

  constructor(node: AnalyserNode) {
    this.node = node
    this.bins = new Float32Array(node.frequencyBinCount)
  }

  read(dt: number) {
    this.node.getFloatFrequencyData(this.bins)
    this.frame.analyze(this.bins, this.node.context.sampleRate, dt)
    return this.frame
  }
}

export type PublishAudioContext = {
  serverNow: () => number
  getRate: () => number
  getFileId: () => string | undefined
  resyncClock?: () => void
}

const SYNC_BEACON_MS = 1500
const CLOCK_RESYNC_MS = 60_000

export function publishAudio(socket: SquirmySocket, engine: BrowserEngine, context?: PublishAudioContext) {
  return publishVisualizer(socket, {
    sync: context
      ? (send, entryId) => {
          const emit = () => {
            const status = engine.getStatus()
            if (status.entryId !== entryId || status.state !== 'playing') return
            const latencyMs = engine.outputLatencyMs?.() ?? 0
            const sync: VisualizerSync = {
              entryId,
              fileId: context.getFileId(),
              positionMs: Math.max(0, status.positionMs - latencyMs),
              at: context.serverNow(),
              rate: context.getRate(),
            }
            send(sync)
          }
          emit()
          const unsub = engine.subscribe(() => emit())
          const beacon = setInterval(emit, SYNC_BEACON_MS)
          const resync = context.resyncClock ? setInterval(() => context.resyncClock?.(), CLOCK_RESYNC_MS) : null
          return () => {
            unsub()
            clearInterval(beacon)
            if (resync) clearInterval(resync)
          }
        }
      : undefined,
    frames: engine.analyser
      ? (send, entryId) => {
          let tap: VisualizerTap | null = null
          const id = setInterval(() => {
            const status = engine.getStatus()
            const node = status.entryId === entryId && status.state === 'playing' ? engine.analyser?.() : null
            if (node !== tap?.node) tap = node ? new VisualizerTap(node) : null
            if (tap) send(tap.read(.04))
          }, 40)
          return () => clearInterval(id)
        }
      : undefined,
  })
}
