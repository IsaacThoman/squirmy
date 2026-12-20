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

  it('reads a stereo pair through a removable side branch and leaves the output intact', () => {
    const split = { connect: vi.fn() }
    const stereo = { connect: vi.fn(), disconnect: vi.fn() }
    let right = .125
    const analyser = (read: () => number) => ({ getFloatTimeDomainData: (out: Float32Array) => out.fill(read()) })
    const node = {
      frequencyBinCount: 1024, getFloatFrequencyData: (bins: Float32Array) => bins.fill(-Infinity),
      connect: vi.fn(), disconnect: vi.fn(),
      context: {
        sampleRate: 44100,
        createChannelSplitter: () => split, createGain: () => stereo,
        createAnalyser: vi.fn().mockReturnValueOnce(analyser(() => .125)).mockReturnValueOnce(analyser(() => right)),
      },
    }
    const tap = new VisualizerTap(node as unknown as AnalyserNode)
    expect(node.connect).toHaveBeenCalledWith(stereo)
    expect(tap.read(.01).width).toBe(0)
    right = -.125
    expect(tap.read(.01).width).toBeCloseTo(1)
    expect(tap.frame.rightRms).toBeCloseTo(.125)
    tap.dispose()
    expect(node.disconnect).toHaveBeenCalledWith(stereo)
    expect(stereo.disconnect).toHaveBeenCalledOnce()
  })
})
