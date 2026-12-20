import { publishVisualizer, type SquirmySocket, type VisualizerSample } from '@squirmy/client-core/socket'
import type { BrowserEngine } from './engine/types'

const edges = Float32Array.from({ length: 65 }, (_, i) => 20 * 800 ** (i / 64))
const clamp = (x: number) => Math.max(0, Math.min(1, x))

/** The same 48 dB window, hop-independent ceiling decay and mid/side ratio as VisualizerAnalyzer. */
export class AudioFrame {
  readonly bands = new Float32Array(64)
  readonly left = new Float32Array(256)
  readonly right = new Float32Array(256)
  private readonly levels = new Float32Array(64)
  private ceiling = -50
  leftRms = 0
  rightRms = 0
  width = 0
  onset = 0
  centroid = 0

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
    this.leftRms = sample?.leftRms ?? 0
    this.rightRms = sample?.rightRms ?? 0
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
    let left = 0, right = 0, mid = 0, side = 0
    for (let i = 0; i < 256; i++) {
      const l = this.left[i], r = this.right[i]
      left += l * l
      right += r * r
      mid += (l + r) ** 2
      side += (l - r) ** 2
    }
    this.width = Math.sqrt(side / Math.max(1e-10, mid + side))
    this.leftRms = clamp(Math.sqrt(left / 256))
    this.rightRms = clamp(Math.sqrt(right / 256))
  }
}

/** AnalyserNode passes through its input. Only the FFT reader mixes down to mono.
 * An explicit stereo bus duplicates mono into both channels before the split. */
export class VisualizerTap {
  readonly frame = new AudioFrame()
  private readonly stereo: GainNode
  private readonly left: AnalyserNode
  private readonly right: AnalyserNode
  private readonly bins: Float32Array<ArrayBuffer>
  readonly node: AnalyserNode

  constructor(node: AnalyserNode) {
    this.node = node
    this.bins = new Float32Array(node.frequencyBinCount)
    const context = node.context
    this.stereo = context.createGain()
    this.stereo.channelCount = 2
    this.stereo.channelCountMode = 'explicit'
    const split = context.createChannelSplitter(2)
    this.left = context.createAnalyser()
    this.right = context.createAnalyser()
    this.left.fftSize = this.right.fftSize = 256
    split.connect(this.left, 0)
    split.connect(this.right, 1)
    this.stereo.connect(split)
    node.connect(this.stereo)
  }

  read(dt: number) {
    this.node.getFloatFrequencyData(this.bins)
    this.left.getFloatTimeDomainData(this.frame.left)
    this.right.getFloatTimeDomainData(this.frame.right)
    this.frame.analyze(this.bins, this.node.context.sampleRate, dt)
    return this.frame
  }

  dispose() {
    // The output can already have been disconnected on a sink or account change.
    try { this.node.disconnect(this.stereo) } catch { /* disposed */ }
    this.stereo.disconnect()
  }
}

export function publishAudio(socket: SquirmySocket, engine: BrowserEngine) {
  return publishVisualizer(socket, (send, entryId) => {
    let tap: VisualizerTap | null = null
    const id = setInterval(() => {
      const status = engine.getStatus()
      const node = status.entryId === entryId && status.state === 'playing' ? engine.analyser?.() : null
      if (node !== tap?.node) {
        tap?.dispose()
        tap = node ? new VisualizerTap(node) : null
      }
      if (tap) send(tap.read(.04))
    }, 40)
    return () => {
      clearInterval(id)
      tap?.dispose()
    }
  })
}
