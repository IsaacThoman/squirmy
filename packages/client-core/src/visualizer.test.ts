import { afterEach, describe, expect, it, vi } from 'vitest'
import { packFrame, visualizerBuffer, type VisualizerSample } from './visualizer.js'

describe('visualizer telemetry', () => {
  afterEach(() => vi.useRealTimers())

  function frame(at: number, value = 1) {
    return packFrame({ bands: [value] }, at)
  }

  it('packs narrow peaks and bounds scalar levels, tagging the source generation', () => {
    const bands = new Float32Array(128)
    bands[3] = 0.75
    bands[127] = 2
    const result = packFrame({ bands, leftRms: 0.25, rightRms: 0.5, high: -1, width: NaN, onset: 2 }, 77)
    expect(result.length).toBe(48)
    expect(result[0]).toBe(191)
    expect(result[1]).toBe(0)
    expect(result[31]).toBe(255)
    expect([...result.slice(32, 40)]).toEqual([0, 0, 0, 255, 64, 128, 0, 0])
    expect(new DataView(result.buffer).getFloat64(40)).toBe(77)
  })

  it('absorbs jitter, skips stale frames and falls back to timing on silence', () => {
    vi.useFakeTimers({ now: 1_000_000 })
    const levels: (number | null)[] = []
    const { push } = visualizerBuffer(sample => levels.push(sample?.bands[0] ?? null))
    push(frame(5000, 0).buffer)
    vi.advanceTimersByTime(90)
    push(frame(5040))
    vi.advanceTimersByTime(9)
    expect(levels).toEqual([])
    vi.advanceTimersByTime(1)
    expect(levels).toEqual([0])
    vi.advanceTimersByTime(40)
    expect(levels).toEqual([0, 1])
    push(frame(3600))
    vi.advanceTimersByTime(500)
    expect(levels).toEqual([0, 1, null])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('handles binary views and clears queued packets on a source change', () => {
    vi.useFakeTimers()
    const listener = vi.fn<(sample: VisualizerSample | null) => void>()
    const { push, clear } = visualizerBuffer(listener)
    push(frame(1000))
    push(new Uint8Array(48))
    vi.advanceTimersByTime(100)
    expect(listener).not.toHaveBeenCalled()
    const storage = new Uint8Array(63)
    storage.set(frame(3000), 11)
    push(storage.subarray(11, 59))
    push(new Uint8Array(31))
    vi.advanceTimersByTime(100)
    expect(listener.mock.calls[0]![0]?.bands[0]).toBe(1)
    clear()
    expect(listener).toHaveBeenLastCalledWith(null)
    expect(vi.getTimerCount()).toBe(0)
  })
})
