import { describe, expect, it } from 'vitest'
import { SpeakerSpectrum } from './visualizer.js'

describe('speaker FFT', () => {
  for (const encoding of ['s16le', 's32le'] as const) {
    it(`measures the stereo signal 100 ms ahead of playback across ${encoding} chunk boundaries`, () => {
      const rate = 48000
      const format = { sampleRate: rate, channels: 2, encoding }
      const size = encoding === 's32le' ? 8 : 4
      const output = Buffer.alloc(12000 * size)
      // A quiet, opposing 1 kHz signal around the receiver's display time.
      for (let frame = 3600; frame < 6000; frame++) {
        const amplitude = Math.round(256 * Math.sin(2 * Math.PI * frame / 48))
        if (size === 4) {
          output.writeInt16LE(amplitude, frame * size)
          output.writeInt16LE(-amplitude, frame * size + 2)
        } else {
          output.writeInt32LE(amplitude << 16, frame * size)
          output.writeInt32LE(-amplitude << 16, frame * size + 4)
        }
      }
      const segments = [
        { outStart: 0, frames: 4800, output: output.subarray(0, 4800 * size) },
        { outStart: 4800, frames: 7200, output: output.subarray(4800 * size) },
      ]
      const meter = new SpeakerSpectrum(rate)
      const signal = meter.sample(segments, format, 0)!
      expect(signal.width).toBeCloseTo(1)
      expect(signal.leftRms).toBeCloseTo(0.00552, 4)
      expect(signal.rightRms).toBeCloseTo(signal.leftRms!)
      expect(signal.mid).toBeGreaterThan(0.9)
      expect(signal.bass).toBeLessThan(0.1)
      expect(signal.high).toBeLessThan(0.1)
      expect(signal.onset).toBeGreaterThan(0)
      expect(meter.sample(segments, format, 0)!.onset).toBe(0)
      expect(meter.sample(segments, format, 5000)!.mid).toBe(0)
      expect(meter.sample(segments, format, 12000)).toBeNull()
    })
  }
})
