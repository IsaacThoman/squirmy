import { describe, expect, it, vi } from 'vitest'
import { AudioFrame, VisualizerTap } from './visualizer-audio'

describe('visualizer audio', () => {
  it('uses a 48 dB range, with positive flux on the attack and a slowly falling ceiling', () => {
    const audio = new AudioFrame()
    const bins = new Float32Array(1024).fill(-Infinity)
    audio.analyze(bins, 48000, .02)
    expect(audio.onset).toBe(0)
    expect(audio.centroid).toBe(0)
    bins[4] = -14
    audio.analyze(bins, 48000, .02)
    expect(audio.bass).toBeCloseTo(1)
    expect(audio.high).toBe(0)
    expect(audio.onset).toBeGreaterThan(0)
    const low = audio.centroid
    bins[4] = -38
    audio.analyze(bins, 48000, 1)
    expect(audio.onset).toBe(0)
    expect(audio.bass).toBeCloseTo(1 - 21 / 48)
    bins[430] = -14
    audio.analyze(bins, 48000, .02)
    expect(audio.high).toBe(1)
    expect(audio.centroid).toBeGreaterThan(low)
  })

  it('reads the existing FFT without changing the playback graph', () => {
    const node = {
      frequencyBinCount: 1024,
      getFloatFrequencyData: (bins: Float32Array) => { bins.fill(-Infinity); bins[4] = -14 },
      connect: vi.fn(), disconnect: vi.fn(),
      context: { sampleRate: 44100 },
    }
    const tap = new VisualizerTap(node as unknown as AnalyserNode)
    expect(tap.read(.01).bass).toBeCloseTo(1)
    expect(node.connect).not.toHaveBeenCalled()
    expect(node.disconnect).not.toHaveBeenCalled()
  })
})
