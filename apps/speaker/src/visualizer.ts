import { RealFft } from '@squirmy/client-core/fft'
import type { VisualizerSample } from '@squirmy/client-core/socket'
import { bytesPerFrame, msToFrames, type PcmFormat } from './pcm.js'

type Output = { outStart: number; frames: number; output: Buffer }

/** Read the same samples already queued to the sound card. Center the Hann
 * window 100 ms ahead of the speaker clock to offset the receiver's buffer.
 * A seek discards the queue, so no private timeline can drift or play on. */
export class SpeakerSpectrum {
  private readonly fft: RealFft
  private readonly window: Float64Array
  private readonly left: Float64Array
  private readonly right: Float64Array
  private readonly leftPower: Float64Array
  private readonly rightPower: Float64Array
  private readonly edges: number[]
  private readonly previous = new Float32Array(32)
  private ceiling = -50

  constructor(readonly rate: number) {
    const size = 2 ** Math.max(2, Math.round(Math.log2(rate * 0.045)))
    this.fft = new RealFft(size)
    this.window = Float64Array.from({ length: size }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / size))
    this.left = new Float64Array(size)
    this.right = new Float64Array(size)
    this.leftPower = new Float64Array(size / 2 + 1)
    this.rightPower = new Float64Array(size / 2 + 1)
    this.edges = Array.from({ length: 33 }, (_, i) => 20 * 800 ** (i / 32) * size / rate)
  }

  sample(segments: Output[], format: PcmFormat, played: number): VisualizerSample | null {
    const end = segments.at(-1)
    if (!end || played >= end.outStart + end.frames) return null
    const size = this.fft.size
    const start = Math.max(played, Math.min(played + msToFrames(100, this.rate) - size / 2, end.outStart + end.frames - size))
    const bytes = bytesPerFrame(format)
    const wide = format.encoding === 's32le'
    this.left.fill(0)
    this.right.fill(0)
    let ll = 0, rr = 0, side = 0
    for (const { outStart, frames, output } of segments) {
      if (outStart >= start + size) break
      const until = Math.min(frames, start + size - outStart)
      for (let i = Math.max(0, start - outStart); i < until; i++) {
        const pos = i * bytes
        const l = wide ? output.readInt32LE(pos) / 2147483648 : output.readInt16LE(pos) / 32768
        const r = format.channels === 1 ? l : wide ? output.readInt32LE(pos + 4) / 2147483648 : output.readInt16LE(pos + 2) / 32768
        const offset = outStart + i - start
        this.left[offset] = l * this.window[offset]!
        this.right[offset] = r * this.window[offset]!
        ll += l * l
        rr += r * r
        side += (l - r) ** 2
      }
    }
    // Sum stereo power so wide, out-of-phase signals survive the analysis.
    this.fft.power(this.left, this.leftPower)
    this.fft.power(this.right, this.rightPower)
    const bands = new Float32Array(32)
    let total = 0, centroid = 0, onset = 0
    this.ceiling = Math.max(-50, this.ceiling - 3 * 0.04)
    for (let i = 0; i < bands.length; i++) {
      const until = Math.min(this.edges[i + 1]!, this.leftPower.length)
      let power = 0
      for (let bin = Math.max(1, Math.floor(this.edges[i]!)); bin < until; bin++) {
        power += this.leftPower[bin]! + this.rightPower[bin]!
      }
      const magnitude = Math.sqrt(power * 8) / size
      total += magnitude
      centroid += magnitude * i / 31
      bands[i] = 20 * Math.log10(magnitude + 1e-8)
      this.ceiling = Math.max(this.ceiling, bands[i]!)
    }
    for (let i = 0; i < bands.length; i++) {
      bands[i] = Math.max(0, 1 + (bands[i]! - this.ceiling) / 48)
      onset += Math.max(0, bands[i]! - this.previous[i]!)
    }
    this.previous.set(bands)
    return {
      bands, bass: Math.max(...bands.subarray(0, 12)), mid: Math.max(...bands.subarray(12, 23)), high: Math.max(...bands.subarray(23)),
      onset: Math.min(1, onset / 2.5), centroid: centroid / Math.max(total, 1e-8),
      width: Math.sqrt(side / Math.max(1e-10, 2 * (ll + rr))), leftRms: Math.sqrt(ll / size), rightRms: Math.sqrt(rr / size),
    }
  }
}
