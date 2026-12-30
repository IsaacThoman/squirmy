import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { alsaMixer } from './mixer.js'

const exec = vi.hoisted(() => vi.fn((_file: string, _args: string[], _done: (error: Error | null) => void) => ({ kill: vi.fn() })))
vi.mock('node:child_process', () => ({ execFile: exec }))

describe('ALSA mixer', () => {
  const log = vi.fn()
  const finish = (error: Error | null) => exec.mock.calls.at(-1)![2](error)
  const levels = () => exec.mock.calls.map(([, args]) => args.at(-1))

  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('coalesces remote volume changes while the mixer is unavailable and retries the latest level', () => {
    const mixer = alsaMixer('PCM', '1', log)
    mixer.set(0.6)
    finish(new Error('device gone'))
    expect(levels()).toEqual(['60%'])
    mixer.set(0.4)
    mixer.set(0.2)
    vi.advanceTimersByTime(1999)
    expect(levels()).toEqual(['60%'])
    vi.advanceTimersByTime(1)
    expect(levels()).toEqual(['60%', '20%'])
    finish(new Error('device gone'))
    vi.advanceTimersByTime(3999)
    expect(exec).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(1)
    expect(levels()).toEqual(['60%', '20%', '20%'])
    finish(null)
    mixer.set(0.2)
    vi.advanceTimersByTime(60_000)
    expect(exec).toHaveBeenCalledTimes(3)
    expect(log).toHaveBeenCalledTimes(2)
  })

  it('applies a newer volume immediately after a successful write', () => {
    const mixer = alsaMixer('PCM', undefined, log)
    mixer.set(0.6)
    mixer.set(0.4)
    mixer.set(0)
    expect(levels()).toEqual(['60%'])
    finish(null)
    expect(levels()).toEqual(['60%', '0%'])
    finish(null)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('caps the delay and resets it once the mixer recovers', () => {
    const mixer = alsaMixer('PCM', undefined, log)
    mixer.set(0.2)
    for (const delay of [2000, 4000, 8000, 16_000, 30_000, 30_000]) {
      const attempts = exec.mock.calls.length
      finish(new Error('missing mixer'))
      vi.advanceTimersByTime(delay - 1)
      expect(exec).toHaveBeenCalledTimes(attempts)
      vi.advanceTimersByTime(1)
      expect(exec).toHaveBeenCalledTimes(attempts + 1)
    }
    finish(null)
    mixer.set(0.4)
    finish(new Error('device gone again'))
    vi.advanceTimersByTime(2000)
    expect(levels().slice(-2)).toEqual(['40%', '40%'])
    finish(null)
  })

  it.each(['pending', 'scheduled'])('abandons %s retries when the speaker signs out', state => {
    const mixer = alsaMixer('PCM', undefined, log)
    mixer.set(0.6)
    if (state === 'scheduled') finish(new Error('missing mixer'))
    mixer.close()
    expect(exec.mock.results[0]!.value.kill).toHaveBeenCalledTimes(state === 'pending' ? 1 : 0)
    if (state === 'pending') finish(new Error('missing mixer'))
    expect(vi.getTimerCount()).toBe(0)
    vi.advanceTimersByTime(60_000)
    expect(exec).toHaveBeenCalledTimes(1)
  })
})
