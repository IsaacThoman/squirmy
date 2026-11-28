import { describe, expect, it, vi } from 'vitest'
import { AdaptiveBitrate, adaptivePlayback } from './abr.js'
import { FakeEngine, type PlayerEngine } from './engine.js'

describe('AdaptiveBitrate', () => {
  it('steps down within a sliding window and waits for a fresh pair of stalls after the cooldown', () => {
    const abr = new AdaptiveBitrate('original', true)
    expect(abr.quality).toBe('original')
    expect(abr.recordStall(0)).toBe(false)
    expect(abr.recordStall(46_000)).toBe(false)
    expect(abr.recordStall(91_000)).toBe(true)
    expect(abr.quality).toBe('high')
    expect(abr.recordStall(135_999)).toBe(false)
    expect(abr.recordStall(136_000)).toBe(false)
    expect(abr.recordStall(137_000)).toBe(true)
    expect(abr.quality).toBe('data_saver')
    expect(abr.recordStall(200_000)).toBe(false)
  })

  it('recovers one tier per three clean tracks and starts the streak again after a stall', () => {
    const abr = new AdaptiveBitrate('original', true)
    for (const now of [0, 1, 46_000, 46_001]) abr.recordStall(now)
    expect(abr.quality).toBe('data_saver')
    expect(abr.recordCleanTrack()).toBe(false)
    abr.recordStall(47_000)
    expect(abr.recordCleanTrack()).toBe(false)
    expect(abr.recordCleanTrack()).toBe(false)
    expect(abr.recordCleanTrack()).toBe(true)
    expect(abr.quality).toBe('high')
    for (let track = 0; track < 3; track++) abr.recordCleanTrack()
    expect(abr.quality).toBe('original')
    expect(abr.recordCleanTrack()).toBe(false)
  })

  it('starts at the configured target and resets on preference and network changes', () => {
    const abr = new AdaptiveBitrate('high', true)
    expect(abr.quality).toBe('high')
    abr.recordStall(0)
    abr.recordStall(1)
    expect(abr.configure('high', true)).toBe(false)
    expect(abr.quality).toBe('data_saver')
    abr.reset()
    expect(abr.quality).toBe('high')
    expect(abr.recordStall(2)).toBe(false)
    expect(abr.configure('original', true)).toBe(true)
    expect(abr.quality).toBe('original')
    expect(abr.recordStall(3)).toBe(false)
  })

  it('uses the configured quality when disabled, including after stepping down', () => {
    const abr = new AdaptiveBitrate('high', true)
    abr.recordStall(0)
    abr.recordStall(1)
    expect(abr.configure('high', false)).toBe(true)
    for (const now of [2, 3, 50_000, 50_001]) expect(abr.recordStall(now)).toBe(false)
    expect(abr.recordCleanTrack()).toBe(false)
    expect(abr.quality).toBe('high')
  })
})

function playback() {
  const abr = new AdaptiveBitrate('original', true)
  const engine = new FakeEngine()
  const changed = vi.fn()
  const player = adaptivePlayback(engine, abr, () => 0, changed)
  player.subscribe(() => {})
  const load = (entryId: string, url = '/api/v1/stream/track') => player.load({ entryId, url, startMs: 0, autoplay: true, gain: 1 })
  const stall = () => {
    engine.buffer()
    engine.resume()
  }
  return { abr, engine, changed, player, load, stall }
}

describe('adaptivePlayback', () => {
  it('counts each rebuffer once and leaves the loaded track playing at its existing quality', () => {
    const { abr, engine, changed, player, load, stall } = playback()
    load('a')
    engine.buffer()
    player.seek(10_000) // A repeated buffering status also reports a seek landing.
    expect(changed).not.toHaveBeenCalled()
    engine.resume()
    stall()
    expect(abr.quality).toBe('high')
    expect(changed).toHaveBeenCalledTimes(1)
    expect(engine.calls.filter(([method]) => method === 'load')).toHaveLength(1)
  })

  it('ignores stalls and completions from blob downloads and local files, including a promoted preload', () => {
    const { abr, engine, player, load, stall } = playback()
    load('a')
    stall()
    for (const url of ['blob:https://squirmy.test/download', 'file:///cache/track']) {
      player.preload({ entryId: url, url, gain: 1 })
      engine.finish()
      stall()
      stall()
    }
    expect(abr.quality).toBe('original')
    load('b', 'https://squirmy.test/api/v1/stream/track')
    stall()
    expect(abr.quality).toBe('high')
    for (const id of ['c', 'd', 'e']) {
      load(id, 'file:///cache/track')
      engine.finish()
    }
    expect(abr.quality).toBe('high')
  })

  it('recovers from natural clean ends, including promoted preloads, and skips stalled or replaced entries', () => {
    const { abr, engine, player, load, stall } = playback()
    load('a')
    stall()
    stall()
    player.preload({ entryId: 'b', url: '/stream/b', gain: 1 })
    engine.finish()
    engine.finish()
    load('skipped')
    load('c')
    engine.finish()
    expect(abr.quality).toBe('high')
    load('d')
    engine.finish()
    expect(abr.quality).toBe('original')
  })

  it('forwards optional setRate when the underlying engine supports it', () => {
    const { engine, player } = playback()
    player.setRate?.(1.5)
    expect(engine.calls).toContainEqual(['setRate', 1.5])
    const fixed: PlayerEngine = {
      load: req => engine.load(req),
      preload: req => engine.preload(req),
      play: () => engine.play(),
      pause: () => engine.pause(),
      seek: ms => engine.seek(ms),
      setGain: gain => engine.setGain(gain),
      stop: () => engine.stop(),
      getStatus: () => engine.getStatus(),
      subscribe: listener => engine.subscribe(listener),
    }
    const withoutRate = adaptivePlayback(fixed, new AdaptiveBitrate('original', true), () => 0, () => {})
    expect(withoutRate.setRate).toBeUndefined()
  })
})
